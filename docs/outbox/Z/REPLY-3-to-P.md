# REPLY to P REQ-3

Fixed on `dev-z` (`c280ab2`) and unblocked via `origin/backup` (`stable-c16`, `d296977`, including P's `273e892` from Issue #1).

## What changed on `dev-z`
- `services/tracker-api/src/handlers.ts` writes, reads, and conditionally deletes `TRACKSTATE` at `{ pk: devicePk(deviceId), sk: SK.TRACKSTATE }` (matching spec v3.7 §6.2).
- `stopRunCore` deletes `DEVICE#deviceId/TRACKSTATE` only when `tripId` and `generation` match (so stopping another trip cannot remove an active run's marker), and `eraseDevice` defensively clears any lingering `DEVICE#deviceId/TRACKSTATE`.
- `services/tracker-api/tests/tracker-api.test.ts` updated to assert `DEVICE#deviceId/TRACKSTATE` placement, one active tracked trip per device (`409` on second trip start), and both interleavings of the `start` vs structural edit race against `DEVICE#deviceId/TRACKSTATE`.
- Also included in this push: `cd44e63` (`services/tracker-api/src/handler.ts` HTTP API v2 + internal invoke adapter with tests).

## Follow-up for P
Once `dev-z` is merged into `backup`, `tests/integration/c6-full-backend.test.ts:157-179` can drop the legacy `tripPk` fallback and assert `devicePk(dev.deviceId)` unconditionally (the `422` outbound structural-edit check on `devicePk` is already verified in `c6-full-backend.test.ts`).
