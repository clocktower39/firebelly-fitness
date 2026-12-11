# Decisions

Record decisions that future sessions must preserve.

## 2026-06-08: Use Yarn for both repos

Decision: All documented install, dev, build, lint, and test commands use Yarn.

Rationale: Both `firebelly-client` and `firebelly-server` are Yarn-managed projects.

## 2026-06-08: Keep access tokens out of localStorage

Decision: Access tokens stay in memory. Refresh tokens are httpOnly cookies managed by the server with rotation and revocation.

Rationale: Persistent access tokens increase XSS blast radius. The current API client supports refresh/retry and tab-to-tab hydration without localStorage access-token persistence.

## 2026-06-08: Prefer feature modules for new frontend work

Decision: New or refactored UI/domain code should live in `src/features/<feature>` where practical.

Rationale: Legacy route/component folders contain large files. Feature modules reduce discovery cost and make future refactors safer.

## 2026-06-08: Keep `AGENTS.md` short and split durable context

Decision: Root `AGENTS.md` is an entry point, not a full manual. Detailed context belongs in `docs/`.

Rationale: A short entry file gives agents the startup path and hard constraints without burying important rules in a giant instruction file.

## Pending: Static asset serving policy

Decision needed: Replace broad `express.static(__dirname)` with explicit public asset routes only.

Rationale: Serving the server directory as static content is too broad for production.

## 2026-10-22: Price programs by workout count, not by length

Decision: A program's recommended price is `$20 + $1.75 per workout`, rounded to the nearest $10, with a $30 floor and no ceiling. The count is the workouts **actually built** (slots holding a `workoutId`), never `weeksCount × daysPerWeek`. The rule lives in `firebelly-client/src/features/program/utils/programPricing.js` and is surfaced as a suggestion in the program builder.

Rationale: Pricing by length alone ignores half the content — a 4-week 3-day program is 12 workouts while a 4-week 6-day is 24. The previous weeks-only ladder charged $79 for a 72-workout program and $39 for a 12-workout one, six times the content for twice the price. Counting built workouts rather than the declared grid also stops a half-finished shell carrying a full price: one program in the library declares 8×2 but holds 2 workouts.

The $20 base is what keeps short programs above the amount anyone will transact for; without it an 8-workout block prices at $14. Prices are round multiples of $10 by the trainer's preference — no charm pricing.

Scope: client-side only. The server stores whatever price is saved and applies no pricing logic, so there is one copy of the rule and nothing to drift. If a future marketplace needs to price server-side, move the module to a shared location rather than duplicating it.

## 2026-11-09: A save may only empty a workout's exercise list on purpose

Decision: `POST /updateTraining` refuses (400) any update whose `training` array holds zero entries when the stored workout still has exercises and the resulting `workoutType` is a lifting type (anything other than Cardio, Sports, Yoga or Pilates). The request can opt in with `allowEmptyTraining: true`, a transport-only flag that is validated by the route schema but is not in `TRAINING_UPDATE_FIELDS`, so it is never persisted. The client sends it from exactly one place: the remove-exercise action, after the user has confirmed a dialog that says this is the last exercise in the workout. The rule lives in `emptyTrainingRefusal` in `controllers/training/workoutCore.js`.

Rationale: On 2026-11-06 a client's assigned program day arrived as `training: []` with nothing else wrong, and nothing in the save path objected. Every exercise, coaching cue and seeded load vanished, and there was no way to tell how: a workout's exercise list has no edit history, and the audit log records only trainer view-as actions. The workout had to be rebuilt by hand from the program template plus the following week's copy. Mongoose's `required` on an array accepts `[]`, so the model offers no protection. Refusing the wipe server-side closes every client path at once (stale drafts, races, a bulk filter that matched nothing), while the explicit flag keeps the one legitimate case, deliberately clearing a workout, a single confirmed click.

Scope: activity logs are exempt because their prescription lives in `cardio`/`sports`/`yoga`/`pilates`, not in `training`. An already-empty workout, a workout with only empty circuits, and partial removals are unaffected. The Workout page now shows a snackbar when a save is refused instead of silently keeping a stale local list.

## 2026-11-18: A forward cascade is scoped to one program day

Decision: Every "apply to the rest of the program" action on a workout (swap an exercise, reorder exercises, and the new add-exercise cascade) targets the same program day only: later weeks' copies of the day the trainer edited, never the program's other days. Day identity is `dayKeyOf` in `services/reactiveProgression.js` (`programDay`, else the day ordinal in the title) for a client's dated workouts, and the same day column of `Program.weeks` for a template in the builder. Completed workouts are never rewritten. The rule lives in `controllers/training/swapExercise.js`; the reorder cascade already worked this way, the swap cascade now does too.

Rationale: The swap cascade scoped by program and date alone, so swapping a row for a tricep extension on Day 4 also rewrote every later Day 1 that used the row (2026-11-15, the trainer's own program). "Going forward" means this spot on this day; an exercise that appears on two days is two separate prescriptions, and only the one the trainer is looking at should change.

Scope: `POST /addExercisesForward` adds the entries just added to one circuit to the same circuit of the same day in later unfinished workouts, copying the prescription and starting each copy with nothing achieved; a target that already holds the exercise is skipped, so a repeat adds nothing twice. A deload week receives the full-week scheme, since the server has no per-week scaling for an ad-hoc entry; the trainer trims it there. The client offers it as a checkbox in the Add Exercises dialog when the workout belongs to a program.
