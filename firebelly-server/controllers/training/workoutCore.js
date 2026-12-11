const {
  Exercise,
  Relationship,
  ScheduleEvent,
  TRAINING_UPDATE_FIELDS,
  Training,
  User,
  canWriteUserResource,
  checkClientRelationship,
  createEventDebitEntry,
  dayjs,
  mongoose,
  pick,
  reverseEventDebitEntry,
} = require("./context");
const { createNotification } = require("../../services/notificationService");
const { bridgeWorkoutComment } = require("../../services/messagingBridge");
const { sanitizeTrainingTechniques } = require("../../services/techniqueValidation");
const { hydrateForUser, stripForUser } = require("../../services/exerciseMaxResolver");
const { applyResultsToFutureProgram } = require("../../services/reactiveProgression");

const create_training = async (req, res, next) => {
  try {
    const { userId, ...payload } = req.body;
    let targetUserId = res.locals.user._id;

    if (userId && String(userId) !== String(res.locals.user._id)) {
      const relationship = await Relationship.findOne({
        trainer: res.locals.user._id,
        client: userId,
        accepted: true,
      });

      if (!relationship) {
        return res.status(403).json({ error: "Unauthorized access." });
      }
      targetUserId = userId;
    }

    if (Array.isArray(payload.training)) {
      payload.training = sanitizeTrainingTechniques(payload.training);
    }
    const training = new Training({
      ...payload,
      user: targetUserId,
    });

    const saved = await training.save();
    return res.send({
      status: "success",
      training: saved,
    });
  } catch (err) {
    return next(err);
  }
};

// Total comments across a workout (workout-level + per-exercise), for detecting newly added ones.
const countComments = (doc) => {
  if (!doc) return 0;
  let n = doc.workoutFeedback?.comments?.length || 0;
  (doc.training || []).forEach((circuit) => {
    (Array.isArray(circuit) ? circuit : []).forEach((ex) => {
      n += ex?.feedback?.comments?.length || 0;
    });
  });
  return n;
};

// The most recent non-deleted comment by a given user across the whole workout (workout-level +
// per-exercise), used to surface the just-added comment text into the chat bridge.
const latestCommentText = (doc, actorId) => {
  if (!doc) return "";
  const all = [...(doc.workoutFeedback?.comments || [])];
  (doc.training || []).forEach((circuit) => {
    (Array.isArray(circuit) ? circuit : []).forEach((ex) => {
      (ex?.feedback?.comments || []).forEach((c) => all.push(c));
    });
  });
  const mine = all
    .filter((c) => c && !c.deletedAt && String(c.user) === String(actorId))
    .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
  return mine[0]?.text || "";
};

// Activity logs carry their prescription in cardio/sports/yoga/pilates, not in `training`, so an
// empty exercise list is their normal state.
const ACTIVITY_LOG_TYPES = new Set(["Cardio", "Sports", "Yoga", "Pilates"]);
const countEntries = (training) =>
  (Array.isArray(training) ? training : []).reduce(
    (n, circuit) => n + (Array.isArray(circuit) ? circuit.length : 0),
    0
  );

// A save may only clear a lifting workout's exercise list on purpose. On 2026-11-06 a client's
// program day arrived as `training: []` with nothing else wrong, nothing in this path objected,
// and every exercise, cue and seeded load vanished with no trail (there is no edit history and
// the audit log only records trainer actions). An update that would empty a workout which still
// has exercises must now carry `allowEmptyTraining: true`, which the client sends only after the
// user confirms removing the last one. Returns the refusal message, or null when the save is fine.
const emptyTrainingRefusal = (existing, incoming) => {
  if (!incoming || !Array.isArray(incoming.training)) return null;
  if (countEntries(incoming.training) > 0 || countEntries(existing?.training) === 0) return null;
  const resultingType = incoming.workoutType || existing?.workoutType || "Strength";
  if (ACTIVITY_LOG_TYPES.has(resultingType)) return null;
  if (incoming.allowEmptyTraining === true) return null;
  return "This save would remove every exercise from the workout, so it was not applied. Remove exercises one at a time, or confirm clearing the workout.";
};

const update_training = async (req, res, next) => {
  try {
    const existing = await Training.findById(req.body._id).lean();
    if (!existing) {
      return res.status(404).json({ error: "Training not found." });
    }

    const canWrite = await canWriteUserResource(res.locals.user, existing.user);
    if (!canWrite) {
      return res.status(403).json({ error: "Unauthorized access." });
    }

    const refusal = emptyTrainingRefusal(existing, req.body.training);
    if (refusal) {
      return res.status(400).json({ error: refusal });
    }

    if (req.body.training && Array.isArray(req.body.training.training)) {
      req.body.training.training = sanitizeTrainingTechniques(req.body.training.training);
      // The client was handed resolved one-rep maxes and posts the whole workout back. Echoes
      // of the stored max are removed here so the ExerciseMax row stays the only copy; a value
      // the trainer actually changed differs from the store and survives as an override.
      await stripForUser(existing.user, req.body.training.training);
    }
    const updates = pick(req.body.training, TRAINING_UPDATE_FIELDS);
    const training = await Training.findByIdAndUpdate(
      req.body._id,
      { $set: updates },
      { returnDocument: "after" }
    )
      .populate({
        path: "training.exercise",
        model: "Exercise",
        select: "_id exerciseTitle mediaUrl",
      })
      .populate({
        path: "user workoutFeedback.comments.user workoutFeedback.comments.deletedBy training.feedback.comments.user training.feedback.comments.deletedBy",
        model: "User",
        select: "_id firstName lastName profilePicture",
      });

    if (!training) {
      return res.status(404).json({ error: "Training not found." });
    }

    const wasComplete = !!existing.complete;
    const isComplete = !!training.complete;
    if (wasComplete !== isComplete) {
      const event = await ScheduleEvent.findOne({ workoutId: training._id });
      if (event && event.eventType === "APPOINTMENT" && event.status !== "CANCELLED") {
        if (isComplete) {
          const eventUpdates = { status: "COMPLETED" };
          if (!event.billingStatus || event.billingStatus === "UNBILLED") {
            eventUpdates.billingStatus = "CHARGED";
          }
          const updatedEvent = await ScheduleEvent.findByIdAndUpdate(event._id, eventUpdates, {
            returnDocument: "after",
          });
          if (updatedEvent?.billingStatus === "CHARGED") {
            await createEventDebitEntry({
              event: updatedEvent,
              userId: res.locals.user._id,
              source: "APPOINTMENT",
            });
          } else {
            await reverseEventDebitEntry({ event: updatedEvent, userId: res.locals.user._id });
          }
        } else if (event.status === "COMPLETED") {
          const updatedEvent = await ScheduleEvent.findByIdAndUpdate(
            event._id,
            { status: "BOOKED" },
            { returnDocument: "after" }
          );
          await reverseEventDebitEntry({ event: updatedEvent, userId: res.locals.user._id });
        }
      }
    }

    // When a client completes a workout in an assigned program, seed the recommended loads for
    // its exercises in their later, not-yet-done workouts from what they actually achieved
    // (best-effort; never blocks the save). Returned so the client can upsert the fresh docs.
    let reactiveUpdates = [];
    if (!wasComplete && isComplete) {
      try {
        reactiveUpdates = await applyResultsToFutureProgram(training);
      } catch (err) {
        console.error("reactive progression failed:", err.message);
      }
    }

    // Notify the client's active trainers when a workout is completed (best-effort; never
    // blocks the save). Skips whoever performed the action (e.g. a trainer completing it).
    if (!wasComplete && isComplete) {
      try {
        const clientId = training.user?._id || training.user;
        const clientName =
          [training.user?.firstName, training.user?.lastName].filter(Boolean).join(" ") ||
          "Your client";
        const rels = await Relationship.find({
          client: clientId,
          accepted: true,
          engagementStatus: "active",
        })
          .select("trainer")
          .lean();
        await Promise.all(
          rels
            .map((r) => String(r.trainer))
            .filter((trainerId) => trainerId !== String(res.locals.user._id))
            .map((trainerId) =>
              createNotification({
                userId: trainerId,
                type: "CLIENT_WORKOUT_COMPLETED",
                title: `${clientName} completed a workout`,
                body: training.title || "Tap to review their session.",
                link: `/workout/${training._id}`,
              })
            )
        );
      } catch (err) {
        console.error("workout-complete notification failed:", err.message);
      }
    }

    // Notify the other party when a comment is added to the workout (best-effort).
    try {
      if (countComments(req.body.training) > countComments(existing)) {
        const ownerId = String(training.user?._id || training.user);
        const actorId = String(res.locals.user._id);
        const actorName =
          [res.locals.user.firstName, res.locals.user.lastName].filter(Boolean).join(" ") ||
          "Someone";
        const workoutTitle = training.title || "a workout";
        const commentText = latestCommentText(req.body.training, actorId);
        const context = {
          type: "workout",
          id: training._id,
          label: workoutTitle,
          link: `/workout/${training._id}`,
        };
        if (actorId === ownerId) {
          // The client commented → notify their active trainers + bridge into each chat.
          const rels = await Relationship.find({
            client: ownerId,
            accepted: true,
            engagementStatus: "active",
          })
            .select("trainer")
            .lean();
          rels
            .map((r) => String(r.trainer))
            .filter((trainerId) => trainerId !== actorId)
            .forEach((trainerId) => {
              createNotification({
                userId: trainerId,
                type: "WORKOUT_COMMENT",
                title: `${actorName} commented`,
                body: `New comment on "${workoutTitle}".`,
                link: `/workout/${training._id}`,
              }).catch(() => {});
              bridgeWorkoutComment({
                ownerId,
                trainerId,
                senderId: ownerId,
                body: commentText,
                context,
              });
            });
        } else {
          // A trainer (or other) commented → notify the workout owner + bridge into their chat.
          createNotification({
            userId: ownerId,
            type: "WORKOUT_COMMENT",
            title: "New comment on your workout",
            body: `${actorName} commented on "${workoutTitle}".`,
            link: `/workout/${training._id}`,
          }).catch(() => {});
          bridgeWorkoutComment({
            ownerId,
            trainerId: actorId,
            senderId: actorId,
            body: commentText,
            context,
          });
        }
      }
    } catch (err) {
      console.error("workout-comment notification failed:", err.message);
    }

    const accountId = String(training.user?._id || training.user);
    global.io?.to(`workouts:${accountId}`).emit("workoutUpdated", {
      workoutId: String(training._id),
      accountId,
      workout: training,
    });

    // Push the reactively-seeded future workouts to any other connected devices too.
    reactiveUpdates.forEach((w) => {
      const acct = String(w.user?._id || w.user);
      global.io?.to(`workouts:${acct}`).emit("workoutUpdated", {
        workoutId: String(w._id),
        accountId: acct,
        workout: w,
      });
    });

    return res.send({
      training: await hydrateForUser(existing.user, training),
      reactiveUpdates: await hydrateForUser(existing.user, reactiveUpdates),
    });
  } catch (err) {
    return next(err);
  }
};

const get_training_by_id = (req, res, next) => {
  Training.findOne({ _id: req.body._id })
    .populate({
      path: "training.exercise",
      model: "Exercise",
      select: "_id exerciseTitle mediaUrl",
    })
    .populate({
      path: "user workoutFeedback.comments.user workoutFeedback.comments.deletedBy training.feedback.comments.user training.feedback.comments.deletedBy",
      model: "User",
      select: "_id firstName lastName profilePicture",
    })
    .then(async (data) => {
      if (!data) {
        return res.status(404).json({ error: "Training not found." });
      }

      // Percentage sets resolve the OWNER's maxes, not the viewer's — a trainer looking at a
      // client's workout has to see the client's numbers.
      if (data.user._id.toString() === res.locals.user._id) {
        return res.send(await hydrateForUser(data.user._id, data));
      }

      Relationship.findOne({ trainer: res.locals.user._id, client: data.user._id })
        .then(async (relationship) => {
          if (!relationship || !relationship.accepted) {
            return res.status(403).json({ error: "Unauthorized access." });
          }
          res.send(await hydrateForUser(data.user._id, data));
        })
        .catch((err) => next(err));
    })
    .catch((err) => next(err));
};

// Fetch MANY workouts in one request. The program builder needs every day's full document to
// render a program, and asking for them one at a time meant a 12-week × 6-day program fired 72
// requests just to open — enough to trip the API rate limiter and lock the user out of the app
// (including login). Same access rule as get_training_by_id, applied per distinct owner.
const MAX_TRAINING_BATCH = 200;
const get_training_by_ids = async (req, res, next) => {
  try {
    const rawIds = Array.isArray(req.body.ids) ? req.body.ids : [];
    const ids = [...new Set(rawIds.map(String))].filter((id) =>
      mongoose.Types.ObjectId.isValid(id)
    );
    if (!ids.length) return res.send({ workouts: [] });
    if (ids.length > MAX_TRAINING_BATCH) {
      return res.status(400).json({ error: `Too many ids (max ${MAX_TRAINING_BATCH}).` });
    }

    const docs = await Training.find({ _id: { $in: ids } })
      .populate({
        path: "training.exercise",
        model: "Exercise",
        select: "_id exerciseTitle mediaUrl",
      })
      .populate({
        path: "user workoutFeedback.comments.user workoutFeedback.comments.deletedBy training.feedback.comments.user training.feedback.comments.deletedBy",
        model: "User",
        select: "_id firstName lastName profilePicture",
      });

    // Authorize once per owner rather than once per workout — a program's days share an owner.
    const meId = String(res.locals.user._id);
    const ownerIds = [...new Set(docs.map((d) => String(d.user?._id || d.user)))];
    const allowed = new Set();
    for (const ownerId of ownerIds) {
      if (ownerId === meId) {
        allowed.add(ownerId);
        continue;
      }
      const relationship = await Relationship.findOne({
        trainer: res.locals.user._id,
        client: ownerId,
      }).lean();
      if (relationship?.accepted) allowed.add(ownerId);
    }

    const workouts = docs.filter((d) => allowed.has(String(d.user?._id || d.user)));
    // A batch can span owners, so resolve per owner rather than once for the caller.
    const byOwner = new Map();
    workouts.forEach((w) => {
      const k = String(w.user?._id || w.user);
      if (!byOwner.has(k)) byOwner.set(k, []);
      byOwner.get(k).push(w);
    });
    const hydrated = [];
    for (const [ownerId, list] of byOwner) hydrated.push(...(await hydrateForUser(ownerId, list)));
    return res.send({ workouts: hydrated });
  } catch (err) {
    return next(err);
  }
};

// The next dated workout (after the current one) that the viewer can access — their own for
// clients, or any of their clients' for trainers — so you can move straight to the next one.
const get_next_workout = async (req, res, next) => {
  try {
    const current = await Training.findOne({ _id: req.body._id }).select("user date isTemplate").lean();
    if (!current) return res.status(404).json({ error: "Training not found." });
    if (current.isTemplate) return res.json({ next: null }); // templates aren't part of a dated flow

    // Access: must own it or be an accepted trainer of the owner.
    if (String(res.locals.user._id) !== String(current.user)) {
      const rel = await Relationship.findOne({
        trainer: res.locals.user._id,
        client: current.user,
        accepted: true,
      });
      if (!rel) return res.status(403).json({ error: "Unauthorized access." });
    }

    // Neighbours in the SAME owner's dated flow — never another account. A trainer on their own
    // workout must not roll into a client's workout (and vice-versa); the access check above
    // already authorized viewing this owner's workouts.
    //
    // Ordering is (date, _id): several workouts can share a calendar day, so _id breaks the tie
    // and keeps "previous" and "next" exact inverses of each other — step forward then back and
    // you land where you started.
    const scope = { user: current.user, isTemplate: { $ne: true } };
    const [next, prev] = await Promise.all([
      Training.findOne({
        ...scope,
        $or: [
          { date: { $gt: current.date } },
          { date: current.date, _id: { $gt: current._id } },
        ],
      })
        .sort({ date: 1, _id: 1 })
        .select("_id title date")
        .lean(),
      Training.findOne({
        ...scope,
        $or: [
          { date: { $lt: current.date } },
          { date: current.date, _id: { $lt: current._id } },
        ],
      })
        .sort({ date: -1, _id: -1 })
        .select("_id title date")
        .lean(),
    ]);

    return res.json({ next: next || null, prev: prev || null });
  } catch (err) {
    return next(err);
  }
};

const get_workout_queue = async (req, res, next) => {
  try {
    const clientId = req.query.clientId;
    const startDate = req.query.startDate;
    const userId = res.locals.user._id;
    let targetUserId = userId;

    if (clientId && String(clientId) !== String(userId)) {
      const relationship = await Relationship.findOne({
        trainer: userId,
        client: clientId,
        accepted: true,
      });

      if (!relationship) {
        return res.status(403).json({ error: "Unauthorized access." });
      }
      targetUserId = clientId;
    }

    const workoutQuery = { user: targetUserId };
    if (startDate) {
      workoutQuery.date = { $gte: new Date(startDate) };
    }

    const workouts = await Training.find(workoutQuery).populate({
      path: "training.exercise",
      select: "_id exerciseTitle mediaUrl",
    });

    if (!workouts.length) {
      return res.send([]);
    }

    const workoutIds = workouts.map((workout) => workout._id);
    const scheduledEvents = await ScheduleEvent.find({
      workoutId: { $in: workoutIds },
      status: { $ne: "CANCELLED" },
    }).select("workoutId");

    const scheduledSet = new Set(scheduledEvents.map((event) => String(event.workoutId)));
    const filteredWorkouts = workouts.filter(
      (workout) => !scheduledSet.has(String(workout._id))
    );

    return res.send(await hydrateForUser(targetUserId, filteredWorkouts));
  } catch (err) {
    return next(err);
  }
};


const get_workouts_by_date = async (req, res, next) => {
  const { client } = req.body;
  const user = res.locals.user;
  let clientObj;

  if (client) {
    await Relationship.findOne({ trainer: user._id, client })
      .populate({
        path: "client",
        model: "User",
        select: "_id firstName lastName profilePicture",
      })
      .then((relationship) => {
        if (!relationship || !relationship.accepted) {
          return res.status(403).json({ error: "Unauthorized access." });
        }
        clientObj = relationship.client;
      })
      .catch((err) => next(err));
  }

  const targetUser = clientObj ?? user;

  const dayStart = dayjs.utc(req.body.date).startOf("day").toDate();
  const dayEnd = dayjs.utc(req.body.date).endOf("day").toDate();
  const targetUserId = targetUser._id;
  const targetUserObjectId = mongoose.Types.ObjectId.isValid(targetUserId)
    ? new mongoose.Types.ObjectId(targetUserId)
    : null;
  const userMatch = targetUserObjectId ? { $in: [targetUserId, targetUserObjectId] } : targetUserId;

  Training.find({
    user: userMatch,
    $expr: {
      $and: [
        { $gte: [{ $toDate: "$date" }, dayStart] },
        { $lte: [{ $toDate: "$date" }, dayEnd] },
      ],
    },
  })
    .populate({
      path: "training.exercise",
      model: "Exercise",
      select: "_id exerciseTitle mediaUrl",
    })
    .populate({
      path: "user workoutFeedback.comments.user workoutFeedback.comments.deletedBy training.feedback.comments.user training.feedback.comments.deletedBy",
      model: "User",
      select: "_id firstName lastName profilePicture",
    })
    .then(async (data) => {
      return res.send({ workouts: await hydrateForUser(targetUser?._id || targetUser, data), user: targetUser });
    })
    .catch((err) => next(err));
};

const get_weekly_training = async (req, res, next) => {
  try {
    const selectedDate = new Date(req.body.date);
    const startDate = new Date(selectedDate);
    startDate.setDate(startDate.getDate() - 7);
    const endDate = new Date(selectedDate);
    endDate.setDate(endDate.getDate() + 1);

    const { client } = req.body;
    const user = res.locals.user;

    let targetUser = user;

    if (client !== user._id) {
      const relationship = await Relationship.findOne({ trainer: user._id, client })
        .populate({
          path: "client",
          model: "User",
          select: "_id firstName lastName profilePicture",
        });

      if (!relationship || !relationship.accepted) {
        return res.status(403).json({ error: "Unauthorized access." });
      }
      targetUser = relationship.client;
    }

    const workouts = await Training.find({
      date: { $gte: startDate, $lt: endDate },
      user: targetUser._id,
    })
      .populate({
        path: "user workoutFeedback.comments.user workoutFeedback.comments.deletedBy training.feedback.comments.user training.feedback.comments.deletedBy",
        model: "User",
        select: "_id firstName lastName profilePicture",
      })
      .populate({
        path: "training.exercise",
        model: "Exercise",
        select: "_id exerciseTitle mediaUrl",
      });

    return res.json({
      workouts: await hydrateForUser(targetUser?._id || targetUser, workouts),
      user: targetUser,
    });
  } catch (err) {
    return next(err);
  }
};

const get_exercise_list = (req, res, next) => {
  const { user } = req.body;

  Training.find({ user })
    .then(async (data) => {
      let exerciseList = [];
      const relationship = await checkClientRelationship(res.locals.user._id, user?._id);

      if (res.locals.user._id === user._id || relationship?.accepted) {
        data.map((day) => {
          day.training.map((set) => {
            set.map((exercise) => {
              if (
                !exerciseList
                  .map((ex) => (typeof ex === "string" ? ex.toLowerCase() : ex))
                  .includes(
                    typeof exercise.exercise === "string" ? exercise.exercise.toLowerCase() : ""
                  )
              ) {
                exerciseList.push(exercise.exercise);
              }
            });
          });
        });
        res.send(exerciseList);
      } else {
        res.send({ error: "Restricted" });
      }
    })
    .catch((err) => next(err));
};

const get_exercise_history = (req, res, next) => {
  const { targetExercise, user } = req.body;
  const targetExerciseId = new mongoose.Types.ObjectId(targetExercise._id);

  // The progress chart shows HISTORY: only what was actually performed.
  //  - complete: true      — a planned workout that was skipped still holds its prescribed goals and
  //                          an all-zero `achieved`, which plotted as a 0 and dragged the line down.
  //                          A part-logged workout is just as misleading, so require it finished.
  //  - isTemplate excluded — templates are prescriptions, never performance.
  //  - date <= today       — a workout completed early can't be dated in the future; belt and braces.
  const cutoff = new Date();
  cutoff.setUTCHours(23, 59, 59, 999);

  Training.find({
    user: user._id,
    isTemplate: { $ne: true },
    complete: true,
    date: { $lte: cutoff },
    training: {
      $elemMatch: {
        $elemMatch: { exercise: targetExerciseId },
      },
    },
  })
    .populate({
      path: "training.exercise",
      select: "_id exerciseTitle mediaUrl",
    })
    .lean()
    .exec()
    .then(async (data) => {
      let historyList = [];
      const relationship = await checkClientRelationship(res.locals.user._id, user._id);

      if (res.locals.user._id === user._id || relationship?.accepted) {
        data.map((day) => {
          day.training.map((set) => {
            let targetedExercise = set.filter((exercise) =>
              // A free-text warm-up row has no library exercise, so guard the id lookup.
              Boolean(exercise?.exercise?._id?.equals?.(targetExerciseId))
            );
            if (targetedExercise.length > 0) {
              historyList.push({ ...targetedExercise[0], date: day.date });
            }
          });
        });
        res.send(historyList);
      } else {
        res.send({ error: "Restricted" });
      }
    })
    .catch((err) => next(err));
};

const get_exercise_progress_summary = async (req, res, next) => {
  try {
    const { user } = req.body;
    const targetUserId = typeof user === "object" ? user?._id : user;

    if (!targetUserId || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ error: "A valid user is required." });
    }

    const relationship = await checkClientRelationship(res.locals.user._id, targetUserId);
    const canView = String(res.locals.user._id) === String(targetUserId) || relationship?.accepted;

    if (!canView) {
      return res.status(403).json({ error: "Restricted" });
    }

    // Same rule as the history endpoint — this drives the sparklines and the "times performed"
    // count, so it must read performance only. Without the template filter it was also scanning
    // every program-day template, none of which is a session the client ever did.
    const summaryCutoff = new Date();
    summaryCutoff.setUTCHours(23, 59, 59, 999);
    const workouts = await Training.find({
      user: targetUserId,
      isTemplate: { $ne: true },
      complete: true,
      date: { $lte: summaryCutoff },
    })
      .select("date training")
      .populate({
        path: "training.exercise",
        select: "_id exerciseTitle mediaUrl",
      })
      .lean();

    const summariesByExercise = new Map();

    workouts.forEach((workout) => {
      const workoutDate = workout.date;
      workout.training?.forEach((set) => {
        set?.forEach((item) => {
          const exercise = item.exercise;
          const exerciseId = exercise?._id ? String(exercise._id) : String(exercise || "");
          if (!exerciseId || exerciseId === "null" || exerciseId === "undefined") return;

          const exerciseTitle = exercise?.exerciseTitle || item.exerciseTitle || "Exercise";
          const existing =
            summariesByExercise.get(exerciseId) || {
              exercise: { _id: exerciseId, exerciseTitle },
              entryCount: 0,
              latestDate: null,
              historyPreview: [],
            };

          const dateValue = workoutDate ? dayjs.utc(workoutDate).valueOf() : 0;
          const latestValue = existing.latestDate ? dayjs.utc(existing.latestDate).valueOf() : 0;

          existing.entryCount += 1;
          existing.exercise.exerciseTitle = exerciseTitle;
          if (dateValue >= latestValue) {
            existing.latestDate = workoutDate;
          }
          existing.historyPreview.push({
            date: workoutDate,
            exerciseType: item.exerciseType,
            achieved: item.achieved,
          });

          summariesByExercise.set(exerciseId, existing);
        });
      });
    });

    const summaries = Array.from(summariesByExercise.values())
      .map((summary) => ({
        ...summary,
        historyPreview: summary.historyPreview
          .filter((entry) => entry.date)
          .sort((a, b) => dayjs.utc(a.date).valueOf() - dayjs.utc(b.date).valueOf())
          .slice(-12),
      }))
      .sort((a, b) => dayjs.utc(b.latestDate).valueOf() - dayjs.utc(a.latestDate).valueOf());

    return res.send(summaries);
  } catch (err) {
    return next(err);
  }
};

// Core of the per-exercise bests scan — shared by the /exerciseRecords endpoint and the
// trainer activity feed's PR counting, so both always agree.
const buildExerciseRecords = async ({ userId, exerciseIds, beforeDate, excludeWorkoutId }) => {
  const ids = (Array.isArray(exerciseIds) ? exerciseIds : [])
    .map((id) => String(id))
    .filter((id) => mongoose.Types.ObjectId.isValid(id));
  if (!ids.length) return {};

  // A record has to have been SET, not just prescribed: a part-logged workout that was never
  // finished could otherwise claim a PR off numbers the client didn't complete. The activity
  // feed counts PRs from this same scan, so it would have announced them too.
  const query = {
    user: userId,
    isTemplate: { $ne: true },
    complete: true,
    training: {
      $elemMatch: {
        $elemMatch: { exercise: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) } },
      },
    },
  };
  // A record is historical by definition, so never let a future-dated row claim one. `beforeDate`
  // ("bests before this workout") narrows further when the caller passes it; both bounds apply.
  const recordsCutoff = new Date();
  recordsCutoff.setUTCHours(23, 59, 59, 999);
  query.date = { $lte: recordsCutoff };
  if (beforeDate) query.date.$lt = new Date(beforeDate);
  if (excludeWorkoutId && mongoose.Types.ObjectId.isValid(String(excludeWorkoutId))) {
    query._id = { $ne: excludeWorkoutId };
  }

  const workouts = await Training.find(query).select("date training").lean();
  const wanted = new Set(ids);
  const records = {};
  workouts.forEach((workout) => {
    workout.training?.forEach((circuit) => {
      circuit?.forEach((item) => {
        if (!item || item.isWarmup) return;
        const exerciseId = String(item.exercise?._id || item.exercise || "");
        if (!wanted.has(exerciseId)) return;
        const rec =
          records[exerciseId] ||
          (records[exerciseId] = {
            maxWeight: 0,
            maxEstOneRepMax: 0,
            maxRepsUnweighted: 0,
            maxSeconds: 0,
          });
        const reps = Array.isArray(item.achieved?.reps) ? item.achieved.reps : [];
        const weights = Array.isArray(item.achieved?.weight) ? item.achieved.weight : [];
        const seconds = Array.isArray(item.achieved?.seconds) ? item.achieved.seconds : [];
        const setCount = Math.max(reps.length, seconds.length);
        for (let i = 0; i < setCount; i += 1) {
          const r = Number(reps[i]) || 0;
          const w = Number(weights[i]) || 0;
          const sec = Number(seconds[i]) || 0;
          if (r > 0 && w > 0) {
            rec.maxWeight = Math.max(rec.maxWeight, w);
            rec.maxEstOneRepMax = Math.max(rec.maxEstOneRepMax, w * (1 + r / 30)); // Epley
          }
          if (r > 0 && w === 0) rec.maxRepsUnweighted = Math.max(rec.maxRepsUnweighted, r);
          if (sec > 0) rec.maxSeconds = Math.max(rec.maxSeconds, sec);
        }
      });
    });
  });
  return records;
};

// Historical per-exercise bests for PR-badge detection: heaviest set weight, best estimated
// 1RM (Epley, matching programGenerator), most reps in an unweighted set, longest hold.
// Scoped to workouts strictly BEFORE `beforeDate` and excluding `excludeWorkoutId`, so the
// workout being edited never competes with itself and an old workout still shows the records
// it set at the time. Warm-ups excluded. Body { user } targets self or a client
// (relationship-gated), matching get_exercise_progress_summary.
const get_exercise_records = async (req, res, next) => {
  try {
    const { user, exerciseIds, beforeDate, excludeWorkoutId } = req.body || {};
    const targetUserId = (typeof user === "object" ? user?._id : user) || res.locals.user._id;
    if (!mongoose.Types.ObjectId.isValid(String(targetUserId))) {
      return res.status(400).json({ error: "A valid user is required." });
    }
    const relationship = await checkClientRelationship(res.locals.user._id, targetUserId);
    const canView = String(res.locals.user._id) === String(targetUserId) || relationship?.accepted;
    if (!canView) return res.status(403).json({ error: "Restricted" });

    const records = await buildExerciseRecords({
      userId: targetUserId,
      exerciseIds,
      beforeDate,
      excludeWorkoutId,
    });
    return res.json({ records });
  } catch (err) {
    return next(err);
  }
};

// Preferred default sport for a NEW Sports workout: the user's MOST-USED favorite sport. Ties break
// by the order the sports sit in the user's favorites (first favorite wins). If they have favorites
// but haven't logged any yet, the first favorite; if no favorites, their most-used sport overall;
// nothing logged at all → "" (the client keeps its own default). Body { user } targets self or a
// client (relationship-gated), matching get_exercise_progress_summary.
const get_sports_default = async (req, res, next) => {
  try {
    const { user } = req.body || {};
    const targetUserId = (typeof user === "object" ? user?._id : user) || res.locals.user._id;
    if (!mongoose.Types.ObjectId.isValid(String(targetUserId))) {
      return res.status(400).json({ error: "A valid user is required." });
    }
    const relationship = await checkClientRelationship(res.locals.user._id, targetUserId);
    const canView = String(res.locals.user._id) === String(targetUserId) || relationship?.accepted;
    if (!canView) return res.status(403).json({ error: "Restricted" });

    const targetUser = await User.findById(targetUserId).select("favoriteSports").lean();
    const favorites = Array.isArray(targetUser?.favoriteSports) ? targetUser.favoriteSports : [];

    const agg = await Training.aggregate([
      {
        $match: {
          user: new mongoose.Types.ObjectId(String(targetUserId)),
          workoutType: "Sports",
          isTemplate: { $ne: true },
        },
      },
      { $group: { _id: "$sports.sport", count: { $sum: 1 } } },
    ]);
    const counts = {};
    agg.forEach((a) => { if (a._id) counts[a._id] = a.count; });

    let sport = "";
    if (favorites.length) {
      let best = -1;
      favorites.forEach((f) => {
        const c = counts[f] || 0;
        if (c > best) { best = c; sport = f; }
      });
    } else {
      const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
      sport = top ? top[0] : "";
    }
    return res.json({ sport, counts });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  create_training,
  update_training,
  emptyTrainingRefusal,
  get_training_by_id,
  get_training_by_ids,
  get_next_workout,
  get_workout_queue,
  get_workouts_by_date,
  get_weekly_training,
  get_exercise_list,
  get_exercise_history,
  get_exercise_progress_summary,
  get_exercise_records,
  buildExerciseRecords,
  get_sports_default,
};
