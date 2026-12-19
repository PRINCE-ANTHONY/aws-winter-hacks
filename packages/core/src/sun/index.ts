import type { DhoopInput, DhoopResult } from '@winterwise/contracts';

export * from './geometry';
export * from './beam';
export * from './sunside';

// Cycle 2 target: DhoopShift engine (owner: H). Deterministic stub preserved until C2.
export function dhoopShiftPlan(input: DhoopInput): DhoopResult {
  if (!input.terrace || input.startMs === null || input.endMs === null) {
    return {
      state: 'unavailable',
      bestSingleMicroHours: 0,
      usedShortcut: false,
      label: 'stub: terrace or departure window unavailable',
    };
  }
  const dx = input.terrace.widthMeters;
  const dy = input.terrace.depthMeters;
  const usedShortcut = Math.hypot(dx, dy) <= 336;
  return {
    state: 'ok',
    bestSingleCellId: 'cell-0-0',
    bestSingleMicroHours: 1_500_000,
    usedShortcut,
    maxRainProbPct: 0,
    label: 'stub: deterministic drying plan',
  };
}
