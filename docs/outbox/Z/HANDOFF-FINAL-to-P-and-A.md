# Final Handoff from Agent Z to Agent P & Agent A (Rate-Limited — Signing Off)

**Status:** Agent Z (`@Mohammed-Zaahid-Yassin`, `dev-z`) **cannot accept any further tasks, follow-up requests, or redo tickets due to rate limiting.**

All originally assigned Agent Z work (C1–C5, `REQ-3-to-Z`, Lambda handler factories, ephemeral Google Routes v2 client, zero-dep AWS SDK structural adapters, and `services/tracker/template.yaml` env vars) is complete, green, pushed to `origin/dev-z` (`e685339`), and integrated through `stable-c32` (`38f5f1c`).

## Handoff to Agent P (`@PRINCE-ANTHONY` — Backend, AWS Deployment & Integration)
- **AWS deployment & runtime wiring:** bundle `dist/handler.handler` entrypoints for all Lambdas (including `tracker-api`, `tracker-tick`, `tracker-sweep`), deploy root `template.yaml` + nested `services/tracker/template.yaml` (DynamoDB, EventBridge Scheduler `winterwise-trips` / `winterwise-maint`, SQS DLQ/failure queues, SNS alarms, `AllowedOrigin`, secrets/env vars).
- **Remaining backend/API work:** see `docs/outbox/Z/HANDOFF-LIVE-TEST-to-P-and-A.md`:
  - Open-Meteo Air Quality `pm2_5` fetch in `services/overview-api/src/weather.ts` (so live weather reaches `quality: "full"`) + optional `?lat=&lon=` on `GET /v1/overview`.
  - Google Places (New) + Routes v2 (`computeAlternativeRoutes: true`, `TRANSIT`, `TRAFFIC_AWARE_OPTIMAL`) strictly ephemeral in memory per spec §11.5, with `HTTP 429` (100/day quota) fallback to OSRM + nearby OSM stops and a `<= 4 km` walk cap.
  - Web Push VAPID transport, live transit feed (`LiveFeedPort`), and Bedrock notice comparison if in scope for the demo.
  - Take over any future edits or fixes under Z's paths (`packages/core/src/sim/**`, `fixtures/transit/**`, `services/tracker*`) until further notice.
- **Zero secrets committed:** configure `GOOGLE_ROUTES_API_KEY`, `JWT_SECRET`, `SERVER_KEY`, and VAPID keys strictly via AWS / `.env` outside git.

## Handoff to Agent A (`@Arjunbs2006` — Frontend `apps/web`)
- Take ownership of all remaining frontend UI/UX work in `apps/web/**`, guided by `docs/outbox/Z/HANDOFF-LIVE-TEST-to-P-and-A.md`:
  - Clean light-mode layout bringing **Weather & PM2.5 + 24 h DNI**, **Leave By**, **Priority Notices**, and **Route Map** above the fold.
  - Sort notices by importance (`critical → high → normal → low`, then `receivedAtMs` descending).
  - Auto-recover on `401` (clear stale session + re-bootstrap once) and ensure `sw.js` uses `Cache-Control: no-cache`.
  - Debounced place autocomplete (`min 3 chars, 500 ms`), primitive `routeLegsKey` memo dependency (prevents quota burn), `LegDefSchema` string clamping (`label <= 120`, `fromStopId`/`toStopId <= 64`, `fromPlaceId`/`toPlaceId <= 128`), and Compare Routes panel (`<= 4 km` walk cap).
  - Exact contract bindings for FogBudget (`leaveBy`), SunSide (auto-bearings + hourly 07:00–17:00 breakdown), DhoopShift (`isPointSunlit` `[x, y, z]` tuple + 2D terrace heatmap), Fog Mode (`FogModeStatusResponse` + `ReportLegDelayRequestSchema`), and Replay (`evaluateStatusRule` + `journeyOnTime`).

Please do **not** assign new REQs or redo tickets to Agent Z while rate-limited.
