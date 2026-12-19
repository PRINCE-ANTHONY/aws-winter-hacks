import type { HourlyWeather, SunFactorPoint, SunFactorSeries } from '@winterwise/contracts';
import { solarPosition } from './geometry';

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;
export const CLEAR_SKY_LOW_LIGHT_GUARD_WM2 = 20;
const HOURLY_SAMPLE_OFFSETS_MIN = [5, 15, 25, 35, 45, 55] as const;

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function isValidNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Meinel clear-sky direct normal irradiance (W/m²), spec 10.1:
 * DNI_clear = 1353 * 0.7^(AM^0.678), AM = 1 / sin(h); 0 when h <= 0.
 * Sanity checks: 895.0 W/m² at 53.6°, 209.5 W/m² at 5.0°.
 */
export function meinelClearSkyDni(altitudeDeg: number): number {
  if (!Number.isFinite(altitudeDeg) || altitudeDeg <= 0) {
    return 0;
  }
  const sinH = Math.sin((altitudeDeg * Math.PI) / 180);
  if (sinH <= 0) {
    return 0;
  }
  const airMass = 1 / sinH;
  return 1353 * Math.pow(0.7, Math.pow(airMass, 0.678));
}

/**
 * Mean clear-sky DNI over six minute offsets (5, 15, 25, 35, 45, 55)
 * inside the preceding hour interval [hourEndMs - 1h, hourEndMs].
 */
export function hourlyClearSkyMeanDni(hourEndMs: number, lat: number, lon: number): number {
  const hourStartMs = hourEndMs - HOUR_MS;
  let sum = 0;
  for (let i = 0; i < HOURLY_SAMPLE_OFFSETS_MIN.length; i++) {
    const sampleMs = hourStartMs + HOURLY_SAMPLE_OFFSETS_MIN[i] * MINUTE_MS;
    const { altitudeDeg } = solarPosition(sampleMs, lat, lon);
    sum += meinelClearSkyDni(altitudeDeg);
  }
  return sum / HOURLY_SAMPLE_OFFSETS_MIN.length;
}

/**
 * Cloud-cover proxy when any hour lacks DNI (spec 10.1):
 * 1 - 0.75 * N^3.4 with N = cloudCoverPct / 100.
 */
export function cloudFallbackFactor(cloudCoverPct: number): number {
  const n = clamp01(cloudCoverPct / 100);
  return clamp01(1 - 0.75 * Math.pow(n, 3.4));
}

/**
 * Compute sunFactor series for a window of hourly weather points (spec 10.1).
 * - Uses beam ratio when EVERY hour has valid DNI.
 * - If ANY hour lacks DNI, switches the WHOLE window to cloud fallback
 *   ("fog not captured") so sources are never mixed.
 * - If cloud cover is also missing for any hour, returns "conditions unknown".
 * - Hours with clear-sky mean < 20 W/m² get zeroWeight = true (not unknown).
 */
export function sunFactorSeries(hourly: HourlyWeather[], lat: number, lon: number): SunFactorSeries {
  if (hourly.length === 0) {
    return { points: [], source: 'unknown', label: 'conditions unknown (no hourly weather)' };
  }

  const allHaveDni = hourly.every((h) => isValidNumber(h.dniWm2));
  if (allHaveDni) {
    const points: SunFactorPoint[] = hourly.map((h) => {
      const dniClearMeanWm2 = hourlyClearSkyMeanDni(h.timeMs, lat, lon);
      if (dniClearMeanWm2 < CLEAR_SKY_LOW_LIGHT_GUARD_WM2) {
        return {
          timeMs: h.timeMs,
          sunFactor: 0,
          dniClearMeanWm2,
          zeroWeight: true,
          source: 'beam_ratio',
        };
      }
      const dni = Math.max(0, h.dniWm2 as number);
      return {
        timeMs: h.timeMs,
        sunFactor: clamp01(dni / dniClearMeanWm2),
        dniClearMeanWm2,
        zeroWeight: false,
        source: 'beam_ratio',
      };
    });
    return {
      points,
      source: 'beam_ratio',
      label: 'beam ratio (Meinel clear-sky hourly mean)',
    };
  }

  const allHaveCloud = hourly.every((h) => isValidNumber(h.cloudCoverPct));
  if (allHaveCloud) {
    const points: SunFactorPoint[] = hourly.map((h) => {
      const dniClearMeanWm2 = hourlyClearSkyMeanDni(h.timeMs, lat, lon);
      if (dniClearMeanWm2 < CLEAR_SKY_LOW_LIGHT_GUARD_WM2) {
        return {
          timeMs: h.timeMs,
          sunFactor: 0,
          dniClearMeanWm2,
          zeroWeight: true,
          source: 'cloud_fallback',
        };
      }
      return {
        timeMs: h.timeMs,
        sunFactor: cloudFallbackFactor(h.cloudCoverPct as number),
        dniClearMeanWm2,
        zeroWeight: false,
        source: 'cloud_fallback',
      };
    });
    return {
      points,
      source: 'cloud_fallback',
      label: 'cloud fallback (fog not captured)',
    };
  }

  return {
    points: hourly.map((h) => ({
      timeMs: h.timeMs,
      sunFactor: 0,
      dniClearMeanWm2: hourlyClearSkyMeanDni(h.timeMs, lat, lon),
      zeroWeight: false,
      source: 'unknown',
    })),
    source: 'unknown',
    label: 'conditions unknown (missing DNI and cloud cover)',
  };
}

/**
 * Step lookup over preceding-hour intervals: point labelled t covers (t - 1h, t].
 * Never linearly interpolates and never extrapolates outside available intervals.
 */
export function lookupHourlySunFactor(series: SunFactorSeries, timeMs: number): SunFactorPoint | null {
  for (let i = 0; i < series.points.length; i++) {
    const pt = series.points[i];
    if (timeMs > pt.timeMs - HOUR_MS && timeMs <= pt.timeMs) {
      return pt;
    }
  }
  return null;
}

/**
 * Step lookup for raw HourlyWeather over preceding-hour intervals (t - 1h, t].
 */
export function lookupHourlyWeather(hourly: readonly HourlyWeather[], timeMs: number): HourlyWeather | null {
  for (let i = 0; i < hourly.length; i++) {
    const h = hourly[i];
    if (timeMs > h.timeMs - HOUR_MS && timeMs <= h.timeMs) {
      return h;
    }
  }
  return null;
}
