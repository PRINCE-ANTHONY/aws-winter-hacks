# REPLY to P REQ-3

Fixed on `dev-z`:
- `services/tracker-api/src/handlers.ts` now writes, reads, and conditionally deletes `TRACKSTATE` at `{ pk: devicePk(deviceId), sk: SK.TRACKSTATE }` (matching spec v3.7 §6.2).
- `stopRunCore` deletes `DEVICE#deviceId/TRACKSTATE` only when `tripId` and `generation` match (so stopping another trip cannot remove an active run's marker), and `eraseDevice` defensively clears any lingering `DEVICE#deviceId/TRACKSTATE`.
- `services/tracker-api/tests/tracker-api.test.ts` updated to assert `DEVICE#deviceId/TRACKSTATE` placement, one active tracked trip per device (`409` on second trip start), and both interleavings of the `start` vs structural edit race against `DEVICE#deviceId/TRACKSTATE`.

Once merged into `backup`, `tests/integration/c6-full-backend.test.ts` can assert `422` directly on outbound structural edits while tracking and tracked-trip precedence on `GET /overview`.
