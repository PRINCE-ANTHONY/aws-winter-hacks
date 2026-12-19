# status
cycle: 6
sha: 01fd6bb
done:
  - Added C6 edge-catalog #13/#14 boundary test suite in packages/core/tests/sun/edge-boundaries.test.ts: overcast gate strictly at avgSunFactor <= 0.30, |R - L| = 0.10 * (R + L) exact boundary, rain override precedence over zero and no_useful_sun, DST offset-transition rejection (America/New_York 2026-03-08), non-merging adjacent helper slots, finish < endMs gate, exact 336 m shortcut switch, and worst-case full-day 143-start x 400-cell (~22.8M pairs) benchmark (118.1 ms host elapsed)
  - Fixed IEEE-754 rounding slip at exact |R - L| = 0.10 * (R + L) in packages/core/src/sun/sunside.ts (PREFERENCE_MARGIN - 1e-12 guard)
tests_added:
  - packages/core/tests/sun/sun.test.ts
  - packages/core/tests/sun/dhoopshift.test.ts
  - packages/core/tests/sun/edge-boundaries.test.ts
  - packages/modules/tests/modules.test.ts
  - packages/modules/tests/hardening.test.ts
requests: []
blocked_on: [none]
status: READY
