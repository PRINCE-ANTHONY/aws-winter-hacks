import type { SunSideInput, SunSideResult, SunSideSegment } from '@winterwise/contracts';
import { lookupHourlySunFactor, sunFactorSeries } from './beam';
import { MIN_SUN_ALTITUDE_DEG, solarPosition, wrap360 } from './geometry';

const DEG_TO_RAD = Math.PI / 180;
const EXPOSURE_ZERO_EPS = 1e-9;
const TOTAL_EXPOSURE_MIN = 1e-6;
const OVERCAST_GATE = 0.30;
const PREFERENCE_MARGIN = 0.10;

/**
 * Helper to split a leg's total duration across its segments proportionally by length
 * (spec 10.2: d_i = legDuration * length_i / legLength).
 */
export function allocateSegmentDurations(
  segments: readonly Omit<SunSideSegment, 'durationMin'>[],
  legDurationMin: number,
): SunSideSegment[] {
  const active = segments.filter((s) => !s.underground && Number.isFinite(s.lengthMeters) && s.lengthMeters > 0);
  const totalLength = active.reduce((sum, s) => sum + s.lengthMeters, 0);
  if (totalLength <= 0 || !Number.isFinite(legDurationMin) || legDurationMin <= 0) {
    return segments.map((s) => ({ ...s, durationMin: 0 }));
  }
  return segments.map((s) => ({
    ...s,
    durationMin: s.underground ? 0 : (legDurationMin * s.lengthMeters) / totalLength,
  }));
}

function unknownResult(label: string): SunSideResult {
  return {
    side: 'none',
    reason: 'unknown',
    score: null,
    rightExposure: 0,
    leftExposure: 0,
    avgSunFactor: null,
    label,
  };
}

/**
 * SunSide seat recommendation (spec 10.2).
 * Decision order (first match wins):
 * 1. no usable geometry or weather -> "unknown"
 * 2. R + L < 1e-6 -> "no direct sun"
 * 3. time-weighted avg sunFactor <= 0.30 -> "overcast, no strong preference"
 * 4. |R - L| < 0.10 * (R + L) -> "no strong preference"
 * 5. winter_warmth: larger side; summer_shade: smaller side; score = chosenSide / (R + L)
 */
export function sunSideRecommend(input: SunSideInput): SunSideResult {
  if (!Number.isFinite(input.lat) || !Number.isFinite(input.lon)) {
    return unknownResult('unknown location coordinates');
  }

  const usableSegments = input.segments.filter(
    (s) =>
      !s.underground &&
      Number.isFinite(s.durationMin) &&
      s.durationMin > 0 &&
      Number.isFinite(s.headingDeg) &&
      Number.isFinite(s.timestampMs),
  );

  if (usableSegments.length === 0) {
    return unknownResult('unknown geometry (no above-ground segments)');
  }

  if (input.hourly.length === 0) {
    return unknownResult('conditions unknown (no hourly weather)');
  }

  // Evaluate sun factor series across the whole input window so sources are never mixed.
  const series = sunFactorSeries(input.hourly, input.lat, input.lon);
  if (series.source === 'unknown') {
    return unknownResult('conditions unknown (missing DNI and cloud cover)');
  }

  const fallbackSuffix = series.source === 'cloud_fallback' ? ' — cloud fallback, fog not captured' : '';

  let rightExposure = 0;
  let leftExposure = 0;
  let sunFactorWeightedSum = 0;
  let totalWeightDuration = 0;
  let matchedCount = 0;

  for (let i = 0; i < usableSegments.length; i++) {
    const seg = usableSegments[i];
    const point = lookupHourlySunFactor(series, seg.timestampMs);
    if (!point) {
      continue;
    }
    matchedCount++;

    // Per spec 10.1, hours with DNI_clear_mean < 20 W/m² carry zero weight (not unknown).
    if (!point.zeroWeight) {
      sunFactorWeightedSum += seg.durationMin * point.sunFactor;
      totalWeightDuration += seg.durationMin;
    }

    const pos = solarPosition(seg.timestampMs, input.lat, input.lon);
    if (pos.altitudeDeg <= MIN_SUN_ALTITUDE_DEG || point.zeroWeight) {
      continue;
    }

    const relDeg = wrap360(pos.compassBearingDeg - seg.headingDeg);
    const relRad = relDeg * DEG_TO_RAD;
    const raw = Math.cos(pos.altitudeRad) * Math.sin(relRad);

    // |q| < 1e-9 counts as 0 (eliminates rear/head-on floating-point leakage).
    if (Math.abs(raw) < EXPOSURE_ZERO_EPS) {
      continue;
    }

    if (raw > 0) {
      rightExposure += seg.durationMin * raw * point.sunFactor;
    } else {
      leftExposure += seg.durationMin * -raw * point.sunFactor;
    }
  }

  if (matchedCount === 0) {
    return unknownResult('conditions unknown (no weather covering segment times)');
  }

  const avgSunFactor = totalWeightDuration > 0 ? sunFactorWeightedSum / totalWeightDuration : 0;
  const totalExposure = rightExposure + leftExposure;

  // 2. R + L < 1e-6 -> no direct sun
  if (totalExposure < TOTAL_EXPOSURE_MIN) {
    return {
      side: 'none',
      reason: 'no_direct_sun',
      score: null,
      rightExposure,
      leftExposure,
      avgSunFactor,
      label: `no direct sun${fallbackSuffix}`,
    };
  }

  // 3. time-weighted average sunFactor <= 0.30 -> overcast
  if (avgSunFactor <= OVERCAST_GATE) {
    return {
      side: 'none',
      reason: 'overcast',
      score: null,
      rightExposure,
      leftExposure,
      avgSunFactor,
      label: `overcast, no strong preference${fallbackSuffix}`,
    };
  }

  // 4. |R - L| < 0.10 * (R + L) -> no strong preference (tiny epsilon avoids IEEE-754 slip at exact 0.10)
  if (Math.abs(rightExposure - leftExposure) < (PREFERENCE_MARGIN - 1e-12) * totalExposure) {
    return {
      side: 'none',
      reason: 'no_strong_preference',
      score: null,
      rightExposure,
      leftExposure,
      avgSunFactor,
      label: `no strong preference${fallbackSuffix}`,
    };
  }

  // 5. winter_warmth: larger side; summer_shade: smaller side
  const side: 'left' | 'right' =
    input.preference === 'winter_warmth'
      ? rightExposure >= leftExposure
        ? 'right'
        : 'left'
      : rightExposure <= leftExposure
        ? 'right'
        : 'left';

  const chosenExposure = side === 'right' ? rightExposure : leftExposure;
  const score = chosenExposure / totalExposure;
  const prefLabel = input.preference === 'winter_warmth' ? 'warmer sunny side' : 'cooler shaded side';

  return {
    side,
    reason: 'ok',
    score,
    rightExposure,
    leftExposure,
    avgSunFactor,
    label: `sit on the ${side} (${prefLabel})${fallbackSuffix}`,
  };
}
