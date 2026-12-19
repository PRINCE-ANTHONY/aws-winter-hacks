import { describe, expect, it } from 'vitest';
import type { HourlyWeather, Terrace } from '@winterwise/contracts';
import {
  bengaluruClearDayHourly,
  BENGALURU_COORDS,
  terracePhoneBenchmark400,
} from '../../../../fixtures/sun';
import {
  dhoopShiftPlan,
  hourlyClearSkyMeanDni,
  solarPosition,
  sunSideRecommend,
} from '../../src/sun';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';

describe('C6 edge-catalog #13 exact boundary checks (spec §10.1-10.2)', () => {
  it('applies overcast gate strictly at avgSunFactor <= 0.30 (0.30 -> overcast, 0.301 -> ok)', () => {
    const hourEndMs = ist(BASE_DATE, '10:00');
    const clearMean = hourlyClearSkyMeanDni(hourEndMs, BENGALURU_COORDS.lat, BENGALURU_COORDS.lon);
    const segTime = ist(BASE_DATE, '09:30');

    const atGate = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 20, lengthMeters: 4000, headingDeg: 0, timestampMs: segTime }],
      ...BENGALURU_COORDS,
      hourly: [{ timeMs: hourEndMs, dniWm2: clearMean * 0.3, cloudCoverPct: 50 }],
      preference: 'winter_warmth',
    });
    expect(atGate.avgSunFactor).toBeCloseTo(0.3, 9);
    expect(atGate.reason).toBe('overcast');
    expect(atGate.side).toBe('none');

    const aboveGate = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 20, lengthMeters: 4000, headingDeg: 0, timestampMs: segTime }],
      ...BENGALURU_COORDS,
      hourly: [{ timeMs: hourEndMs, dniWm2: clearMean * 0.301, cloudCoverPct: 50 }],
      preference: 'winter_warmth',
    });
    expect(aboveGate.reason).toBe('ok');
    expect(aboveGate.side).toBe('right');
  });

  it('keeps |R - L| = 0.10 * (R + L) directional when not strictly below 0.10', () => {
    const segTime = ist(BASE_DATE, '09:30');
    const sunAz = solarPosition(segTime, BENGALURU_COORDS.lat, BENGALURU_COORDS.lon).compassBearingDeg;
    const hourly: HourlyWeather[] = [{ timeMs: ist(BASE_DATE, '10:00'), dniWm2: 750, cloudCoverPct: 5 }];

    // Heading 90° left of sun puts 100% exposure on right; opposite puts 100% on left.
    // With durations 55 min right and 45 min left: (55 - 45) / (55 + 45) = 0.10 exact.
    const res = sunSideRecommend({
      segments: [
        { legId: 'r', durationMin: 55, lengthMeters: 1000, headingDeg: (sunAz - 90 + 360) % 360, timestampMs: segTime },
        { legId: 'l', durationMin: 45, lengthMeters: 1000, headingDeg: (sunAz + 90) % 360, timestampMs: segTime },
      ],
      ...BENGALURU_COORDS,
      hourly,
      preference: 'winter_warmth',
    });
    expect(res.reason).toBe('ok');
    expect(res.side).toBe('right');

    // With 54 vs 46: (54 - 46) / 100 = 0.08 < 0.10 -> no_strong_preference.
    const close = sunSideRecommend({
      segments: [
        { legId: 'r', durationMin: 54, lengthMeters: 1000, headingDeg: (sunAz - 90 + 360) % 360, timestampMs: segTime },
        { legId: 'l', durationMin: 46, lengthMeters: 1000, headingDeg: (sunAz + 90) % 360, timestampMs: segTime },
      ],
      ...BENGALURU_COORDS,
      hourly,
      preference: 'winter_warmth',
    });
    expect(close.reason).toBe('no_strong_preference');
    expect(close.side).toBe('none');
  });
});

describe('C6 edge-catalog #14 exact boundary, DST & slot rules (spec §10.3)', () => {
  it('enforces rain override precedence over zero and no_useful_sun', () => {
    const nightWarn = bengaluruClearDayHourly.map((h) => ({ ...h, precipProbPct: 40 }));
    const resWarn = dhoopShiftPlan({
      terrace: { ...terracePhoneBenchmark400, widthMeters: 10, depthMeters: 10, gridStepMeters: 5, boxes: [] },
      startMs: ist(BASE_DATE, '20:00'),
      endMs: ist(BASE_DATE, '22:00'),
      timeZone: 'Asia/Kolkata',
      hourly: nightWarn,
      helperSlots: [],
    });
    expect(resWarn.state).toBe('rain_warn');
    expect(resWarn.bestSingleMicroHours).toBe(0);

    const lowSunAvoid = bengaluruClearDayHourly.map((h) => ({ ...h, precipProbPct: 65 }));
    const resAvoid = dhoopShiftPlan({
      terrace: { ...terracePhoneBenchmark400, widthMeters: 10, depthMeters: 10, gridStepMeters: 5, boxes: [] },
      startMs: ist(BASE_DATE, '07:10'),
      endMs: ist(BASE_DATE, '07:40'),
      timeZone: 'Asia/Kolkata',
      hourly: lowSunAvoid,
      helperSlots: [{ startMs: ist(BASE_DATE, '07:10'), endMs: ist(BASE_DATE, '07:40') }],
    });
    expect(resAvoid.state).toBe('rain_avoid');
    expect(resAvoid.move).toBeUndefined();
  });

  it('rejects timezone offset-transition (DST) days as unavailable in v1', () => {
    // America/New_York spring forward: 2026-03-08 (23-hour day)
    const dstStart = Date.parse('2026-03-08T13:00:00Z');
    const dstEnd = Date.parse('2026-03-08T17:00:00Z');
    const nyHourly: HourlyWeather[] = Array.from({ length: 8 }, (_, i) => ({
      timeMs: Date.parse('2026-03-08T12:00:00Z') + i * 3_600_000,
      dniWm2: 600,
      cloudCoverPct: 10,
      precipProbPct: 0,
    }));
    const res = dhoopShiftPlan({
      terrace: {
        terraceId: 'ny-terrace',
        name: 'NYC Roof',
        lat: 40.7128,
        lon: -74.006,
        rotationDeg: 0,
        widthMeters: 10,
        depthMeters: 10,
        gridStepMeters: 5,
        boxes: [],
        rev: 1,
        updatedAtMs: dstStart,
      },
      startMs: dstStart,
      endMs: dstEnd,
      timeZone: 'America/New_York',
      hourly: nyHourly,
      helperSlots: [],
    });
    expect(res.state).toBe('unavailable');
    expect(res.label.toLowerCase()).toContain('offset transition');
  });

  it('does not bridge a move across two adjacent helper slots and enforces finish < endMs', () => {
    const splitTerrace: Terrace = {
      terraceId: 'split-slot-test',
      name: 'Split Slot Test',
      ...BENGALURU_COORDS,
      rotationDeg: 0,
      widthMeters: 20,
      depthMeters: 10,
      gridStepMeters: 5,
      boxes: [{ id: 'wall', xMin: 9.5, yMin: -20, zMin: 0, xMax: 10.5, yMax: 20, zMax: 30 }],
      rev: 1,
      updatedAtMs: ist(BASE_DATE, '06:00'),
    };
    // Two separate 5-min slots touching at 12:25 cannot contain a 10-min move [12:20, 12:30].
    const fragmented = dhoopShiftPlan({
      terrace: splitTerrace,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '16:30'),
      timeZone: 'Asia/Kolkata',
      hourly: bengaluruClearDayHourly,
      helperSlots: [
        { startMs: ist(BASE_DATE, '12:20'), endMs: ist(BASE_DATE, '12:25') },
        { startMs: ist(BASE_DATE, '12:25'), endMs: ist(BASE_DATE, '12:30') },
      ],
    });
    expect(fragmented.move).toBeUndefined();

    // One slot [16:20, 16:30] where finish === endMs (16:30) is excluded by finish < endMs.
    const atReturn = dhoopShiftPlan({
      terrace: splitTerrace,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '16:30'),
      timeZone: 'Asia/Kolkata',
      hourly: bengaluruClearDayHourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '16:20'), endMs: ist(BASE_DATE, '16:30') }],
    });
    expect(atReturn.move).toBeUndefined();
  });

  it('switches shortcut strictly at bounding diagonal <= 336 m', () => {
    // 2 cells along X: step=10, width=336, depth=10 -> outer X span 330, diag hypot(330, 10) = 330.15 <= 336
    const inside: Terrace = {
      terraceId: 'diag-in',
      name: 'Diag In',
      ...BENGALURU_COORDS,
      rotationDeg: 0,
      widthMeters: 336,
      depthMeters: 10,
      gridStepMeters: 10,
      boxes: [],
      usableCellIds: ['cell-0-0', 'cell-32-0'],
      rev: 1,
      updatedAtMs: ist(BASE_DATE, '06:00'),
    };
    const outside: Terrace = {
      ...inside,
      terraceId: 'diag-out',
      widthMeters: 350,
      usableCellIds: ['cell-0-0', 'cell-34-0'],
    };
    expect(
      dhoopShiftPlan({
        terrace: inside,
        startMs: ist(BASE_DATE, '09:00'),
        endMs: ist(BASE_DATE, '12:00'),
        timeZone: 'Asia/Kolkata',
        hourly: bengaluruClearDayHourly,
        helperSlots: [],
      }).usedShortcut,
    ).toBe(true);
    expect(
      dhoopShiftPlan({
        terrace: outside,
        startMs: ist(BASE_DATE, '09:00'),
        endMs: ist(BASE_DATE, '12:00'),
        timeZone: 'Asia/Kolkata',
        hourly: bengaluruClearDayHourly,
        helperSlots: [],
      }).usedShortcut,
    ).toBe(false);
  });

  it('benchmarks worst-case full-day 143-start x 400-cell exhaustive search (~22.8M pairs)', () => {
    const t0 = performance.now();
    const res = dhoopShiftPlan({
      terrace: terracePhoneBenchmark400,
      startMs: ist(BASE_DATE, '00:00'),
      endMs: ist(BASE_DATE, '23:59'),
      timeZone: 'Asia/Kolkata',
      hourly: bengaluruClearDayHourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '00:00'), endMs: ist(BASE_DATE, '23:59') }],
      minMoveGainHours: 0.25,
    });
    const elapsedMs = performance.now() - t0;
    expect(res.usedShortcut).toBe(false);
    expect(res.state).toBe('ok');
    expect(elapsedMs).toBeLessThan(15_000);
    console.info(`[DhoopShift worst-case] 400 cells, full-day ~143 starts (~22.8M pairs), host elapsed: ${elapsedMs.toFixed(1)} ms`);
  });
});
