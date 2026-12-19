# status
cycle: 16
sha: cd44e63
done:
  - Fixed P's REQ-3-to-Z.md (`c280ab2`): moved TRACKSTATE partition key from TRIP#deviceId#tripId to DEVICE#deviceId in services/tracker-api/src/handlers.ts (spec v3.7 §6.2)
  - stopRunCore deletes DEVICE#deviceId/TRACKSTATE only when tripId and generation match; eraseDevice defensively clears lingering DEVICE#deviceId/TRACKSTATE; eraseTrip no longer scans tripPk for TRACKSTATE
  - Added services/tracker-api/src/handler.ts (`cd44e63`): HTTP API v2 + strict CORS + OPTIONS preflight + pure internal IAM dispatch adapter (rejecting mixed HTTP+internal payloads)
  - Synced origin/backup cleanly through stable-c16 (`d296977`, including P's `273e892` unblock from Issue #1)
tests_added:
  - services/tracker-api/tests/tracker-api.test.ts (DEVICE#deviceId/TRACKSTATE & one-tracked-trip-per-device assertions)
  - services/tracker-api/tests/handler.test.ts (HTTP v2 CORS/OPTIONS, internal dispatch, mixed HTTP+internal rejection)
requests: []
resolved:
  - docs/outbox/Z/REQ-1-to-P.md (via docs/outbox/P/REPLY-1-to-Z.md, CONTRACT_VERSION 1.1.0)
  - docs/outbox/Z/REQ-2-to-P.md (via docs/outbox/P/REPLY-2-to-Z.md, stable-c6)
  - docs/outbox/P/REQ-3-to-Z.md (via docs/outbox/Z/REPLY-3-to-P.md, c280ab2, unblocked in stable-c16)
blocked_on: [none]
status: READY
