import { describe, expect, it } from 'vitest';
import {
  HourlyWeatherSchema,
  TerraceSchema,
  type ApiClient,
  type Plan,
  type Trip,
} from '@winterwise/contracts';
import { weatherClear } from '@winterwise/contracts/fixtures';
import { dhoopShiftPlan, sunFactorSeries } from '@winterwise/core';
import {
  bengaluruClearDayHourly,
  bengaluruCloudFallbackHourly,
  bengaluruDenseFogHourly,
  bengaluruSunriseEdgeHourly,
  terracePhoneBenchmark400,
  terraceRotatedSplit,
} from '../../../fixtures/sun';
import { buildFogModeView, modules, type ModuleViewDescriptor } from '../src/index';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';

function makeTrip(name = 'Morning Campus'): Trip {
  return {
    owner: 'dev-h-test',
    tripId: 'trip-h-1',
    name,
    timeZone: 'Asia/Kolkata',
    targetMs: ist(BASE_DATE, '09:30'),
    campusBufferMin: 10,
    marginMin: 5,
    usualCommuteMin: 30,
    expectedReturnMs: ist(BASE_DATE, '15:00'),
    transfers: [],
    rev: 1,
    inputRevision: 1,
    structuralRev: 0,
    planRevision: 1,
    createdAtMs: ist(BASE_DATE, '06:00'),
    expireAt: ist('2026-12-27', '06:00'),
    outboundLegs: [
      {
        legId: 'bus-1',
        direction: 'outbound',
        order: 0,
        mode: 'bus',
        source: 'gtfs_bus',
        label: 'Campus Bus',
        scheduledDurationMin: 20,
        headingDeg: 0,
        lengthMeters: 5000,
      },
    ],
    returnLegs: [],
  };
}

const samplePlan: Plan = {
  tripId: 'trip-h-1',
  inputRevision: 1,
  planRevision: 1,
  direction: 'outbound',
  dataTimeMs: ist(BASE_DATE, '08:00'),
  modelVersion: 'v3.7',
  chosenDepartureMs: ist(BASE_DATE, '08:30'),
  manualChoice: false,
  expectedReturnMs: ist(BASE_DATE, '15:00'),
  qualityLabel: 'full',
  w: 0,
  wQuality: 'full',
  seed: 'seed-h-bench',
  legFetchTimesMs: {},
  converged: true,
  approximate: false,
  tripDate: BASE_DATE,
};

describe('C4-C5 accessibility, mobile layout & local estimate wording', () => {
  it('provides ARIA metadata, keyboard hints, >=44px touch targets, and mobile stack layout on every module', () => {
    const trip = makeTrip();
    const api = {} as ApiClient;

    for (const mod of modules) {
      const view = mod.Component({
        trip,
        plan: samplePlan,
        weather: weatherClear.snapshot,
        api,
        now: () => ist(BASE_DATE, '08:00'),
      }) as ModuleViewDescriptor;

      expect(view.accessibility.ariaLabel.length).toBeGreaterThan(5);
      expect(view.accessibility.ariaLive).toBeDefined();
      expect(view.accessibility.keyboardHint).toBeTruthy();
      expect(view.accessibility.mobileTouchTargetPx).toBeGreaterThanOrEqual(44);
      expect(view.html).toContain('data-min-target-px="44"');
      expect(view.html).toContain('data-mobile-layout="stack"');
      expect(view.html).toContain('data-keyboard-hint=');
      expect(view.html).toContain('aria-live=');

      // Spec §9.1: browser-evaluated modules must explicitly say "local estimate".
      if (mod.id === 'fogmode') {
        expect(view.estimateLabel.toLowerCase()).toContain('server');
      } else {
        expect(view.estimateLabel.toLowerCase()).toContain('local estimate');
      }
    }
  });

  it('escapes XSS payloads in trip names and Fog Mode stop/source fields', () => {
    const xssTrip = makeTrip('<img src=x onerror="alert(1)">');
    const api = {} as ApiClient;
    for (const mod of modules) {
      const view = mod.Component({
        trip: xssTrip,
        plan: samplePlan,
        weather: weatherClear.snapshot,
        api,
        now: () => ist(BASE_DATE, '08:00'),
      }) as ModuleViewDescriptor;
      expect(view.html).not.toContain('<img');
      expect(view.html).not.toContain('onerror="alert(1)"');
    }

    const fogView = buildFogModeView({
      tripId: 'trip-h-1',
      active: false,
      state: 'STOPPED',
      generation: 1,
      epoch: 0,
      band: 'At risk',
      pRounded5: null,
      bandOnly: true,
      sourceLabel: '<script>evil()</script>',
      dataAgeMin: 2,
      heartbeatAtMs: ist(BASE_DATE, '08:00'),
      stopReason: 'stopped: <b>hack</b>',
      progress: null,
      tracks: [],
      alternatives: [],
      alternativesStatus: 'no_matches',
    });
    expect(fogView.html).not.toContain('<script>');
    expect(fogView.html).not.toContain('<b>hack</b>');
    expect(fogView.html).toContain('&lt;script&gt;evil()&lt;/script&gt;');
  });
});

describe('C4-C5 fixtures/sun schema validity & exhaustive DhoopShift benchmark', () => {
  it('validates all H-owned synthetic solar and terrace fixtures against contract Zod schemas', () => {
    for (const series of [
      bengaluruClearDayHourly,
      bengaluruDenseFogHourly,
      bengaluruSunriseEdgeHourly,
      bengaluruCloudFallbackHourly,
    ]) {
      for (const h of series) {
        expect(HourlyWeatherSchema.safeParse(h).success).toBe(true);
      }
    }
    expect(TerraceSchema.safeParse(terraceRotatedSplit).success).toBe(true);
    expect(TerraceSchema.safeParse(terracePhoneBenchmark400).success).toBe(true);

    expect(sunFactorSeries(bengaluruCloudFallbackHourly, 12.9716, 77.5946).source).toBe('cloud_fallback');
    expect(sunFactorSeries(bengaluruDenseFogHourly, 12.9716, 77.5946).source).toBe('beam_ratio');
  });

  it('runs 400-cell exhaustive DhoopShift (44 move starts ≈ 7.0M pair checks) cleanly and fast', () => {
    // 44 ten-minute move starts across [08:00, 15:20] on a 400-cell 400x400m terrace (diag 565.7m > 336m).
    const t0 = performance.now();
    const res = dhoopShiftPlan({
      terrace: terracePhoneBenchmark400,
      startMs: ist(BASE_DATE, '08:00'),
      endMs: ist(BASE_DATE, '16:00'),
      timeZone: 'Asia/Kolkata',
      hourly: bengaluruClearDayHourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '08:00'), endMs: ist(BASE_DATE, '15:20') }],
      minMoveGainHours: 0.25,
    });
    const elapsedMs = performance.now() - t0;

    expect(res.usedShortcut).toBe(false);
    expect(res.state).toBe('ok');
    expect(res.bestSingleMicroHours).toBeGreaterThan(0);
    // Host-runtime regression guard (real phone-class profiling remains in C6).
    expect(elapsedMs).toBeLessThan(15_000);
    console.info(`[DhoopShift benchmark] 400 cells, 44 starts (~7.0M pairs), host elapsed: ${elapsedMs.toFixed(1)} ms`);
  });
});
