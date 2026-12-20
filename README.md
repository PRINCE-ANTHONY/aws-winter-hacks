# WinterWise (`aws-winter-hacks`)

Deadline-aware commute, seat-sunlight, and terrace-drying assistant built to [WinterWise_Architecture_v3_7_final.pdf](docs/spec/WinterWise_Architecture_v3_7_final.pdf).

## Live Integration Status
> Maintained by Agent P (integrator). Always pull `origin/backup` and check this table before pushing.

- **Last checked:** `2026-12-20 18:40 IST`
- **Current stable (`origin/backup`):** `stable-c34` (`64a6e9a` — Open-Meteo `pm2_5` + `?lat=&lon=`) → promoting `stable-c35` (Google Routes 10-min in-memory cache, `4 km` walk cap, `429` hook)
- **Previous stable (`origin/main`):** `stable-c33` (`5d6114b`) → advancing to `stable-c34` (`64a6e9a`)
- **Overall gate:** **ALL GREEN** (`pnpm test:all`, `pnpm typecheck` 14/14, `services/overview-api` 14/14, `services/route-api` 15/15, `tests/edge` 18/18, `tests/integration` 5/5, `scripts/preflight.mjs` 8/8)
- **Active errors / conflicts / redo tickets:** **None**

| Agent | Branch | Latest Integrated SHA | Status | Action Needed |
|---|---|---|---|---|
| **P** | `dev-p` | `stable-c35` (pending push) | `READY` | Close GitHub Issue #1 + verify rulesets |
| **Z** | `dev-z` | `e685339` | `READY` | None (handoff items #1 & #2 shipped!) |
| **H** | `dev-h` | `b8c9e8a` | `READY` | Sync to latest `backup` |
| **A** | `dev-a` | `3141e20` | `READY` | Finalize UI/UX redesign per Z handoff |

<!-- INTEGRATION_ISSUES_START -->
_No active integration issues._
<!-- INTEGRATION_ISSUES_END -->

Five modules share one Trip:
- **Overview**: weather, notices (with conflict detection and honest `comparison unavailable` state when AI is down), Leave By staleness rules
- **FogBudget**: counter-based seeded Monte Carlo (`Philox4x32-10`, 5,000 trials) over a dated timeline with overtaking-express handling and `UNKNOWN` bounds `[L, B]`
- **Fog Mode**: live tracking (10-rule status table, shared delay model, 2,000-trial parity with planner, fenced 19-item DynamoDB commits, per-destination delivery leases, alternatives)
- **SunSide**: vertical-window seat exposure using Meinel clear-sky DNI beam ratio
- **DhoopShift**: terrace drying plan with 336 m one-step shortcut and exact exhaustive web worker fallback

## Workspace & ownership
See [ownership.json](ownership.json), [AGENTS.md](AGENTS.md), and [docs/CONTRACT.md](docs/CONTRACT.md).
- **P** (`@PRINCE-ANTHONY`, `dev-p`, integrator): `packages/contracts`, `packages/core/src/index.ts`, `services/shared`, `services/infra`, `services/overview-api`, `services/route-api`, root `template.yaml`, `scripts/`, `tests/edge`, `tests/integration`
- **Z** (`@Mohammed-Zaahid-Yassin`, `dev-z`): `packages/core/src/sim`, `fixtures/transit`, `services/tracker`, `services/tracker-api`, `services/tracker-tick`, `services/tracker-sweep`
- **H** (`@Programmer04-alt`, `dev-h`): `packages/core/src/sun`, `packages/modules`, `fixtures/sun`
- **A** (`@Arjunbs2006`, `dev-a`): `apps/web`

> **Contributor attribution note:** All 19 commits on `dev-a` (`apps/web/**`, 12 feature/status commits + 7 sync merges) were authored by **Arjun BS (`@Arjunbs2006`)**. The first 18 (`fd568bd`–`f3ff164`) were committed with the placeholder email `arjun@email.com` before switching to the verified GitHub email `arjunbs316@gmail.com` in `f99d286`. Shared `main`/`backup` history is intentionally not rewritten so all teammate branches remain valid.

## Commands
```bash
pnpm install
pnpm typecheck
pnpm test:all
pnpm test:edge
pnpm test:integration
node scripts/preflight.mjs
```

## Privacy & demo notes
- **No Google-derived persistence (spec §11.5)**: no per-leg durations, ranges, triangle parameters, polylines, or geometry are stored in DynamoDB, logs, or caches. Road bounds live in memory only inside the 10-minute signed scenario.
- **Deletion & retention (spec §11.4)**: `DELETE /v1/device` revokes the device immediately (`tokenVersion + 1`) and returns a 128-bit receipt capability for `GET /v1/deletions/{receiptId}` (no token needed). If cleanup is interrupted and never polled, remaining records expire via TTL (up to 90 days + 48 hours) and S3 lifecycle rules — TTL is retention, not verified erasure. Chrome Web Speech audio and enabled Bedrock invocation logging are outside app erasure.
- **Demo alerts (spec §13)**: live transit feeds are unreliable; schedule-only or assumed-progress risk produces an in-app banner rather than a push alert. Demo push alerts come from clearly labelled synthetic Replay fixtures or fresh manual reports.
