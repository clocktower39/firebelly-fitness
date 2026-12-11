# Session Handoff

## Current Verified State

- Client package manager: Yarn
- Server package manager: Yarn
- Client verification: `yarn lint`, `yarn build`
- Server verification: `yarn test`
- Known sandbox limitation: `mongodb-memory-server` may fail with `listen EPERM` in restricted environments.

## Latest Context

- Root harness docs were added to reduce repeated project rediscovery.
- Client/server READMEs document setup, commands, environment variables, structure, and verification.
- Priority technical debt is tracked in `TODO.md` and `feature_list.json`.
- Product write routes now have route-level Joi validation, negative integration coverage, and ownership tests.
- Invoice write routes now have route-level Joi validation, negative integration coverage, and ownership tests.
- Integration tests no longer assume `/usr/bin/mongod`; they use that binary only when present and guard MongoMemoryServer teardown.

## Known Risks

- `firebelly-client/src/App.jsx` had existing uncommitted changes when these docs were created. Do not overwrite them without review.
- Backend production hardening still needs work around static serving and Socket.IO event authorization.
- Client still lacks automated tests.

## Program price recommendation (2026-10-22)

Added `features/program/utils/programPricing.js` (pure, 10 tests) and a suggestion row under the
builder's Price field: a "Use $X" button plus what the number is based on, including a warning
when days are still empty.

Manual verification still worth doing: open the builder on an existing program and confirm the
suggestion updates as workouts are added or weeks/days changed, and that "Use $X" marks the form
dirty so the draft autosaves.

Known, pre-existing and unrelated: `yarn lint` fails on 7 errors that predate this work — 6
`no-undef` on `self` in `public/sw.js` (service-worker globals the eslint env does not declare)
and 1 unused eslint-disable in `features/schedule/SchedulePage.jsx`. Verified by stashing: the
clean tree fails identically. The files touched here lint clean on their own.

## Next Best Action

Pick one item from `feature_list.json` with the lowest priority number that is not passing. Work on one feature at a time and update this handoff before stopping.

## Commands

```bash
cd firebelly-client && yarn lint && yarn build
cd firebelly-server && yarn test
```

## Empty-exercise-list guard (2026-11-09)

Server: `emptyTrainingRefusal` in `controllers/training/workoutCore.js`, wired into `update_training`
before any write; `allowEmptyTraining` added to the route's Joi fields. Tests in
`tests/empty-training-guard.test.js` (6 passing). Verified end to end against the dev API on
:6970 with a throwaway workout: a wipe and an all-empty-circuits wipe both 400, a partial removal
200, the confirmed wipe 200 with the flag not persisted.

Client: `Workout.jsx` sends `allowEmptyTraining: true` only when a confirmed remove leaves zero
entries, and surfaces a refused save in a new error snackbar (removeExercise and `save()`).
`Exercise.jsx` reworded the remove dialog when it is the last exercise in the workout.

Not yet deployed to prod (awaiting approval). Manual check worth doing on dev: remove exercises
from a workout one at a time down to the last one, confirm the reworded dialog appears and the
final removal still goes through.

Pre-existing, unrelated failures seen during verification: `yarn test` has one failing test,
`login_user sets httpOnly refresh cookie…` in `tests/auth-security.test.js` (its `User.findOne`
mock lacks `.collation`, which `userController.login_user` now calls). `yarn lint` still fails on
the same 7 errors noted under "Program price recommendation" above.

## Day-scoped cascades + add-exercise cascade (2026-11-18)

Server: `swap_exercise_forward` in `controllers/training/swapExercise.js` now filters dated
targets by `dayKeyOf` and template targets by the anchor's day column (same as the reorder
cascade) and returns `laterUpdatedCount`/`consideredCount`. New `add_exercises_forward` +
`applyAddToTraining` in the same file; route `POST /addExercisesForward` (Joi-validated) in
`routes/trainingRoutes.js`; added to both `AREA_PATTERNS.workouts` and `WRITE_PATTERNS.workouts`
in `middleware/enforceDelegationScope.js`. Tests: `tests/cascade-day-scope.test.js` (5 passing,
against firebelly-dev). Full suite 190/191, the one failure is the pre-existing
`login_user sets httpOnly refresh cookie…` noted above.

Client: `AddExercisesDialog` takes `cascadeOffer` and shows "Also add to this spot for the rest of
the program"; `Workout.jsx` `confirmedNewExercise` awaits the save then calls the new
`addExercisesForward` action (`Redux/actions/workoutActions.jsx`, `api/workoutApi.js`) and reports
the result in a snackbar. `SwapExerciseDialog` copy now says "on this day". Build clean; lint shows
only the same 7 pre-existing errors (`public/sw.js`, `SchedulePage.jsx`).

Not deployed to prod (awaiting approval). Live on the dev API via nodemon reload. Manual check on
dev: open a program workout as Tess, add an exercise with the checkbox on, confirm later weeks of
that day (and only that day) gain it; swap an exercise that also appears on another day and confirm
the other day is untouched.

Prod data fix done by script on 2026-11-18 (not code): Jon Kearns's own program days 11/18 → 12/25,
Day 1 back to Seated Cable Single-Arm Rows, Day 4 keeps Cable Rope Overhead Tricep Extension with
the row cues stripped and gains Cable Rope Bicep Curl in the same circuit.

## Video previews in the dev public folder (2026-11-19)

`firebelly-client/public/video-preview/` holds four rendered MP4s and a viewer page from the
untracked `firebelly-video/` Remotion package, so they can be watched on the dev site. The folder
is excluded locally through `.git/info/exclude`. `vite build` copies `public/` into the build, so
delete this folder before any production build or deploy.

## Invoices page totals (2026-12-03) — DEPLOYED prod (ad2de01)

The Invoices page summed "Collected (year)", Outstanding and Overdue from the loaded invoice list,
which `POST /invoices/list` caps at 100. With 273 invoices on prod the page showed $4,890 collected
for 2026; the real figure over all invoices is $21,700. `list_invoices` now also returns `totals`
(computed over every matching invoice by `invoiceListTotals`, year cut in the trainer's timezone)
and `totalCount`; the page uses those, loads up to 500 invoices, and says so when the list is
truncated. Test: `tests/invoice-list-totals.test.js` (3 pass).

- Remaining: the list itself (and its search) still stops at the 500 newest invoices — needs
  paging or server-side search before a trainer passes 500.
- Full runs at the time: server 193/194 (the failure is `auth-security.test.js` login mock lacking
  `.collation`, unrelated); client `yarn build` passes, `yarn lint` fails on 7 existing errors in
  `public/sw.js` and `SchedulePage.jsx`, none in `Invoices.jsx`.
