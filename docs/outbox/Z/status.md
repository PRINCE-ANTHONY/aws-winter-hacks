# status
cycle: 5
sha: 62f7706
done:
  - Removed temporary contract shims in packages/core/src/sim/planner.ts and journey.ts to use typed CONTRACT_VERSION 1.1.0 fields directly (DatedDepartures.arrivalsMs, LiveTrackMap dated-vehicle fields)
  - Verified official shared overtakingExpress fixture directly in packages/core/tests/sim/planner.test.ts
  - Hardened tracker-api eraseDevice to defensively free orphaned SLOT#1..5 rows owned by the device even if trip pointer was already deleted
  - Added C4-C5 race & hardening tests in services/tracker-api/tests/races.test.ts (start vs stop race, start vs delete race, eraseDevice orphan slot sweep, switch/undo epoch isolation + band-only display on stale/lost)
  - Added C4-C5 delivery edge & exact 19-item worst-case commit tests in services/tracker-tick/tests/delivery-edges.test.ts (12 changed legs -> 19 items, alertId determinism, >10 min expiry, run-stopped cancellation, 404 sub removal with independent SNS delivery, expired SENDING reclaim, FAILED x3 backoff, zero fetches on maintenance)
  - Synced origin/backup (stable-c5) cleanly with zero conflicts and zero redo tickets
tests_added:
  - services/tracker-api/tests/races.test.ts
  - services/tracker-tick/tests/delivery-edges.test.ts
requests:
  - docs/outbox/Z/REQ-2-to-P.md
resolved:
  - docs/outbox/Z/REQ-1-to-P.md
blocked_on: [none]
status: READY
