# status
cycle: 2
sha: 889a457
done:
  - Implemented DhoopShift engine in packages/core/src/sun/dhoopshift.ts: zoned local midnight bounds (rejecting offset transitions and cross-midnight windows), 10-minute grid, usable-cell generation bounded to 400 sorted by cellId, piecewise-linear prefix-sum exposure with integer micro-hours, move time dist/0.8 + 180s rounded up to the grid, helper-slot and finish < end checks
  - Implemented one-step shortcut when outer bounding diagonal of usable cells <= 336 m and exact exhaustive fallback with identical tie-breaks (earlier m, lower fromCellId, lower toCellId)
  - Implemented rain override (>= 40% rain_warn, >= 60% rain_avoid suppressing move), states unavailable / unknown / zero / no_useful_sun (< 0.5 eff sun h) / ok, and cloud fallback label propagation ("fog not captured")
  - Added browser web worker entry in packages/core/src/sun/dhoopshift.worker.ts
  - Added 15 unit + property tests in packages/core/tests/sun/dhoopshift.test.ts including 300 generated terraces proving shortcut === exhaustive (with tie-breaks), multi-step exhaustive move test (400 m -> 2 steps), and worker handler parity test
tests_added:
  - packages/core/tests/sun/sun.test.ts
  - packages/core/tests/sun/dhoopshift.test.ts
requests: []
blocked_on: [none]
status: READY
