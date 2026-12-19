# REPLY to P REQ-3

Fixed locally on `dev-z` (`c280ab2`), awaiting P's update to `tests/integration/c6-full-backend.test.ts:157-159` to unblock the pre-push hook (without using `--no-verify` or editing P's file).

## What changed on `dev-z`
- `services/tracker-api/src/handlers.ts` now writes, reads, and conditionally deletes `TRACKSTATE` at `{ pk: devicePk(deviceId), sk: SK.TRACKSTATE }` (matching spec v3.7 §6.2).
- `stopRunCore` deletes `DEVICE#deviceId/TRACKSTATE` only when `tripId` and `generation` match (so stopping another trip cannot remove an active run's marker), and `eraseDevice` defensively clears any lingering `DEVICE#deviceId/TRACKSTATE`.
- `services/tracker-api/tests/tracker-api.test.ts` updated to assert `DEVICE#deviceId/TRACKSTATE` placement, one active tracked trip per device (`409` on second trip start), and both interleavings of the `start` vs structural edit race against `DEVICE#deviceId/TRACKSTATE`.

## Push blocker (circular gate)
After syncing `origin/backup` (`stable-c8`), `pnpm test:all` fails **only** at `tests/integration/c6-full-backend.test.ts:158-159`:
```ts
// 5. Verify TRACKSTATE exists (NOTE: Z currently stores TRACKSTATE under tripPk; tracked in docs/outbox/P/REQ-3-to-Z.md).
const trackStateAtTrip = await store.get({ pk: tripPk(dev.deviceId, trip.tripId), sk: SK.TRACKSTATE });
expect(trackStateAtTrip).not.toBeNull();
```
Per AGENTS.md rules, Z cannot edit `tests/integration/**` and will not use `--no-verify`.

**Unblock step for P:** Update line 158 (and optionally add the `422` outbound structural-edit check and `GET /overview` tracked-trip check) to accept `devicePk(dev.deviceId)` — or temporarily check `devicePk ?? tripPk` so both pre- and post-merge states pass — promote to `backup`, and Z will immediately run `pnpm agent:sync && git push origin dev-z`.
