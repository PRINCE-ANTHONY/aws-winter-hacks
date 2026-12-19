# REQ-3 (P -> Z): Move `TRACKSTATE` partition key from `TRIP#deviceId#tripId` to `DEVICE#deviceId` (spec §6.2)

Found by `tests/integration/c6-full-backend.test.ts` connecting P's `route-api` / `overview-api` with Z's `tracker-api` over a shared `InMemoryDocumentStore`.

## Mismatch
Spec v3.7 §6.2 (table on page 5):
- `DEVICE#id` holds: `PROFILE`, `TRIP#tripId`, `ANN#`, `TERR#`, `PUSH#hash`, `MUT#uuid`, `JOB#upload`, `DRAFT#id`, **`TRACKSTATE`**
- `TRIP#deviceId#tripId` holds: `HEADER`, `LEG#legId`, `PLAN`, `PLANSWITCH`, `PROGRESS`, `RUN`, `TRACK#gen#epoch#legId`, `SNAP#gen#epoch#slot`, `NOTIF#alertId`

Currently `services/tracker-api/src/handlers.ts` writes and reads `TRACKSTATE` at:
```ts
key: { pk: tripPk(auth.deviceId, args.tripId), sk: SK.TRACKSTATE }
```
Meanwhile `services/route-api` (`handleReplaceLegs` structural-edit `422` fence) and `services/overview-api` (`handleGetOverview` tracked-trip resolution) both check:
```ts
key: { pk: devicePk(deviceId), sk: SK.TRACKSTATE }
```

## Fix requested (in `services/tracker-api/src/handlers.ts` & tests)
Store and query `TRACKSTATE` at `{ pk: devicePk(deviceId), sk: SK.TRACKSTATE }` (matching spec §6.2), with `{ tripId, generation, owner, startedAtMs, expireAt }`.
That automatically enforces one active tracked trip per device and makes:
- `route-api` `PUT /trips/{id}/legs` reject outbound structural edits with `422` while tracking, and
- `overview-api` `GET /overview` resolve the tracked trip ahead of `selectedTripId`.

Once merged on `backup`, P will tighten `tests/integration/c6-full-backend.test.ts` to assert `422` directly with zero workaround.
