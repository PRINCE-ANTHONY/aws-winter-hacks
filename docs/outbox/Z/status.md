# status
cycle: 1
sha: 85192c1
done:
  - Counter-based RNG (Philox4x32-10 with published Random123 zero and pi KAT vectors), pure-TS SHA-256 length-prefixed stream key derivation, pinned normalCdf and invNormal (Acklam + Halley refinement)
  - Triangular distributions (constant leg guard when high===low, validation 0 <= low <= mode <= high), Gaussian copula (rho=0.6), shared fog factor G (E[G]≈1.00125), weatherFactor (visibility m->km once, PM2.5 bands, partial/none quality)
  - FogBudget candidate scan ([max(now+1min, cutoff-2h), cutoff] widening in 60-min steps up to 6h, exact boarding boundaries, now-candidate rule), shared boardTimetable (R5-7 LATE vs UNKNOWN rules), all 8 outcomes, margin rule, UNKNOWN band/note formatting
  - Synthetic overtaking-express fixture under fixtures/transit/overtaking-express.ts
  - Filed docs/outbox/Z/REQ-1-to-P.md for optional DatedDepartures.arrivalsMs and LiveTrackMap C2 fields (item 3 item-writer already landed in stable-c2)
  - Synced origin/backup (stable-c2) cleanly with zero conflicts and zero redo tickets
tests_added:
  - packages/core/tests/sim/rng.test.ts
  - packages/core/tests/sim/distributions.test.ts
  - packages/core/tests/sim/planner.test.ts
requests:
  - docs/outbox/Z/REQ-1-to-P.md
blocked_on: [none]
status: READY
