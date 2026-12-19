import type {
  DhoopInput,
  DhoopResult,
  HourlyWeather,
  SunFactorSeries,
  SunSideInput,
  SunSideResult,
} from '@winterwise/contracts';

// Cycle 0 deterministic stubs (owner: H). Replace bodies, never signatures.

export function sunFactorSeries(hourly: HourlyWeather[], _lat: number, _lon: number): SunFactorSeries {
  if (hourly.length === 0) {
    return { points: [], source: 'unknown', label: 'stub: conditions unknown' };
  }
  return {
    points: hourly.map((h) => ({
      timeMs: h.timeMs,
      sunFactor: h.dniWm2 !== null ? Math.min(1, h.dniWm2 / 800) : 0.5,
      dniClearMeanWm2: 800,
      zeroWeight: false,
      source: h.dniWm2 !== null ? 'beam_ratio' : 'cloud_fallback',
    })),
    source: hourly.every((h) => h.dniWm2 !== null) ? 'beam_ratio' : 'cloud_fallback',
    label: 'stub: deterministic sun factor',
  };
}

export function sunSideRecommend(input: SunSideInput): SunSideResult {
  if (input.segments.length === 0 || input.hourly.length === 0) {
    return {
      side: 'none',
      reason: 'unknown',
      score: null,
      rightExposure: 0,
      leftExposure: 0,
      avgSunFactor: null,
      label: 'stub: unknown geometry or weather',
    };
  }
  return {
    side: input.preference === 'winter_warmth' ? 'right' : 'left',
    reason: 'ok',
    score: 0.75,
    rightExposure: 0.75,
    leftExposure: 0.25,
    avgSunFactor: 0.8,
    label: 'stub: deterministic seat recommendation',
  };
}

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

