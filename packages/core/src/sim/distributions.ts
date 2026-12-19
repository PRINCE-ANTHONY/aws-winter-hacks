// Triangular distributions, Gaussian copula (rho = 0.6), and shared fog factor G (spec 7.1 & 7.3).

export interface Triangle {
  readonly low: number;
  readonly mode: number;
  readonly high: number;
}

export const COPULA_RHO = 0.6;
const SQRT_RHO = Math.sqrt(COPULA_RHO);
const SQRT_ONE_MINUS_RHO = Math.sqrt(1 - COPULA_RHO);

/**
 * Spec 7.1: Durations in minutes convert once with round(minutes * 60,000).
 */
export function minutesToMs(minutes: number): number {
  if (!Number.isFinite(minutes)) {
    throw new RangeError(`minutes must be finite, got ${minutes}`);
  }
  return Math.round(minutes * 60_000);
}

export function assertValidTriangle(low: number, mode: number, high: number): void {
  if (!Number.isFinite(low) || !Number.isFinite(mode) || !Number.isFinite(high)) {
    throw new RangeError(`Triangle parameters must be finite: (${low}, ${mode}, ${high})`);
  }
  if (low < 0 || low > mode || mode > high) {
    throw new RangeError(`Triangle must satisfy 0 <= low <= mode <= high, got (${low}, ${mode}, ${high})`);
  }
}

export function triangularMean(tri: Triangle): number {
  assertValidTriangle(tri.low, tri.mode, tri.high);
  return (tri.low + tri.mode + tri.high) / 3;
}

/**
 * Spec 7.3: If high === low, duration is constant low and inverse is never evaluated.
 */
export function triangularInv(u: number, low: number, mode: number, high: number): number {
  assertValidTriangle(low, mode, high);
  if (high === low) return low;
  if (!Number.isFinite(u) || u < 0 || u > 1) {
    throw new RangeError(`triangularInv probability u must be in [0, 1], got ${u}`);
  }
  if (u === 0) return low;
  if (u === 1) return high;

  const span = high - low;
  const fc = (mode - low) / span;
  if (u <= fc) {
    return low + Math.sqrt(u * span * (mode - low));
  }
  return high - Math.sqrt((1 - u) * span * (high - mode));
}

export function triangularCdf(x: number, low: number, mode: number, high: number): number {
  assertValidTriangle(low, mode, high);
  if (!Number.isFinite(x)) {
    if (x === Number.POSITIVE_INFINITY) return 1;
    if (x === Number.NEGATIVE_INFINITY) return 0;
    throw new RangeError(`triangularCdf x must be finite or infinite, got ${x}`);
  }
  if (high === low) return x < low ? 0 : 1;
  if (x <= low) return 0;
  if (x >= high) return 1;

  const span = high - low;
  if (x <= mode) {
    return ((x - low) * (x - low)) / (span * (mode - low));
  }
  return 1 - ((high - x) * (high - x)) / (span * (high - mode));
}

/**
 * Spec 7.3: Road leg triangle from (m, M) with factor f (1 for car/auto/two_wheeler, 1.5 for raw DRIVE bus).
 * D = M - m; low = f*m, mode = f*(m + 0.4*D), high = f*(M + 0.5*D).
 */
export function roadLegTriangle(m: number, M: number, f = 1): Triangle {
  if (!Number.isFinite(m) || !Number.isFinite(M) || !Number.isFinite(f)) {
    throw new RangeError(`roadLegTriangle inputs must be finite: m=${m}, M=${M}, f=${f}`);
  }
  if (m < 0 || m > M || f <= 0) {
    throw new RangeError(`Invalid road leg bounds: require 0 <= m <= M and f > 0, got m=${m}, M=${M}, f=${f}`);
  }
  const D = M - m;
  return {
    low: f * m,
    mode: f * (m + 0.4 * D),
    high: f * (M + 0.5 * D),
  };
}

/**
 * Spec 7.3: GTFS scheduled bus running time S -> (0.95 S, S, 1.3 S). Scaled by (1 + w).
 */
export function gtfsBusTriangle(scheduledMin: number): Triangle {
  if (!Number.isFinite(scheduledMin) || scheduledMin < 0) {
    throw new RangeError(`Invalid GTFS bus duration S=${scheduledMin}`);
  }
  return {
    low: 0.95 * scheduledMin,
    mode: scheduledMin,
    high: 1.3 * scheduledMin,
  };
}

/**
 * Spec 7.3: Live-ETA bus remaining E -> (0.9 E, E, E + max(5, 0.4 E)). NOT scaled by (1 + w).
 */
export function liveEtaBusTriangle(etaMin: number): Triangle {
  if (!Number.isFinite(etaMin) || etaMin < 0) {
    throw new RangeError(`Invalid live ETA E=${etaMin}`);
  }
  return {
    low: 0.9 * etaMin,
    mode: etaMin,
    high: etaMin + Math.max(5, 0.4 * etaMin),
  };
}

/**
 * Spec 7.3: Rail delay triangle (0, typ, max). Defaults: metro (0, 1, 6), train (0, 5, 30).
 */
export function railDelayTriangle(source: 'metro' | 'train', typMin?: number, maxMin?: number): Triangle {
  const defaultTyp = source === 'metro' ? 1 : 5;
  const defaultMax = source === 'metro' ? 6 : 30;
  const typ = typMin ?? defaultTyp;
  const max = maxMin ?? defaultMax;
  assertValidTriangle(0, typ, max);
  return { low: 0, mode: typ, high: max };
}

/**
 * Spec 7.3: Z_i = sqrt(0.6) * Zcommon + sqrt(0.4) * N(0, 1).
 */
export function copulaZ(zCommon: number, zIndep: number): number {
  return SQRT_RHO * zCommon + SQRT_ONE_MINUS_RHO * zIndep;
}

/**
 * Spec 7.3: Shared fog factor G = exp(0.35 * Zcommon - 0.06), E[G] = exp(0.00125) ≈ 1.00125.
 */
export function fogFactorG(zCommon: number): number {
  return Math.exp(0.35 * zCommon - 0.06);
}
