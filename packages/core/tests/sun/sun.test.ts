import { describe, expect, it } from 'vitest';
import type { HourlyWeather } from '@winterwise/contracts';
import { weatherClear, weatherFog } from '@winterwise/contracts/fixtures';
import {
  isPointSunlit,
  meinelClearSkyDni,
  rayIntersectsBox,
  solarPosition,
  sunCalcAzimuthToCompassDeg,
  sunDirectionENU,
  sunFactorSeries,
  sunSideRecommend,
  worldRayToTerraceLocal,
  wrap360,
} from '../../src/sun';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';
const BLR_LAT = 12.9716;
const BLR_LON = 77.5946;

describe('solar geometry & Meinel clear-sky (spec 10.1)', () => {
  it('matches spec sanity values for Meinel clear-sky DNI', () => {
    expect(meinelClearSkyDni(53.6)).toBeCloseTo(895.0, 0);
    expect(meinelClearSkyDni(5.0)).toBeCloseTo(209.5, 0);
    expect(meinelClearSkyDni(0)).toBe(0);
    expect(meinelClearSkyDni(-10)).toBe(0);
  });

  it('wraps angles to [0, 360) and converts SunCalc south-based azimuth once to compass bearing', () => {
    expect(wrap360(0)).toBe(0);
    expect(wrap360(360)).toBe(0);
    expect(wrap360(-90)).toBe(270);
    expect(wrap360(450)).toBe(90);

    // SunCalc: 0 = south, -90 = east, +90 = west, 180/-180 = north
    expect(sunCalcAzimuthToCompassDeg(0)).toBe(180);
    expect(sunCalcAzimuthToCompassDeg(-90)).toBe(90);
    expect(sunCalcAzimuthToCompassDeg(90)).toBe(270);
    expect(sunCalcAzimuthToCompassDeg(180)).toBe(0);
  });

  it('computes ENU sun ray toward east/north/up and rotates cleanly into terrace frame', () => {
    const eastLow = sunDirectionENU(0, 90);
    expect(eastLow[0]).toBeCloseTo(1, 9);
    expect(eastLow[1]).toBeCloseTo(0, 9);
    expect(eastLow[2]).toBeCloseTo(0, 9);

    const north45 = sunDirectionENU((45 * Math.PI) / 180, 0);
    expect(north45[0]).toBeCloseTo(0, 9);
    expect(north45[1]).toBeCloseTo(Math.SQRT1_2, 9);
    expect(north45[2]).toBeCloseTo(Math.SQRT1_2, 9);

    // Terrace rotated 90° CW: local +Y points East, local +X points South
    const local = worldRayToTerraceLocal(eastLow, 90);
    expect(local[0]).toBeCloseTo(0, 9);
    expect(local[1]).toBeCloseTo(1, 9);
    expect(local[2]).toBeCloseTo(0, 9);
  });

  it('places Bengaluru morning sun in the east/southeast and midday sun higher in the south', () => {
    const morning = solarPosition(ist(BASE_DATE, '08:00'), BLR_LAT, BLR_LON);
    expect(morning.altitudeDeg).toBeGreaterThan(10);
    expect(morning.compassBearingDeg).toBeGreaterThan(90);
    expect(morning.compassBearingDeg).toBeLessThan(150);

    const noon = solarPosition(ist(BASE_DATE, '12:30'), BLR_LAT, BLR_LON);
    expect(noon.altitudeDeg).toBeGreaterThan(50);
    expect(noon.altitudeDeg).toBeLessThan(56);
    expect(noon.compassBearingDeg).toBeGreaterThan(165);
    expect(noon.compassBearingDeg).toBeLessThan(205);
  });

  it('performs ray-box slab tests including parallel axes and h <= 5° gate', () => {
    const box = { id: 'wall', xMin: 5, yMin: -2, zMin: 0, xMax: 6, yMax: 2, zMax: 4 };

    // Ray parallel to Y and Z pointing straight +X hits wall
    expect(rayIntersectsBox([0, 0, 1], [1, 0, 0], box)).toBe(true);
    // Above the wall misses
    expect(rayIntersectsBox([0, 0, 5], [1, 0, 0], box)).toBe(false);
    // Parallel ray pointing away misses
    expect(rayIntersectsBox([0, 0, 1], [-1, 0, 0], box)).toBe(false);
    // Parallel ray outside Y bounds misses
    expect(rayIntersectsBox([0, 5, 1], [1, 0, 0], box)).toBe(false);
    // Origin sitting on ground strictly inside box footprint is shaded
    expect(rayIntersectsBox([5.5, 0, 0], [0.6, 0, 0.8], box)).toBe(true);

    // Low sun <= 5 deg is never sunlit even with no boxes
    expect(isPointSunlit([0, 0, 0], 5.0, 90, 0, [])).toBe(false);
    expect(isPointSunlit([0, 0, 0], 5.1, 90, 0, [])).toBe(true);
    // Blocked by rotated terrace box
    expect(isPointSunlit([0, 0, 0], 30, 90, 0, [box])).toBe(false);
    expect(isPointSunlit([0, 0, 0], 30, 270, 0, [box])).toBe(true);
  });
});

describe('sunFactorSeries (spec 10.1)', () => {
  it('returns beam ratio near 1 on clear midday and near 0 in dense fog', () => {
    const clearMidday: HourlyWeather[] = [
      { timeMs: ist(BASE_DATE, '12:00'), dniWm2: 880, cloudCoverPct: 5 },
    ];
    const clearRes = sunFactorSeries(clearMidday, BLR_LAT, BLR_LON);
    expect(clearRes.source).toBe('beam_ratio');
    expect(clearRes.points[0].sunFactor).toBeGreaterThan(0.9);
    expect(clearRes.points[0].zeroWeight).toBe(false);

    const fogRes = sunFactorSeries(weatherFog.hourly, BLR_LAT, BLR_LON);
    expect(fogRes.source).toBe('beam_ratio');
    expect(fogRes.points[1].sunFactor).toBeLessThan(0.15);
    expect(fogRes.points[2].sunFactor).toBeLessThan(0.15);
  });

  it('prevents sunrise hour spike using 6-offset hourly clear-sky mean and 20 W/m2 guard', () => {
    // 06:00 covers [05:00, 06:00] (pre-sunrise in Dec Bengaluru) -> zeroWeight = true
    // 07:00 covers [06:00, 07:00] (sunrise ~06:36 IST) -> 6-offset mean avoids spike
    const sunriseHours: HourlyWeather[] = [
      { timeMs: ist(BASE_DATE, '06:00'), dniWm2: 15, cloudCoverPct: 0 },
      { timeMs: ist(BASE_DATE, '07:00'), dniWm2: 10, cloudCoverPct: 0 },
      { timeMs: ist(BASE_DATE, '08:00'), dniWm2: 300, cloudCoverPct: 0 },
    ];
    const res = sunFactorSeries(sunriseHours, BLR_LAT, BLR_LON);
    expect(res.source).toBe('beam_ratio');
    expect(res.points[0].dniClearMeanWm2).toBeLessThan(20);
    expect(res.points[0].zeroWeight).toBe(true);
    expect(res.points[0].sunFactor).toBe(0);

    // At 07:00, midpoint (06:30) is below horizon (DNI_clear = 0), but 6-offset mean is ~20.52 W/m2
    expect(res.points[1].dniClearMeanWm2).toBeGreaterThanOrEqual(20);
    expect(res.points[1].zeroWeight).toBe(false);
    expect(Number.isFinite(res.points[1].sunFactor)).toBe(true);
    expect(res.points[1].sunFactor).toBeGreaterThan(0);
    expect(res.points[1].sunFactor).toBeLessThan(1);
    expect(res.points[2].sunFactor).toBeGreaterThan(0.5);
    expect(res.points[2].sunFactor).toBeLessThan(1);
  });

  it('clamps beam ratio overshoot to 1', () => {
    const bright: HourlyWeather[] = [
      { timeMs: ist(BASE_DATE, '12:00'), dniWm2: 1500, cloudCoverPct: 0 },
    ];
    const res = sunFactorSeries(bright, BLR_LAT, BLR_LON);
    expect(res.points[0].sunFactor).toBe(1);
  });

  it('switches the WHOLE window to cloud fallback if ANY hour lacks DNI', () => {
    const mixed: HourlyWeather[] = [
      { timeMs: ist(BASE_DATE, '11:00'), dniWm2: 800, cloudCoverPct: 50 },
      { timeMs: ist(BASE_DATE, '12:00'), dniWm2: null, cloudCoverPct: 50 },
    ];
    const res = sunFactorSeries(mixed, BLR_LAT, BLR_LON);
    expect(res.source).toBe('cloud_fallback');
    expect(res.label.toLowerCase()).toContain('fog not captured');
    const expected = 1 - 0.75 * Math.pow(0.5, 3.4);
    expect(res.points[0].source).toBe('cloud_fallback');
    expect(res.points[1].source).toBe('cloud_fallback');
    expect(res.points[0].sunFactor).toBeCloseTo(expected, 6);
    expect(res.points[1].sunFactor).toBeCloseTo(expected, 6);
  });

  it('returns unknown when data is empty or missing both DNI and cloud cover', () => {
    const empty = sunFactorSeries([], BLR_LAT, BLR_LON);
    expect(empty.source).toBe('unknown');
    expect(empty.label.toLowerCase()).toContain('unknown');

    const missingCloud: HourlyWeather[] = [
      { timeMs: ist(BASE_DATE, '11:00'), dniWm2: null, cloudCoverPct: null },
    ];
    const missing = sunFactorSeries(missingCloud, BLR_LAT, BLR_LON);
    expect(missing.source).toBe('unknown');
    expect(missing.label.toLowerCase()).toContain('unknown');
  });
});

describe('sunSideRecommend (spec 10.2)', () => {
  const clearMorningWeather: HourlyWeather[] = [
    { timeMs: ist(BASE_DATE, '09:00'), dniWm2: 750, cloudCoverPct: 5 },
    { timeMs: ist(BASE_DATE, '10:00'), dniWm2: 820, cloudCoverPct: 5 },
    { timeMs: ist(BASE_DATE, '12:00'), dniWm2: 880, cloudCoverPct: 5 },
    { timeMs: ist(BASE_DATE, '13:00'), dniWm2: 880, cloudCoverPct: 5 },
  ];

  it('puts morning east-ish sun on the right when heading north', () => {
    const t = ist(BASE_DATE, '08:30');
    const res = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 20, lengthMeters: 4000, headingDeg: 0, timestampMs: t }],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: clearMorningWeather,
      preference: 'winter_warmth',
    });
    expect(res.reason).toBe('ok');
    expect(res.side).toBe('right');
    expect(res.rightExposure).toBeGreaterThan(0);
    expect(res.leftExposure).toBe(0);
    expect(res.score).toBeCloseTo(1, 6);

    const shade = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 20, lengthMeters: 4000, headingDeg: 0, timestampMs: t }],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: clearMorningWeather,
      preference: 'summer_shade',
    });
    expect(shade.reason).toBe('ok');
    expect(shade.side).toBe('left');
    expect(shade.score).toBeCloseTo(0, 6);
  });

  it('returns no_direct_sun when sun altitude is at or below 5° (07:00 IST Dec 20 Bengaluru)', () => {
    const res = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 15, lengthMeters: 3000, headingDeg: 0, timestampMs: weatherClear.hourly[0].timeMs }],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: weatherClear.hourly,
      preference: 'winter_warmth',
    });
    expect(res.side).toBe('none');
    expect(res.reason).toBe('no_direct_sun');
  });

  it('gives no side for a rear sun (zero floating-point leakage)', () => {
    const t = ist(BASE_DATE, '08:30');
    const sunAz = solarPosition(t, BLR_LAT, BLR_LON).compassBearingDeg;
    const headingAwayFromSun = wrap360(sunAz + 180);
    const res = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 15, lengthMeters: 3000, headingDeg: headingAwayFromSun, timestampMs: t }],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: clearMorningWeather,
      preference: 'winter_warmth',
    });
    expect(res.side).toBe('none');
    expect(res.reason).toBe('no_direct_sun');
    expect(res.leftExposure).toBe(0);
    expect(res.rightExposure).toBe(0);
  });

  it('triggers overcast gate when time-weighted average sunFactor <= 0.30', () => {
    const overcastHourly: HourlyWeather[] = [
      { timeMs: ist(BASE_DATE, '09:00'), dniWm2: 180, cloudCoverPct: 80 },
    ];
    const t = ist(BASE_DATE, '08:30');
    const res = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 20, lengthMeters: 4000, headingDeg: 0, timestampMs: t }],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: overcastHourly,
      preference: 'winter_warmth',
    });
    expect(res.avgSunFactor).not.toBeNull();
    expect(res.avgSunFactor!).toBeLessThanOrEqual(0.3);
    expect(res.side).toBe('none');
    expect(res.reason).toBe('overcast');
  });

  it('triggers no_strong_preference when |R - L| < 0.10 * (R + L)', () => {
    const t = ist(BASE_DATE, '08:30');
    const res = sunSideRecommend({
      segments: [
        { legId: 'l1', durationMin: 10, lengthMeters: 2000, headingDeg: 0, timestampMs: t },
        { legId: 'l2', durationMin: 10, lengthMeters: 2000, headingDeg: 180, timestampMs: t },
      ],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: clearMorningWeather,
      preference: 'winter_warmth',
    });
    expect(res.side).toBe('none');
    expect(res.reason).toBe('no_strong_preference');
  });

  it('excludes underground segments and returns distinct unknown labels when missing data', () => {
    expect(
      sunSideRecommend({
        segments: [
          { legId: 'u1', durationMin: 10, lengthMeters: 2000, headingDeg: 0, timestampMs: ist(BASE_DATE, '08:30'), underground: true },
        ],
        lat: BLR_LAT,
        lon: BLR_LON,
        hourly: clearMorningWeather,
        preference: 'winter_warmth',
      }).reason,
    ).toBe('unknown');

    const noWeather = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 10, lengthMeters: 2000, headingDeg: 0, timestampMs: ist(BASE_DATE, '08:30') }],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: [],
      preference: 'winter_warmth',
    });
    expect(noWeather.reason).toBe('unknown');
    expect(noWeather.label.toLowerCase()).toContain('unknown');

    const outOfRange = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 10, lengthMeters: 2000, headingDeg: 0, timestampMs: ist(BASE_DATE, '18:00') }],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: weatherClear.hourly,
      preference: 'winter_warmth',
    });
    expect(outOfRange.reason).toBe('unknown');
  });

  it('labels cloud fallback as fog not captured in SunSide output', () => {
    const cloudOnly: HourlyWeather[] = [
      { timeMs: ist(BASE_DATE, '09:00'), dniWm2: null, cloudCoverPct: 20 },
    ];
    const res = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 15, lengthMeters: 3000, headingDeg: 0, timestampMs: ist(BASE_DATE, '08:30') }],
      lat: BLR_LAT,
      lon: BLR_LON,
      hourly: cloudOnly,
      preference: 'winter_warmth',
    });
    expect(res.reason).toBe('ok');
    expect(res.label.toLowerCase()).toContain('fog not captured');
  });
});
