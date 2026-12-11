// A save may only clear a lifting workout's exercise list on purpose (2026-11-06: a client's
// program day arrived as `training: []` and nothing objected). These pin the refusal, its
// explicit opt-in, and the activity-log exemption.
process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-access-secret";

const test = require("node:test");
const assert = require("node:assert/strict");
const trainingController = require("../controllers/trainingController");
const Training = require("../models/training");
const ScheduleEvent = require("../models/scheduleEvent");
const { createMockRes, createThenableQuery } = require("./helpers");

const { emptyTrainingRefusal } = trainingController;
const entry = { exercise: "ex1", exerciseType: "Reps", goals: { sets: 3 } };
const full = { _id: "w1", user: "client1", workoutType: "Strength", training: [[entry], [entry, entry]] };

test("emptying a lifting workout that still has exercises is refused", () => {
  assert.ok(emptyTrainingRefusal(full, { training: [] }));
  assert.ok(emptyTrainingRefusal(full, { training: [[], []] }), "empty circuits are still empty");
  assert.ok(emptyTrainingRefusal({ ...full, workoutType: undefined }, { training: [] }), "legacy docs default to Strength");
});

test("the explicit opt-in, an already-empty workout, and partial removals pass", () => {
  assert.equal(emptyTrainingRefusal(full, { training: [], allowEmptyTraining: true }), null);
  assert.equal(emptyTrainingRefusal({ ...full, training: [] }, { training: [] }), null);
  assert.equal(emptyTrainingRefusal({ ...full, training: [[]] }, { training: [] }), null);
  assert.equal(emptyTrainingRefusal(full, { training: [[entry]] }), null);
  assert.equal(emptyTrainingRefusal(full, { title: "Renamed" }), null, "a save without the list is untouched");
  assert.ok(emptyTrainingRefusal(full, { training: [], allowEmptyTraining: "true" }), "only a real boolean counts");
});

test("activity logs are exempt: their prescription lives outside the exercise list", () => {
  for (const workoutType of ["Cardio", "Sports", "Yoga", "Pilates"]) {
    assert.equal(emptyTrainingRefusal({ ...full, workoutType }, { training: [] }), null, workoutType);
    assert.equal(emptyTrainingRefusal(full, { training: [], workoutType }), null, `switching to ${workoutType}`);
  }
});

const withMocks = async (existing, body, run) => {
  const originalFindById = Training.findById;
  const originalFindByIdAndUpdate = Training.findByIdAndUpdate;
  const originalScheduleFindOne = ScheduleEvent.findOne;
  let capturedUpdate = null;
  try {
    Training.findById = () => ({ lean: async () => existing });
    Training.findByIdAndUpdate = (_id, update) => {
      capturedUpdate = update;
      return createThenableQuery({ ...existing, ...update.$set });
    };
    ScheduleEvent.findOne = async () => null;
    const req = { body: { _id: existing._id, training: body } };
    const res = createMockRes();
    res.locals.user = { _id: existing.user, isTrainer: false }; // the client saving their own workout
    await trainingController.update_training(req, res, (err) => {
      throw err;
    });
    await run(res, () => capturedUpdate);
  } finally {
    Training.findById = originalFindById;
    Training.findByIdAndUpdate = originalFindByIdAndUpdate;
    ScheduleEvent.findOne = originalScheduleFindOne;
  }
};

test("update_training refuses the wipe with 400 and writes nothing", async () => {
  await withMocks(full, { ...full, training: [] }, async (res, update) => {
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /remove every exercise/);
    assert.equal(update(), null);
  });
});

test("update_training applies the wipe when the user confirmed it, without persisting the flag", async () => {
  await withMocks(full, { ...full, training: [], allowEmptyTraining: true }, async (res, update) => {
    assert.equal(res.statusCode, 200);
    assert.deepEqual(update().$set.training, []);
    assert.equal(Object.hasOwn(update().$set, "allowEmptyTraining"), false);
  });
});
