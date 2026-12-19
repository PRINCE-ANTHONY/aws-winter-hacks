# status
cycle: 7
sha: c280ab2
done:
  - Fixed P's REQ-3-to-Z.md locally: moved TRACKSTATE partition key from TRIP#deviceId#tripId to DEVICE#deviceId in services/tracker-api/src/handlers.ts (spec v3.7 §6.2)
  - stopRunCore deletes DEVICE#deviceId/TRACKSTATE only when tripId and generation match; eraseDevice defensively clears lingering DEVICE#deviceId/TRACKSTATE; eraseTrip no longer scans tripPk for TRACKSTATE
  - Updated services/tracker-api/tests/tracker-api.test.ts (DEVICE#deviceId/TRACKSTATE, 409 on second tracked trip per device, both race interleavings)
  - Synced origin/backup (stable-c8) cleanly with zero conflicts
tests_added:
  - services/tracker-api/tests/tracker-api.test.ts (DEVICE#deviceId/TRACKSTATE & one-tracked-trip-per-device assertions)
requests: []
resolved:
  - docs/outbox/Z/REQ-1-to-P.md (via docs/outbox/P/REPLY-1-to-Z.md, CONTRACT_VERSION 1.1.0)
  - docs/outbox/Z/REQ-2-to-P.md (via docs/outbox/P/REPLY-2-to-Z.md, stable-c6)
blocked_on:
  - tests/integration/c6-full-backend.test.ts:158 (P's test still asserts old tripPk TRACKSTATE key; blocks pre-push hook until updated on origin/backup)
status: BLOCKED_ON_P_TEST_UPDATE
