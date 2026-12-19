# status
cycle: 7
sha: c280ab2
done:
  - Fixed P's REQ-3-to-Z.md: moved TRACKSTATE partition key from TRIP#deviceId#tripId to DEVICE#deviceId in services/tracker-api/src/handlers.ts (spec v3.7 §6.2)
  - stopRunCore deletes DEVICE#deviceId/TRACKSTATE only when tripId and generation match; eraseDevice defensively clears lingering DEVICE#deviceId/TRACKSTATE; eraseTrip no longer scans tripPk for TRACKSTATE
  - Updated services/tracker-api/tests/tracker-api.test.ts to assert DEVICE#deviceId/TRACKSTATE placement, 409 on starting a second tracked trip on the same device, and both interleavings of start vs structural edit race
  - Added docs/outbox/Z/REPLY-3-to-P.md
tests_added:
  - services/tracker-api/tests/tracker-api.test.ts (DEVICE#deviceId/TRACKSTATE & one-tracked-trip-per-device assertions)
requests: []
resolved:
  - docs/outbox/Z/REQ-1-to-P.md (via docs/outbox/P/REPLY-1-to-Z.md, CONTRACT_VERSION 1.1.0)
  - docs/outbox/Z/REQ-2-to-P.md (via docs/outbox/P/REPLY-2-to-Z.md, stable-c6)
  - docs/outbox/P/REQ-3-to-Z.md (via docs/outbox/Z/REPLY-3-to-P.md)
blocked_on: [none]
status: READY
