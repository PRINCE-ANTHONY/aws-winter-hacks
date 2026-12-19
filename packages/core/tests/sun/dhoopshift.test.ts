import { describe, expect, it } from 'vitest';
import type { HourlyWeather, Terrace } from '@winterwise/contracts';
import { terraceLarge, terraceSmall, weatherClear, weatherFog } from '@winterwise/contracts/fixtures';
import {
  buildDhoopCells,
  compareDhoopStrategies,
  dhoopShiftPlan,
  exposureMicroHours,
  handleDhoopWorkerMessage,
  localDayBoundsMs,
  moveStepsForDistance,
} from '../../src/sun';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';
const BLR_LAT = 12.9716;
const BLR_LON = 77.5946;

function makeClearDayHourly(date = BASE_DATE): HourlyWeather[] {
  const hours: HourlyWeather[] = [];
  for (let h = 1; h <= 24; h++) {
    const endMs = ist(date, '00:00') + h * 3_600_000;
    const isDay = h >= 7 && h <= 18;
    hours.push({
      timeMs: endMs,
      dniWm2: isDay ? 750 : 0,
      cloudCoverPct: 5,
      visibilityMetres: 10000,
      precipProbPct: 0,
    });
  }
  return hours;
}

/** Deterministic Mulberry32 PRNG for reproducible property testing. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('DhoopShift helpers & window rules (spec 10.3)', () => {
  it('computes zoned local midnight bounds for Asia/Kolkata', () => {
    const bounds = localDayBoundsMs(ist(BASE_DATE, '08:35'), 'Asia/Kolkata');
    expect(bounds.hasOffsetTransition).toBe(false);
    expect(bounds.startOfDayMs).toBe(ist(BASE_DATE, '00:00'));
    expect(bounds.nextMidnightMs).toBe(ist('2026-12-21', '00:00'));
  });

  it('rounds move time dist/0.8 + 180s UP to 10-minute grid steps', () => {
    expect(moveStepsForDistance(0)).toBe(1); // 180s -> 1 step
    expect(moveStepsForDistance(336)).toBe(1); // 336/0.8 + 180 = 600s -> 1 step exact
    expect(moveStepsForDistance(336.1)).toBe(2); // > 600s -> 2 steps
    expect(moveStepsForDistance(800)).toBe(2); // 1000 + 180 = 1180s -> 2 steps
    expect(moveStepsForDistance(816)).toBe(2); // 1020 + 180 = 1200s -> 2 steps exact
    expect(moveStepsForDistance(817)).toBe(3); // > 1200s -> 3 steps
  });

  it('integrates partial first and last intervals linearly from prefix sum', () => {
    const g0 = 0;
    const step = 600_000; // 10 min
    // Cell rate = 0.6 eff-sun-h/h in [0, 10m], 0.9 in [10m, 20m], 0.0 in [20m, 30m]
    const prefix = [0, 0.1, 0.25, 0.25];
    // Full [0, 30m] = 0.25 h = 250_000 micro-hours
    expect(exposureMicroHours(prefix, g0, 0, 3 * step)).toBe(250_000);
    // Partial [5m, 15m] = half of 0.1 + half of 0.15 = 0.05 + 0.075 = 0.125 h = 125_000 micro-hours
    expect(exposureMicroHours(prefix, g0, 300_000, 900_000)).toBe(125_000);
    // Degenerate zero-length interval
    expect(exposureMicroHours(prefix, g0, 500_000, 500_000)).toBe(0);
  });

  it('rejects missing terrace, end <= start, and cross-midnight windows as unavailable', () => {
    const hourly = makeClearDayHourly();
    expect(
      dhoopShiftPlan({
        terrace: null,
        startMs: ist(BASE_DATE, '08:00'),
        endMs: ist(BASE_DATE, '12:00'),
        timeZone: 'Asia/Kolkata',
        hourly,
        helperSlots: [],
      }).state,
    ).toBe('unavailable');

    expect(
      dhoopShiftPlan({
        terrace: terraceSmall,
        startMs: ist(BASE_DATE, '12:00'),
        endMs: ist(BASE_DATE, '12:00'),
        timeZone: 'Asia/Kolkata',
        hourly,
        helperSlots: [],
      }).state,
    ).toBe('unavailable');

    expect(
      dhoopShiftPlan({
        terrace: terraceSmall,
        startMs: ist(BASE_DATE, '20:00'),
        endMs: ist('2026-12-21', '00:00'),
        timeZone: 'Asia/Kolkata',
        hourly,
        helperSlots: [],
      }).state,
    ).toBe('unavailable');
  });

  it('selects shortcut for diagonal <= 336m and exhaustive for diagonal > 336m', () => {
    const hourly = makeClearDayHourly();
    const smallRes = dhoopShiftPlan({
      terrace: terraceSmall,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '14:00'),
      timeZone: 'Asia/Kolkata',
      hourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '08:00'), endMs: ist(BASE_DATE, '14:00') }],
    });
    expect(smallRes.usedShortcut).toBe(true);
    expect(smallRes.state).toBe('ok');
    expect(smallRes.bestSingleMicroHours).toBeGreaterThan(0);

    const largeRes = dhoopShiftPlan({
      terrace: terraceLarge,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '14:00'),
      timeZone: 'Asia/Kolkata',
      hourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '08:00'), endMs: ist(BASE_DATE, '14:00') }],
    });
    expect(largeRes.usedShortcut).toBe(false);
    expect(largeRes.state).toBe('ok');
    expect(largeRes.bestSingleMicroHours).toBeGreaterThan(0);
  });
});

describe('DhoopShift states, rain override & helper slots (spec 10.3)', () => {
  it('returns unknown when weather is missing or does not cover the window', () => {
    expect(
      dhoopShiftPlan({
        terrace: terraceSmall,
        startMs: ist(BASE_DATE, '08:00'),
        endMs: ist(BASE_DATE, '12:00'),
        timeZone: 'Asia/Kolkata',
        hourly: [],
        helperSlots: [],
      }).state,
    ).toBe('unknown');

    expect(
      dhoopShiftPlan({
        terrace: terraceSmall,
        startMs: ist(BASE_DATE, '08:00'),
        endMs: ist(BASE_DATE, '16:00'),
        timeZone: 'Asia/Kolkata',
        hourly: weatherClear.hourly, // ends at 10:00
        helperSlots: [],
      }).state,
    ).toBe('unknown');
  });

  it('returns zero at night and no_useful_sun when best score < 0.5h (no move recommended)', () => {
    const hourly = makeClearDayHourly();
    const night = dhoopShiftPlan({
      terrace: terraceSmall,
      startMs: ist(BASE_DATE, '20:00'),
      endMs: ist(BASE_DATE, '22:00'),
      timeZone: 'Asia/Kolkata',
      hourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '20:00'), endMs: ist(BASE_DATE, '22:00') }],
    });
    expect(night.state).toBe('zero');
    expect(night.bestSingleMicroHours).toBe(0);
    expect(night.move).toBeUndefined();

    // Very short morning window: sunlit (> 0) but < 0.5 eff sun hours
    const shortWin = dhoopShiftPlan({
      terrace: terraceSmall,
      startMs: ist(BASE_DATE, '07:10'),
      endMs: ist(BASE_DATE, '07:40'),
      timeZone: 'Asia/Kolkata',
      hourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '07:10'), endMs: ist(BASE_DATE, '07:40') }],
    });
    expect(shortWin.bestSingleMicroHours).toBeGreaterThan(0);
    expect(shortWin.bestSingleMicroHours).toBeLessThan(500_000);
    expect(shortWin.state).toBe('no_useful_sun');
    expect(shortWin.move).toBeUndefined();
  });

  it('applies rain override at >= 40% (rain_warn) and >= 60% (rain_avoid)', () => {
    const warnHourly = makeClearDayHourly().map((h) => ({ ...h, precipProbPct: 45 }));
    const warnRes = dhoopShiftPlan({
      terrace: terraceSmall,
      startMs: ist(BASE_DATE, '09:00'),
      endMs: ist(BASE_DATE, '13:00'),
      timeZone: 'Asia/Kolkata',
      hourly: warnHourly,
      helperSlots: [],
    });
    expect(warnRes.state).toBe('rain_warn');
    expect(warnRes.maxRainProbPct).toBe(45);

    const avoidHourly = makeClearDayHourly().map((h) => ({ ...h, precipProbPct: 60 }));
    const avoidRes = dhoopShiftPlan({
      terrace: terraceSmall,
      startMs: ist(BASE_DATE, '09:00'),
      endMs: ist(BASE_DATE, '13:00'),
      timeZone: 'Asia/Kolkata',
      hourly: avoidHourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '09:00'), endMs: ist(BASE_DATE, '13:00') }],
    });
    expect(avoidRes.state).toBe('rain_avoid');
    expect(avoidRes.maxRainProbPct).toBe(60);
    expect(avoidRes.move).toBeUndefined();
  });

  it('recommends a move when tall wall blocks morning on one side and afternoon on the other', () => {
    // Tall central N-S wall dividing a 20m x 10m terrace:
    // East side (x > 10) is lit in the morning, shaded in the afternoon.
    // West side (x < 10) is shaded in the morning, lit in the afternoon.
    const splitTerrace: Terrace = {
      terraceId: 'terrace-split-wall',
      name: 'Split Wall Terrace',
      lat: BLR_LAT,
      lon: BLR_LON,
      rotationDeg: 0,
      widthMeters: 20,
      depthMeters: 10,
      gridStepMeters: 5,
      boxes: [{ id: 'center-wall', xMin: 9.5, yMin: -20, zMin: 0, xMax: 10.5, yMax: 20, zMax: 30 }],
      rev: 1,
      updatedAtMs: ist(BASE_DATE, '06:00'),
    };
    const hourly = makeClearDayHourly();
    const noHelper = dhoopShiftPlan({
      terrace: splitTerrace,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '16:30'),
      timeZone: 'Asia/Kolkata',
      hourly,
      helperSlots: [],
    });
    expect(noHelper.move).toBeUndefined();

    const withHelper = dhoopShiftPlan({
      terrace: splitTerrace,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '16:30'),
      timeZone: 'Asia/Kolkata',
      hourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '11:30'), endMs: ist(BASE_DATE, '14:00') }],
      minMoveGainHours: 0.25,
    });
    expect(withHelper.state).toBe('ok');
    expect(withHelper.usedShortcut).toBe(true);
    expect(withHelper.move).toBeDefined();
    expect(withHelper.move!.gainMicroHours).toBeGreaterThanOrEqual(250_000);
    expect(withHelper.move!.finishAtMs - withHelper.move!.moveAtMs).toBe(600_000);
    expect(withHelper.move!.finishAtMs).toBeLessThan(ist(BASE_DATE, '16:30'));
    expect(withHelper.move!.fromCellId).not.toBe(withHelper.move!.toCellId);
  });

  it('uses multi-step move durations in exhaustive mode when diagonal > 336m', () => {
    const bigSplit: Terrace = {
      terraceId: 'terrace-big-split',
      name: 'Large Campus Split Terrace',
      lat: BLR_LAT,
      lon: BLR_LON,
      rotationDeg: 0,
      widthMeters: 500,
      depthMeters: 100,
      gridStepMeters: 100,
      usableCellIds: ['cell-0-0', 'cell-4-0'],
      boxes: [{ id: 'mid-wall', xMin: 245, yMin: -200, zMin: 0, xMax: 255, yMax: 200, zMax: 400 }],
      rev: 1,
      updatedAtMs: ist(BASE_DATE, '06:00'),
    };
    const hourly = makeClearDayHourly();
    const res = dhoopShiftPlan({
      terrace: bigSplit,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '16:30'),
      timeZone: 'Asia/Kolkata',
      hourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '11:30'), endMs: ist(BASE_DATE, '14:00') }],
      minMoveGainHours: 0.25,
    });
    expect(res.usedShortcut).toBe(false);
    expect(res.state).toBe('ok');
    expect(res.move).toBeDefined();
    expect(res.move!.finishAtMs - res.move!.moveAtMs).toBe(1_200_000);
  });

  it('handles worker requests identically to dhoopShiftPlan', () => {
    const input = {
      terrace: terraceSmall,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '12:00'),
      timeZone: 'Asia/Kolkata',
      hourly: makeClearDayHourly(),
      helperSlots: [],
    };
    const resp = handleDhoopWorkerMessage({ id: 'req-1', input });
    expect(resp.id).toBe('req-1');
    expect(resp.error).toBeUndefined();
    expect(resp.result).toEqual(dhoopShiftPlan(input));
  });

  it('breaks ties on identical unshaded cells by lowest cellId', () => {
    const flatTerrace: Terrace = {
      ...terraceSmall,
      rotationDeg: 0,
      boxes: [],
    };
    const res = dhoopShiftPlan({
      terrace: flatTerrace,
      startMs: ist(BASE_DATE, '09:00'),
      endMs: ist(BASE_DATE, '12:00'),
      timeZone: 'Asia/Kolkata',
      hourly: makeClearDayHourly(),
      helperSlots: [{ startMs: ist(BASE_DATE, '09:00'), endMs: ist(BASE_DATE, '12:00') }],
    });
    expect(res.state).toBe('ok');
    expect(res.bestSingleCellId).toBe('cell-0-0');
    expect(res.move).toBeUndefined();
  });

  it('propagates cloud fallback fog-not-captured label and handles fog weather fixture', () => {
    const cloudHourly = makeClearDayHourly().map((h, i) => ({
      ...h,
      dniWm2: i === 10 ? null : h.dniWm2,
      cloudCoverPct: 20,
    }));
    const cloudRes = dhoopShiftPlan({
      terrace: terraceSmall,
      startMs: ist(BASE_DATE, '09:00'),
      endMs: ist(BASE_DATE, '13:00'),
      timeZone: 'Asia/Kolkata',
      hourly: cloudHourly,
      helperSlots: [],
    });
    expect(cloudRes.label.toLowerCase()).toContain('fog not captured');

    const fogRes = dhoopShiftPlan({
      terrace: terraceSmall,
      startMs: ist(BASE_DATE, '07:00'),
      endMs: ist(BASE_DATE, '10:00'),
      timeZone: 'Asia/Kolkata',
      hourly: weatherFog.hourly,
      helperSlots: [],
    });
    expect(['zero', 'no_useful_sun']).toContain(fogRes.state);
  });

  it('builds at most 400 usable cells even for very fine grids', () => {
    const hugeGrid: Terrace = {
      ...terraceSmall,
      widthMeters: 40,
      depthMeters: 40,
      gridStepMeters: 1,
      boxes: [],
    };
    const cells = buildDhoopCells(hugeGrid);
    expect(cells.length).toBe(400);
  });
});

describe('DhoopShift property test: shortcut === exhaustive on 300 generated terraces', () => {
  it('matches exhaustive search exactly including tie-breaks across 300 random terraces', () => {
    const rng = makeRng(20261220);
    const hourly = makeClearDayHourly();

    for (let trial = 0; trial < 300; trial++) {
      const widthMeters = 8 + Math.floor(rng() * 190); // max diagonal < 336m
      const depthMeters = 8 + Math.floor(rng() * 190);
      const gridStepMeters = Math.max(widthMeters / 4, depthMeters / 4, 4); // up to ~16 cells for fast 300-run test
      const boxCount = trial % 5 === 0 ? 0 : 1 + Math.floor(rng() * 3); // include empty terraces for tie-breaks!
      const boxes = [];
      for (let b = 0; b < boxCount; b++) {
        const x1 = rng() * widthMeters * 0.8;
        const y1 = rng() * depthMeters * 0.8;
        const bw = Math.max(1, rng() * widthMeters * 0.3);
        const bd = Math.max(1, rng() * depthMeters * 0.3);
        boxes.push({
          id: `b-${b}`,
          xMin: x1,
          yMin: y1,
          zMin: 0,
          xMax: Math.min(widthMeters, x1 + bw),
          yMax: Math.min(depthMeters, y1 + bd),
          zMax: 1 + rng() * 25,
        });
      }

      const terrace: Terrace = {
        terraceId: `rand-${trial}`,
        name: `Random Terrace ${trial}`,
        lat: BLR_LAT,
        lon: BLR_LON,
        rotationDeg: Math.floor(rng() * 360),
        widthMeters,
        depthMeters,
        gridStepMeters,
        boxes,
        rev: 1,
        updatedAtMs: ist(BASE_DATE, '06:00'),
      };

      // Exercise partial first and last intervals too!
      const startMin = 7 * 60 + Math.floor(rng() * 180);
      const durMin = 60 + Math.floor(rng() * 240);
      const startMs = ist(BASE_DATE, '00:00') + startMin * 60_000;
      const endMs = Math.min(ist(BASE_DATE, '17:55'), startMs + durMin * 60_000);

      const helperSlots =
        rng() < 0.15
          ? []
          : [
              {
                startMs: startMs + Math.floor(rng() * 30) * 60_000,
                endMs: endMs - Math.floor(rng() * 20) * 60_000,
              },
            ].filter((s) => s.endMs > s.startMs);

      const cmp = compareDhoopStrategies({
        terrace,
        startMs,
        endMs,
        timeZone: 'Asia/Kolkata',
        hourly,
        helperSlots,
        minMoveGainHours: 0, // force move comparison even on small gains & exact ties!
        usefulSunThresholdHours: 0,
      });

      expect(cmp.shortcutEligible).toBe(true);
      expect(cmp.shortcut).toEqual(cmp.exhaustive);
    }
  });
});
