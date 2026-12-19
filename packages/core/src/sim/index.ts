import type {
  CandidateResult,
  JourneyOnTimeResult,
  JourneyState,
  PlanInput,
  PlanResult,
  WeatherFactorResult,
} from '@winterwise/contracts';

// Cycle 0 deterministic stubs (owner: Z). Replace bodies, never signatures.

export function evaluateCandidates(input: PlanInput): CandidateResult[] {
  const cutoffMs = input.targetMs - Math.round(input.campusBufferMin * 60_000);
  if (cutoffMs <= input.nowMs) return [];
  const trials = input.trials ?? 5000;
  const departureMs = Math.max(input.nowMs + 60_000, cutoffMs - 35 * 60_000);
  const hits = Math.round(trials * 0.95);
  return [
    {
      departureMs,
      H: hits,
      U: 0,
      N: trials,
      L: hits / trials,
      B: hits / trials,
    },
  ];
}

export function decide(results: CandidateResult[], input: PlanInput, p: 0.5 | 0.8 | 0.95): PlanResult {
  const cutoffMs = input.targetMs - Math.round(input.campusBufferMin * 60_000);
  const windowStart = Math.max(input.nowMs + 60_000, cutoffMs - 120 * 60_000);
  if (cutoffMs <= input.nowMs) {
    return {
      outcome: 'EMPTY_WINDOW',
      threshold: p,
      leaveBy: { '0.5': null, '0.8': null, '0.95': null },
      candidates: [],
      windowMs: [cutoffMs, cutoffMs],
      label: 'stub: deadline has passed',
    };
  }
  const latestFor = (thr: number): number | null => {
    const passing = results.filter((c) => c.L >= thr).map((c) => c.departureMs);
    return passing.length ? Math.max(...passing) : null;
  };
  const leaveBy = {
    '0.5': latestFor(0.5),
    '0.8': latestFor(0.8),
    '0.95': latestFor(0.95),
  };
  const chosen = leaveBy[String(p) as '0.5' | '0.8' | '0.95'];
  return {
    outcome: chosen !== null ? 'OK' : results.length === 0 ? 'NO_SERVICE' : 'TARGET_UNMET',
    threshold: p,
    chosenDepartureMs: chosen ?? undefined,
    leaveBy,
    candidates: results,
    windowMs: [windowStart, cutoffMs],
    label: 'stub: deterministic fixture output',
  };
}

export function journeyOnTime(_state: JourneyState, _trials = 2000): JourneyOnTimeResult {
  return {
    p: 0.85,
    lowerBound: 0.85,
  };
}

export function weatherFactor(visibilityMetres: number | null, pm25: number | null): WeatherFactorResult {
  const hasVis = visibilityMetres !== null;
  const hasPm = pm25 !== null;
  if (!hasVis && !hasPm) return { w: 0, quality: 'none' };
  let fVis = 0;
  if (hasVis) {
    const km = visibilityMetres / 1000;
    if (km < 0.2) fVis = 0.4;
    else if (km < 0.5) fVis = 0.3;
    else if (km < 1) fVis = 0.2;
    else if (km < 2) fVis = 0.12;
    else if (km < 5) fVis = 0.05;
  }
  let fPm = 0;
  if (hasPm) {
    if (pm25 > 250) fPm = 0.1;
    else if (pm25 > 120) fPm = 0.06;
    else if (pm25 > 60) fPm = 0.03;
  }
  return {
    w: Math.min(0.5, fVis + fPm),
    quality: hasVis && hasPm ? 'full' : 'partial',
  };
}

