# Live-Test Handoff from Z to P & A (secret-free)

Per `AGENTS.md` and `ownership.json`, Agent Z did **not** edit `apps/web/**` (A), `services/overview-api/**` (P), or `services/route-api/**` (P). All findings below were verified live against the unmodified `@winterwise/contracts`, `@winterwise/core`, `@winterwise/overview-api`, `@winterwise/route-api`, `@winterwise/tracker-api`, and `@winterwise/tracker-tick` engines deployed via a scratch preview (`https://winterwise-app.vercel.app`) backed by a local PC server.

**Zero secrets included.** Never commit `GOOGLE_ROUTES_API_KEY`, `.env`, or local state files.

## Backend items for P (`services/overview-api`, `services/route-api`, integrator)

1. **Open-Meteo Air Quality (`pm2_5`) in `services/overview-api/src/weather.ts`:**
   - Currently `pm25` is always `null`, so live weather returns `quality: "partial"`.
   - Fetch `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=<lat>&longitude=<lon>&current=pm2_5` in parallel with the forecast call. When both `visibilityMetres` and `pm25` are present, set `quality: "full"`.
   - Support optional `?lat=&lon=` query parameters on `GET /v1/overview` so users can switch cities dynamically.

2. **Google Places (New) + Routes v2 (`TRANSIT` + `computeAlternativeRoutes`) + quota-safe fallback:**
   - `places.googleapis.com/v1/places:autocomplete` + place details for live origin/destination coordinates (cache responses in memory 15 min to protect quota; return Photon OSM / Open-Meteo Geocoding fallback when key is missing or fails).
   - `routes.googleapis.com/directions/v2:computeRoutes` with `computeAlternativeRoutes: true` across `TRANSIT`, `DRIVE` (`TRAFFIC_AWARE_OPTIMAL` `OPTIMISTIC`/`PESSIMISTIC`), `TWO_WHEELER`, and `WALK`. Strictly ephemeral in memory only per spec §11.5 (never persisted to DynamoDB, disk, or logs).
   - **Quota protection (`HTTP 429 RESOURCE_EXHAUSTED`):** Free/unbilled Google Cloud projects cap `ComputeRoutesRequestsPerDay` at **100/day**. Cache route responses in memory (10 min), detect `429`, and fall back to OSRM road routing + nearby OSM bus stop / metro station corridor estimates (labelled as estimates, never fake route numbers).
   - **Walk cap:** Omit `walk` options when `distanceKm > 4` (prevents suggesting 19–20 km walks).

3. **Sample/demo bootstrap helper (optional, dev-only):**
   - Creating a sample Bengaluru trip with `expectedReturnMs`, `terraceId`, `headingDeg`, `lengthMeters`, a sample `Terrace` (with `parapet` + `tank` `TerraceBox` obstacles using `xMin`/`yMin`/`zMin`/`xMax`/`yMax`/`zMax`), and 3 notices (`critical`, `high`, `normal`) makes first-run testing immediate across all five modules.

4. **Already integrated on `dev-z` (ready for `main`):**
   - `packages/core/src/sim/**`, `fixtures/transit/**`, `services/tracker/**`, `services/tracker-api/**`, `services/tracker-tick/**`, `services/tracker-sweep/**` — including `REQ-3-to-Z` (`DEVICE#deviceId/TRACKSTATE`), Lambda factories, ephemeral Google Routes v2 client, zero-dep AWS SDK structural adapters, and `services/tracker/template.yaml` (`AllowedOrigin`, `ALARM_TOPIC_ARN`).

## Frontend items for A (`apps/web`)

1. **Bright, readable layout & tab clarity:**
   - Replace bare minimal `base.css` with clean light-mode card layout (cool alabaster background, white cards, crisp typography, clear action hero at the top of **Overview**).
   - Keep **Weather & PM2.5 + 24 h solar DNI chart**, **Leave By**, **Priority Notices**, and **Route Map** all visible above the fold / without deep scrolling.

2. **Notices sorted by importance on Overview:**
   - Sort `critical → high → normal → low`, then `receivedAtMs` descending (note: `Announcement` uses `receivedAtMs`, not `updatedAtMs`).

3. **Auto-recovery on `401` + stale Service Worker protection:**
   - Clear the invalid session and re-bootstrap `POST /v1/device` once on `401` (instead of polling `GET /v1/overview` every 15 s forever).
   - Serve `sw.js` with `Cache-Control: no-cache` and ensure version bumps cleanly replace cached shells.

4. **Trips & Routes UX + `LegDefSchema` validation safety:**
   - Add debounced place autocomplete (**min 3 chars, 500 ms debounce**, client-side cache) that auto-captures `fromCoord`/`toCoord`, `fromPlaceId`/`toPlaceId`, `headingDeg`, and `lengthMeters`.
   - Clamp strings before calling `POST /v1/trips`: `label <= 120`, `fromStopId`/`toStopId <= 64`, `fromPlaceId`/`toPlaceId <= 128` (long Google Place names otherwise trigger HTTP `400`).
   - Depend route-preview `useEffect` only on a primitive `routeLegsKey` string (not array/object refs) to avoid burning API quota on every keystroke/render.
   - Add a **Compare Routes** panel showing Transit + Car + Two-Wheeler + Walk (`<= 4 km` only) with one-click load into the trip builder.

5. **FogBudget, SunSide, DhoopShift, Fog Mode & Replay exact contract fixes:**
   - **FogBudget:** Render the 3-target confidence ladder from `ComputePlanResponse.leaveBy` (`'0.5'`, `'0.8'`, `'0.95'`) — there is no `.candidates` field. Show `w`, `wQuality`, `outcome`, `label`, and direct save/manual departure buttons.
   - **SunSide:** Auto-compute `headingDeg` and `lengthMeters` from leg coordinates (default corridor when no trip exists), provide Winter warmth / Summer shade toggle, render Left vs Right seat diagram, AND render an **all-day hourly breakdown (07:00–17:00)** so it is never blank near sunset or when overcast.
   - **DhoopShift:** `exposureMicroHours` takes `(prefix, g0, t0Ms, t1Ms)` and `isPointSunlit` takes tuple `[x, y, z]` (not `{ x, y, z }`). Render a 2D terrace sunlight heatmap with `WALL` obstacle tiles and drying-window inputs (`Clothes out` / `Clothes in`).
   - **Fog Mode:** Use exact `FogModeStatusResponse` fields (`active`, `state`, `band`, `pRounded5`, `bandOnly`, `sourceLabel`, `dataAgeMin`) — there is no `.snapshot` field. Send `ReportLegDelayRequestSchema` body (`{ clientMutationId, baseRev, eventTimeMs, reportedLateMin }`).
   - **Replay Mode:** Add a plain-English explainer plus interactive controls using `evaluateStatusRule` (`stationaryBeyondDwellMin`; outputs `{ rule, status, action, alert }`) and `journeyOnTime(state, 1000)` (requires `progress`; outputs `{ p, lowerBound, band }`).
