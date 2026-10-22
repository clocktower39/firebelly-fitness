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
