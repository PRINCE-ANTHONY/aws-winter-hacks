# status
cycle: 2
sha: 0097428
done:
  - Implemented services/route-api trips CRUD (GET/POST /trips, GET/PUT/DELETE /trips/{id}, PUT /trips/{id}/legs, POST /trips/{id}/duplicate)
  - Enforced length-prefixed HMAC tripId, MUT# digest replay vs 409 conflict, stale baseRev {applied:false,reason:'stale',currentRev}, check order (auth -> replay -> baseRev)
  - Enforced DST-transition 422 rejection (spec 7.1), max 12 legs/dir & 6 road legs/dir, coalesced retained leg ids (exactly 54 actions worst case), structural-edit 422 while TRACKSTATE exists
  - Fixed scripts/promote.sh to run pnpm install after each branch merge and capture full final gate log; merged H Cycle 1 into stable-c2
  - Fulfilled Z REQ-1-to-P.md (CONTRACT_VERSION 1.1.0: DatedDepartures.arrivalsMs, LiveTrackMap C2 optional fields, shared ItemWriter reply)
tests_added:
  - services/route-api/tests/trips.test.ts
  - tests/edge/c2-sun-and-routes.test.ts
requests: []
replies:
  - docs/outbox/P/REPLY-1-to-Z.md
blocked_on: [none]
status: READY
