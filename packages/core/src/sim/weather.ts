import type { WeatherFactorResult } from '@winterwise/contracts';

/**
 * Spec 7.3 weatherFactor:
 * - Converts visibility from metres to km ONCE (visibilityMetres / 1000).
 * - Adds visibility and PM2.5 penalties, capped at 0.50.
 * - Missing value is never treated as a measured zero:
 *   both present -> 'full', one present -> 'partial', neither -> { w: 0, quality: 'none' }.
 */
export function weatherFactor(
  visibilityMetres: number | null,
  pm25: number | null,
): WeatherFactorResult {
  const hasVis = visibilityMetres !== null;
  const hasPm = pm25 !== null;

  if (hasVis && (!Number.isFinite(visibilityMetres) || visibilityMetres < 0)) {
    throw new RangeError(`visibilityMetres must be finite and >= 0, got ${visibilityMetres}`);
  }
  if (hasPm && (!Number.isFinite(pm25) || pm25 < 0)) {
    throw new RangeError(`pm25 must be finite and >= 0, got ${pm25}`);
  }
  if (!hasVis && !hasPm) {
    return { w: 0, quality: 'none' };
  }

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

  const w = Math.min(0.5, Math.round((fVis + fPm) * 100) / 100);
  return {
    w,
    quality: hasVis && hasPm ? 'full' : 'partial',
  };
}
