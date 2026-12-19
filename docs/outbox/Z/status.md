# status
cycle: 3
sha: aa5f39b
done:
  - Exported Fog Mode core helpers from packages/core/src/sim/index.ts (no barrel collision with H's sun exports)
  - Updated services/tracker-api/src/allowlist.ts (RUN lifecycle attributes + delete-only cleanup targets; tick-only attrs & TRACK#.live blocked)
  - Expanded nested SAM template services/tracker/template.yaml (TrackerApiFunction, TrackerTickFunction, TrackerSweepFunction, winterwise-maint 1-min + daily schedules, PassRole scoped strictly to tracker-api, no scheduler perms on tick, read-only sweep, CloudWatch alarms)
  - Implemented services/tracker-api (7-item start txn, 5-slot cap, <=46-char schedule name with full deviceId in input, 300 KB cap, forbidden Google-field stripping, stop/switch/undo epochs, status, progress & manual report bumping manualRev with MUT# replay/stale, push CRUD, internal stop/endTrip/recreate/reconcile/eraseTrip/eraseDevice)
  - Implemented services/tracker-tick (maintenance drain vs trip tick, >120s drop, recover first, conditional lease, cold-container Routes fetch + 5-min in-memory cache, 2000-trial sim, 19-item commit, manualRev/epoch recompute once, failStreak>=2 visible stop, atomic deliveryRev per-destination leases, 404/410 push removal, WORK#SEND cleanup, horizon endTrip)
  - Implemented services/tracker-sweep (zero write rights, lists winterwise-trips w-* only, invokes reconcile for orphan/missing schedule/stuck run/leaked slot)
  - Synced origin/backup (stable-c4, CONTRACT_VERSION 1.1.0; P resolved all items of REQ-1-to-P.md) cleanly with zero conflicts and zero redo tickets
tests_added:
  - services/tracker/tests/template.test.ts
  - services/tracker-api/tests/tracker-api.test.ts
  - services/tracker-tick/tests/tracker-tick.test.ts
  - services/tracker-sweep/tests/tracker-sweep.test.ts
requests:
  - docs/outbox/Z/REQ-2-to-P.md
resolved:
  - docs/outbox/Z/REQ-1-to-P.md (via docs/outbox/P/REPLY-1-to-Z.md, CONTRACT_VERSION 1.1.0)
blocked_on: [none]
status: READY
