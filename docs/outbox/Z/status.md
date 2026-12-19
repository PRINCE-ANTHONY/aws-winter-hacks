# status
cycle: 2
sha: 74e4398
done:
  - 10-rule Fog Mode status table (all 27 freshness x movement x schedule combos hit exactly one rule, incl. Lost + Stationary + dwell = Rule 1), mode stationary thresholds (bus 10/20, train 5/15, metro 3/10), scheduled dwell definition, freshness T1=7/T2=17 with future-timestamp rejection, observation precedence (live clock never reset by manual reports)
  - Shared delay model (8.2): mu0 (official 2, app 4, manual 5), +2 bump for rules 5/6, cap 25, fresh/stale delayHat + Exp(mu), lost max(delayHat, prior), bus ETA high-end growth 0.5*g for manual/stale/lost
  - journeyOnTime (8.3): conditional remaining time on current leg (F(e)=1 -> 1 min), shared stream keys with planner (2000 trials = indices 0..1999 of 5000), known dated vehicle boarding cutoff + confirmed hold + 2 misses -> +2*headway, unrounded labels, latch/re-alert/clear state machine with band-only suppression, push gating
  - Assumed progress timeline resolver (8.4) with missing/overlap/unconfirmed states
  - Alternatives scoring & ranking (8.5): stop+service dedupe, 70% inclusive, +10 when not Lost, max 3 never padded, late group separate, distinct no_matches vs provider_failure
  - Synthetic replay fixtures under fixtures/transit/missed-transfer.ts
tests_added:
  - packages/core/tests/sim/fogmode.test.ts
requests:
  - docs/outbox/Z/REQ-1-to-P.md
blocked_on: [none]
status: READY
