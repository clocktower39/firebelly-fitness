// A swap or an added exercise cascades to the SAME program day only — Day 4's change must never
// touch Day 1 — and never to a completed workout. Runs against the local dev database.
const test = require("node:test");
const assert = require("node:assert");
const mongoose = require("mongoose");

process.env.DBURL = process.env.DBURL || "mongodb://127.0.0.1:27017/firebelly-dev";
const Training = require("../models/training");
const Exercise = require("../models/exercise");
const Program = require("../models/program");
const { swap_exercise_forward, add_exercises_forward, applyAddToTraining } = require("../controllers/training/swapExercise");

const call = async (fn, body, user) => {
  let payload = null, statusCode = 200, err = null;
  const res = { locals: { user }, status(c) { statusCode = c; return this; }, json(v) { payload = v; return this; } };
  await fn({ body }, res, (e) => { err = e; });
  if (err) throw err;
  return { statusCode, payload };
};

const TAG = "CDS ";
let owner, stranger, row, tri, curl, made = [];
const entry = (exerciseId, sets = 3) => ({
  exercise: exerciseId, exerciseType: "Reps", isWarmup: false,
  goals: { sets, minReps: Array(sets).fill(0), maxReps: Array(sets).fill(0), exactReps: Array(sets).fill(8),
           weight: Array(sets).fill(50), percent: Array(sets).fill(0), seconds: Array(sets).fill(0), oneRepMax: 0, rpe: Array(sets).fill(0) },
  achieved: { sets: 0, reps: Array(sets).fill(0), weight: Array(sets).fill(0), percent: Array(sets).fill(0), seconds: Array(sets).fill(0) },
  techniques: [], coachNote: "", progression: { mode: "feedback", step: 0, unit: "weight", applyTo: "top" },
});
const mk = (extra) =>
  new Training({ user: owner._id, category: ["Strength"], workoutType: "Strength", ...extra })
    .save().then((d) => { made.push(d._id); return d; });
const ids = (doc) => doc.training.map((c) => c.map((e) => String(e.exercise?._id || e.exercise)));

test.before(async () => {
  await mongoose.connect(process.env.DBURL);
  assert.equal(mongoose.connection.name, "firebelly-dev", "tests must not touch live data");
  owner = { _id: new mongoose.Types.ObjectId(), isTrainer: true };
  stranger = { _id: new mongoose.Types.ObjectId(), isTrainer: false };
  await Exercise.deleteMany({ exerciseTitle: /^CDS / });
  [row, tri, curl] = await Promise.all(
    ["CDS Row", "CDS Tricep", "CDS Curl"].map((t) => new Exercise({ exerciseTitle: t, measurementType: "reps" }).save())
  );
});
test.after(async () => {
  await Training.deleteMany({ _id: { $in: made } });
  await Exercise.deleteMany({ exerciseTitle: /^CDS / });
  await Program.deleteMany({ title: /^CDS / });
  await mongoose.disconnect();
});

// Three weeks of a two-day program; the row sits on BOTH days.
const seedWeeks = async (prefix) => {
  const programId = new mongoose.Types.ObjectId(); // one program per scenario
  const docs = {};
  for (let w = 1; w <= 3; w += 1) {
    for (const d of [1, 2]) {
      docs[`W${w}D${d}`] = await mk({
        title: `${TAG}${prefix} Week ${w} Day ${d}`, date: new Date(Date.UTC(2031, 0, (w - 1) * 7 + d)),
        programId, programWeek: w, programDay: d,
        training: d === 1 ? [[entry(row._id)], [entry(tri._id)]] : [[entry(curl._id), entry(row._id)]],
      });
    }
  }
  return docs;
};

test("a dated swap on Day 1 cascades to later Day 1s only — Day 2 keeps its row", async () => {
  const d = await seedWeeks("swap");
  await Training.updateOne({ _id: d.W3D1._id }, { $set: { complete: true } });
  const { statusCode, payload } = await call(swap_exercise_forward, {
    anchorWorkoutId: String(d.W1D1._id), fromExercise: String(row._id), toExercise: String(tri._id),
    scope: "forward", circuitIndex: 0, entryIndex: 0,
  }, owner);
  assert.equal(statusCode, 200);
  assert.equal(payload.updatedCount, 2, "W1D1 + W2D1");
  assert.equal(payload.laterUpdatedCount, 1);
  assert.equal(payload.consideredCount, 1, "W2D1 is the only eligible later Day 1 (W3D1 is complete)");
  const after = Object.fromEntries(await Promise.all(Object.entries(d).map(async ([k, v]) => [k, await Training.findById(v._id).lean()])));
  assert.deepEqual(ids(after.W1D1)[0], [String(tri._id)]);
  assert.deepEqual(ids(after.W2D1)[0], [String(tri._id)]);
  assert.deepEqual(ids(after.W3D1)[0], [String(row._id)], "completed workout untouched");
  for (const k of ["W1D2", "W2D2", "W3D2"]) assert.deepEqual(ids(after[k])[0], [String(curl._id), String(row._id)], `${k} untouched`);
});

test("a template swap cascades down its own day column only", async () => {
  const slots = {};
  for (let w = 0; w < 2; w += 1) for (let di = 0; di < 2; di += 1) {
    slots[`${w}${di}`] = await mk({ title: `${TAG}tpl W${w} D${di}`, isTemplate: true, isProgramDay: true,
      training: [[entry(row._id)]] });
  }
  const program = await new Program({
    ownerId: owner._id, title: "CDS Program", description: "x", weeksCount: 2, daysPerWeek: 2, status: "DRAFT",
    weeks: [[{ dayIndex: 1, workoutId: slots["00"]._id }, { dayIndex: 2, workoutId: slots["01"]._id }],
            [{ dayIndex: 1, workoutId: slots["10"]._id }, { dayIndex: 2, workoutId: slots["11"]._id }]],
  }).save();
  const { statusCode, payload } = await call(swap_exercise_forward, {
    anchorWorkoutId: String(slots["01"]._id), fromExercise: String(row._id), toExercise: String(curl._id),
    scope: "forward", programId: String(program._id), circuitIndex: 0, entryIndex: 0,
  }, owner);
  assert.equal(statusCode, 200);
  assert.equal(payload.updatedCount, 2, "Day 2 of week 1 and week 2");
  const after = Object.fromEntries(await Promise.all(Object.entries(slots).map(async ([k, v]) => [k, await Training.findById(v._id).lean()])));
  assert.deepEqual(ids(after["01"])[0], [String(curl._id)]);
  assert.deepEqual(ids(after["11"])[0], [String(curl._id)]);
  assert.deepEqual(ids(after["00"])[0], [String(row._id)], "Day 1 untouched");
  assert.deepEqual(ids(after["10"])[0], [String(row._id)], "Day 1 untouched");
});

test("an added exercise lands in the same circuit of later same-day workouts, cleanly and once", async () => {
  const d = await seedWeeks("add");
  await Training.updateOne({ _id: d.W3D2._id }, { $set: { complete: true } });
  const added = { ...entry(tri._id, 4), achieved: { sets: 0, reps: [12, 12, 12, 12], weight: [20, 20, 20, 20], percent: [0, 0, 0, 0], seconds: [0, 0, 0, 0] },
    feedback: { difficulty: 2, comments: [] }, _id: "junk", isWarmup: true, somethingElse: 1 };
  const body = { anchorWorkoutId: String(d.W1D2._id), circuitIndex: 0, entries: [added] };
  const first = await call(add_exercises_forward, body, owner);
  assert.equal(first.statusCode, 200);
  assert.equal(first.payload.updatedCount, 1, "only W2D2: the anchor is the editor's, W3D2 is complete");
  assert.equal(first.payload.consideredCount, 1);
  const w2d2 = await Training.findById(d.W2D2._id).lean();
  assert.deepEqual(ids(w2d2), [[String(curl._id), String(row._id), String(tri._id)]]);
  const copy = w2d2.training[0][2];
  assert.equal(copy.isWarmup, false);
  assert.deepEqual(copy.goals.exactReps, [8, 8, 8, 8], "prescription copied");
  assert.deepEqual(copy.achieved.reps, [0, 0, 0, 0], "nothing achieved yet");
  assert.equal(copy.feedback.difficulty, null);
  assert.equal(copy.somethingElse, undefined, "unknown fields dropped");
  for (const k of ["W1D1", "W2D1", "W3D1"]) assert.deepEqual(ids(await Training.findById(d[k]._id).lean()), [[String(row._id)], [String(tri._id)]], `${k} untouched`);
  assert.deepEqual(ids(await Training.findById(d.W3D2._id).lean()), [[String(curl._id), String(row._id)]], "completed untouched");
  assert.deepEqual(ids(await Training.findById(d.W1D2._id).lean()), [[String(curl._id), String(row._id)]], "anchor left to the editor");

  const again = await call(add_exercises_forward, body, owner);
  assert.equal(again.payload.updatedCount, 0, "re-run adds nothing twice");
  assert.equal(again.payload.consideredCount, 1);
});

test("adding into a missing or warm-up circuit falls back sensibly", () => {
  const warm = { ...entry(row._id), isWarmup: true };
  const r1 = applyAddToTraining([[warm], [entry(curl._id)]], 0, [entry(tri._id)]);
  assert.deepEqual(r1.training.map((c) => c.map((e) => String(e.exercise))), [[String(row._id)], [String(curl._id), String(tri._id)]]);
  const r2 = applyAddToTraining([[entry(curl._id)]], 5, [entry(tri._id)]);
  assert.deepEqual(r2.training.map((c) => c.map((e) => String(e.exercise))), [[String(curl._id), String(tri._id)]]);
  const r3 = applyAddToTraining([], 0, [entry(tri._id)]);
  assert.deepEqual(r3.training.map((c) => c.map((e) => String(e.exercise))), [[String(tri._id)]]);
});

test("someone else cannot cascade into a client's program", async () => {
  const d = await seedWeeks("auth");
  const r = await call(add_exercises_forward, { anchorWorkoutId: String(d.W1D1._id), circuitIndex: 0, entries: [entry(curl._id)] }, stranger);
  assert.equal(r.statusCode, 403);
  const s = await call(swap_exercise_forward, { anchorWorkoutId: String(d.W1D1._id), fromExercise: String(row._id), toExercise: String(curl._id) }, stranger);
  assert.equal(s.statusCode, 403);
});
