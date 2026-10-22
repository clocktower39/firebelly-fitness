// The pricing rule. These exist because the first version of this ladder priced by weeks alone
// and charged the same for a 4-week 3-day program as for a 4-week 6-day one.
import test from "node:test";
import assert from "node:assert";
import {
  PRICING_MODEL,
  countBuiltWorkouts,
  priceForWorkouts,
  recommendProgramPrice,
} from "./programPricing.js";

const weeksOf = (weekCount, daysPerWeek, builtPerWeek = daysPerWeek) =>
  Array.from({ length: weekCount }, () =>
    Array.from({ length: daysPerWeek }, (_, d) => ({
      dayIndex: d + 1,
      workoutId: d < builtPerWeek ? `w${d}` : null,
    }))
  );

test("more workouts costs more, at equal weeks", () => {
  const threeDay = recommendProgramPrice({ weeks: weeksOf(4, 3), weeksCount: 4, daysPerWeek: 3 });
  const sixDay = recommendProgramPrice({ weeks: weeksOf(4, 6), weeksCount: 4, daysPerWeek: 6 });
  assert.equal(threeDay.workouts, 12);
  assert.equal(sixDay.workouts, 24);
  assert.equal(threeDay.price, 40);
  assert.equal(sixDay.price, 60);
  assert.ok(sixDay.price > threeDay.price, "the whole point: 4x6 must cost more than 4x3");
});

test("the published ladder", () => {
  const expected = [
    [8, 30], [12, 40], [24, 60], [32, 80], [36, 80],
    [40, 90], [48, 100], [72, 150], [108, 210],
  ];
  expected.forEach(([workouts, price]) =>
    assert.equal(priceForWorkouts(workouts), price, `${workouts} workouts should be $${price}`));
});

test("prices are round — no charm pricing", () => {
  for (let n = 1; n <= 150; n += 1) {
    const p = priceForWorkouts(n);
    assert.equal(p % PRICING_MODEL.roundTo, 0, `${n} workouts gave $${p}, not a round number`);
  }
});

test("price never falls as the program grows", () => {
  let last = 0;
  for (let n = 1; n <= 200; n += 1) {
    const p = priceForWorkouts(n);
    assert.ok(p >= last, `price fell at ${n} workouts: $${last} -> $${p}`);
    last = p;
  }
});

test("the floor stops short programs pricing at nothing", () => {
  // Without the floor a 1-workout program prices at $20 and a 4-workout one at $30.
  assert.equal(priceForWorkouts(1), PRICING_MODEL.floor);
  assert.equal(priceForWorkouts(4), PRICING_MODEL.floor);
  assert.equal(priceForWorkouts(0), null, "nothing built means nothing to recommend");
  assert.equal(priceForWorkouts(-5), null);
});

test("counts the workouts actually built, not the declared grid", () => {
  // The shape of a half-built program: 8 weeks x 2 days declared, one day filled in.
  const weeks = weeksOf(8, 2, 1);
  const r = recommendProgramPrice({ weeks, weeksCount: 8, daysPerWeek: 2 });
  assert.equal(r.workouts, 8, "8 built, not the 16 declared");
  assert.equal(r.declared, 16);
  assert.equal(r.empty, 8);
  assert.equal(r.complete, false);
  assert.equal(r.price, 30, "priced on what it holds, not what it claims");
});

test("a fully built program reports complete", () => {
  const r = recommendProgramPrice({ weeks: weeksOf(12, 6), weeksCount: 12, daysPerWeek: 6 });
  assert.equal(r.workouts, 72);
  assert.equal(r.complete, true);
  assert.equal(r.empty, 0);
  assert.equal(r.price, 150);
});

test("an empty program recommends nothing rather than the floor", () => {
  const r = recommendProgramPrice({ weeks: weeksOf(4, 3, 0), weeksCount: 4, daysPerWeek: 3 });
  assert.equal(r.workouts, 0);
  assert.equal(r.price, null);
  assert.equal(r.complete, false);
});

test("short programs carry more per workout, which is the base fee doing its job", () => {
  const short = recommendProgramPrice({ weeks: weeksOf(4, 2), weeksCount: 4, daysPerWeek: 2 });
  const long = recommendProgramPrice({ weeks: weeksOf(18, 6), weeksCount: 18, daysPerWeek: 6 });
  assert.ok(short.perWorkout > long.perWorkout);
  assert.ok(long.perWorkout > 1.5 && short.perWorkout < 4, "both stay in a sane band");
});

test("survives the shapes a half-written program actually has", () => {
  assert.equal(countBuiltWorkouts(undefined), 0);
  assert.equal(countBuiltWorkouts([]), 0);
  assert.equal(countBuiltWorkouts([null, undefined]), 0);
  assert.equal(countBuiltWorkouts([[{ workoutId: null }, {}, null]]), 0);
  assert.equal(countBuiltWorkouts([[{ workoutId: "a" }], [{ workoutId: "b" }]]), 2);
  const r = recommendProgramPrice();
  assert.equal(r.workouts, 0);
  assert.equal(r.price, null);
});
