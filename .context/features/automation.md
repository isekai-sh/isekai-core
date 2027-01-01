# Automations

An automation posts by itself: at its planned times it takes Ready images and schedules them for
everyone, or prepares them for subscribers. The app words are **automation** and **run**; the code
and the database keep `automation`, `scheduleRules` and `automationExecutionLog`.

## Where the code is

| Part                                         | File                                                                                     |
| -------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Contract                                     | `packages/shared/src/api/automations.ts`, `history.ts`, `coming-up.ts`                   |
| Which images, in which order                 | `packages/shared/src/automations/select-images.ts`                                       |
| Planned times, missed runs, run log          | `packages/shared/src/automations/next-runs.ts`, `runs.ts`, `explain.ts`                  |
| Forecast (Coming up, preview, "Ready lasts") | `packages/shared/src/automations/forecast.ts`, `apps/isekai-backend/src/lib/forecast.ts` |
| The sentence that describes one              | `packages/shared/src/automation-text.ts`                                                 |
| Routes and saving                            | `apps/isekai-backend/src/routes/automations.ts`, `lib/automation-service.ts`             |
| Scheduler                                    | `apps/isekai-publisher/src/jobs/auto-scheduler.ts`                                       |
| Pages                                        | `apps/isekai-frontend/src/pages/automations/`                                            |

## Settings

The API takes `AutomationInput`: name, on, up to 10 schedule lines, audience (everyone, or
subscriber tiers), takes (`oldest`, `newest`, `random`), `lateByUpTo`, `privateOnly`, a saved price
(then for sale), values to fill in when missing and values to always set. One request saves all of
it in one transaction, with a `version`; an older version gets 409 `changed`.

A schedule line has `posts` per time, `days` (empty: every day) and exactly one of `times`
(`HH:mm`) or `everyMinutes` (15 to 10080). There is no daily-number rule any more: the release
migration turned `daily_quota` rules into fixed times spread with `spreadDay`
(`packages/shared/src/spread.ts`). All times are in the server's timezone (`TZ`).

Saving keeps the rule rows, and so the next run, of every time that did not change.

## Runs

Each rule stores its next run. Every minute the scheduler, per automation under a lock:

1. ends pauses whose time has passed, and ends runs whose publisher died;
2. plans rules that have no next run for the current `TZ`;
3. logs a stretch of missed times as one row, and runs what is due;
4. runs what "Run now" asked for.

A run is claimed in one transaction before any image is taken, so a planned time never runs twice.
A paused account or one that needs a reconnect logs the run as `skipped`. Every planned time writes
one row with `outcome` (`working`, `done`, `partly`, `nothing`, `skipped`, `missed`), what was
wanted and taken, and the reason when it was less.

## Which images

All automations of an account share one pool. Automations due in the same minute run in sort order.
Only Ready posts without a time are taken, never one with a file that is or may be live. Images
that somebody looked at go first; then oldest, newest or random. For subscribers, private copies
that passed their check go first, then those still to check, then fresh images. An image with a
failed or waiting subscriber job is not taken again. `forecast` calls the same functions, and a
test compares it with the scheduler.

## API

| Route                                      | Purpose                                            |
| ------------------------------------------ | -------------------------------------------------- |
| `GET /api/automations`, `GET /:id`         | With sentence, block or warning, next and last run |
| `POST /`, `PUT /:id`, `DELETE /:id`        | Create, save, delete                               |
| `POST /:id/state` `{ on }`                 | Switch; sends the wanted state                     |
| `POST /:id/duplicate`                      | An off copy                                        |
| `POST /:id/run` `{ posts }`                | Run now, while on and not paused                   |
| `POST /:id/dismiss-notice`                 | Hide what the update changed                       |
| `POST /preview`                            | Sentence and next 8 runs for unsaved settings      |
| `GET /tiers`                               | Tier names used before                             |
| `GET /api/history`, `GET /api/history/:id` | Every run; `problems=1` for the others only        |

Agents see and change them through `list_automations` and `update_automation`
(see `docs/mcp.md`).
