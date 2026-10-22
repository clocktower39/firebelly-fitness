// What a program is worth, as one rule in one place.
//
// Pricing used to be judged by length alone, which ignores half the content: a 4-week 3-day
// program is 12 workouts and a 4-week 6-day is 24, and a weeks-only ladder charges the same for
// both. It priced a 72-workout block at $79 while a 12-workout block was $39 — six times the
// content for twice the price.
//
//   price = base + perWorkout x workouts, rounded to the nearest $10, floored
//
// The base is what keeps a short program above the amount anyone will bother transacting for;
// without it an 8-workout block prices at $14. Round numbers are deliberate — no charm pricing.
//
// Pure on purpose: no React, no MUI, no formatting. Every rule here is directly testable.

export const PRICING_MODEL = {
  base: 20,
  perWorkout: 1.75,
  roundTo: 10,
  floor: 30,
};

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// Workouts ACTUALLY BUILT, not weeksCount x daysPerWeek. A program can declare a size it never
// filled in — one in the live library says 8x2 but holds 2 workouts — and pricing that off its
// declared size puts a full sticker on an empty shell.
export const countBuiltWorkouts = (weeks) =>
  (Array.isArray(weeks) ? weeks : []).reduce(
    (total, week) =>
      total + (Array.isArray(week) ? week.filter((day) => day && day.workoutId).length : 0),
    0
  );

export const priceForWorkouts = (workouts) => {
  const n = num(workouts);
  if (n <= 0) return null;
  const { base, perWorkout, roundTo, floor } = PRICING_MODEL;
  const raw = base + perWorkout * n;
  return Math.max(floor, Math.round(raw / roundTo) * roundTo);
};

// Everything the UI needs to show a recommendation and explain it.
//
// `complete` is false while days are still empty. The recommendation is still returned — a
// half-built program has a real price for what it holds today — but the caller should say what
// the number is based on, so a trainer mid-build doesn't read it as final.
export const recommendProgramPrice = ({ weeks, weeksCount, daysPerWeek } = {}) => {
  const workouts = countBuiltWorkouts(weeks);
  const declared = num(weeksCount) * num(daysPerWeek);
  const price = priceForWorkouts(workouts);
  return {
    workouts,
    declared,
    empty: Math.max(0, declared - workouts),
    price,
    complete: workouts > 0 && workouts >= declared,
    perWorkout: price && workouts ? price / workouts : null,
  };
};
