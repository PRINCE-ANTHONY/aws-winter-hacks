import type { Freshness, ObservationSource } from '@winterwise/contracts';
import { liveEtaBusTriangle, type Triangle } from './distributions';
import { DEFAULT_T2_LOST_MIN } from './status';

export const MU0_BY_SOURCE: Readonly<Record<'official_live' | 'app_live' | 'manual', number>> = {
  official_live: 2,
  app_live: 4,
  manual: 5,
};

export interface DelayParamsInput {
  readonly source: ObservationSource;
  readonly ageMin: number;
  readonly statusRule: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
  readonly t2LostMin?: number;
}

export interface DelayParamsResult {
  readonly mu: number;
  readonly isLost: boolean;
}

/**
 * Spec 8.2 shared delay model parameters for an observed rail vehicle:
 *   mu = min(25, mu0(source) + 0.5 * g + bump)
 *   bump = +2 when rule 5 or 6 applies
 *   isLost when g >= T2
 */
export function computeDelayParams(input: DelayParamsInput): DelayParamsResult {
  const g = Math.max(0, input.ageMin);
  const t2 = input.t2LostMin ?? DEFAULT_T2_LOST_MIN;
  const mu0 =
    input.source === 'official_live'
      ? MU0_BY_SOURCE.official_live
      : input.source === 'manual'
        ? MU0_BY_SOURCE.manual
        : MU0_BY_SOURCE.app_live;
  const bump = input.statusRule === 5 || input.statusRule === 6 ? 2 : 0;
  const mu = Math.min(25, mu0 + 0.5 * g + bump);
  return { mu, isLost: g >= t2 };
}

export interface SampleRailDelayInput {
  readonly source: ObservationSource;
  readonly reportedLateMin: number;
  readonly stationaryBeyondDwellMin: number;
  readonly ageMin: number;
  readonly statusRule: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
  readonly uExp: number;
  readonly priorDrawMin: number;
  readonly t2LostMin?: number;
}

/**
 * Spec 8.2 rail delay draw with observation:
 * - delayHat = reportedLateMin (>= 0) + stationaryBeyondDwellMin (counted ONCE)
 * - fresh or stale (g < T2): d = delayHat + Exponential(mean mu)
 * - lost (g >= T2): d = max(delayHat, priorDraw)
 */
export function sampleRailDelayMin(input: SampleRailDelayInput): number {
  if (!Number.isFinite(input.uExp) || input.uExp <= 0 || input.uExp >= 1) {
    throw new RangeError(`uExp must be strictly in (0, 1), got ${input.uExp}`);
  }
  const delayHat = Math.max(0, input.reportedLateMin) + Math.max(0, input.stationaryBeyondDwellMin);
  const { mu, isLost } = computeDelayParams({
    source: input.source,
    ageMin: input.ageMin,
    statusRule: input.statusRule,
    t2LostMin: input.t2LostMin,
  });

  if (isLost) {
    return Math.max(delayHat, input.priorDrawMin);
  }
  const expDraw = -mu * Math.log(1 - input.uExp);
  return delayHat + expDraw;
}

/**
 * Spec 8.2 bus observation ETA triangle:
 *   base = (0.9 E, E, E + max(5, 0.4 E))
 *   for manual or stale/lost data, the high end grows by 0.5 * g minutes.
 * NOT scaled by (1 + w).
 */
export function observedBusEtaTriangle(
  etaMin: number,
  source: ObservationSource,
  freshness: Freshness,
  ageMin: number,
): Triangle {
  const base = liveEtaBusTriangle(etaMin);
  const grow = source === 'manual' || freshness === 'stale' || freshness === 'lost';
  if (!grow) return base;
  const g = Math.max(0, ageMin);
  return {
    low: base.low,
    mode: base.mode,
    high: base.high + 0.5 * g,
  };
}
