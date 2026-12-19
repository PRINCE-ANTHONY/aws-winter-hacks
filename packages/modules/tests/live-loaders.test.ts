import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, FogModeStatusResponse, Plan, Trip } from '@winterwise/contracts';
import { terraceSmall, weatherClear } from '@winterwise/contracts/fixtures';
import {
  DhoopShiftModule,
  loadDhoopShiftView,
  loadFogModeView,
  loadSunSideView,
  SunSideModule,
} from '../src/index';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    owner: 'dev-h-test',
    tripId: 'trip-live-1',
    name: 'Morning Campus',
    timeZone: 'Asia/Kolkata',
    targetMs: ist(BASE_DATE, '09:30'),
    campusBufferMin: 10,
    marginMin: 5,
    usualCommuteMin: 30,
    expectedReturnMs: ist(BASE_DATE, '10:00'),
    terraceId: terraceSmall.terraceId,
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
    ...overrides,
  };
}

const samplePlan: Plan = {
  tripId: 'trip-live-1',
  inputRevision: 1,
  planRevision: 1,
  direction: 'outbound',
  dataTimeMs: ist(BASE_DATE, '08:00'),
  modelVersion: 'v3.7',
  chosenDepartureMs: ist(BASE_DATE, '08:00'),
  manualChoice: false,
  expectedReturnMs: ist(BASE_DATE, '10:00'),
  qualityLabel: 'full',
  w: 0,
  wQuality: 'full',
  seed: 'seed-live',
  legFetchTimesMs: {},
  converged: true,
  approximate: false,
  tripDate: BASE_DATE,
};

const activeStatus: FogModeStatusResponse = {
  tripId: 'trip-live-1',
  active: true,
  state: 'ACTIVE',
  generation: 1,
  epoch: 0,
  band: 'On track',
  pRounded5: 90,
  bandOnly: false,
  sourceLabel: 'official live',
  dataAgeMin: 1,
  heartbeatAtMs: ist(BASE_DATE, '08:05'),
  stopReason: null,
  progress: null,
  tracks: [],
  alternatives: [],
  alternativesStatus: 'ok',
};

describe('Live loaders for A REQ-3-to-H', () => {
  it('loadFogModeView fetches GET /v1/fogmode/{id}/status and fails closed without leaking errors', async () => {
    const getFogModeStatus = vi.fn().mockResolvedValue(activeStatus);
    const api = { getFogModeStatus } as unknown as ApiClient;
    const view = await loadFogModeView({
      trip: makeTrip(),
      plan: samplePlan,
      weather: weatherClear.snapshot,
      api,
      now: () => ist(BASE_DATE, '08:05'),
    });
    expect(getFogModeStatus).toHaveBeenCalledWith('trip-live-1');
    expect(view.showPercentage).toBe(true);
    expect(view.displayProbability).toContain('90%');

    const failApi = {
      getFogModeStatus: vi.fn().mockRejectedValue(new Error('secret stack detail')),
    } as unknown as ApiClient;
    const fallback = await loadFogModeView({
      trip: makeTrip(),
      plan: samplePlan,
      weather: weatherClear.snapshot,
      api: failApi,
      now: () => ist(BASE_DATE, '08:05'),
    });
    expect(fallback.allowPushBannerOnly).toBe(true);
    expect(fallback.showPercentage).toBe(false);
    expect(fallback.html).not.toContain('secret stack detail');
    expect(fallback.state.status.alternativesStatus).toBe('provider_failure');
  });

  it('loadDhoopShiftView matches trip.terraceId from listTerraces and never fabricates missing hourly weather', async () => {
    const listTerraces = vi.fn().mockResolvedValue({ items: [terraceSmall] });
    const api = { listTerraces } as unknown as ApiClient;

    const noHourly = await loadDhoopShiftView({
      trip: makeTrip(),
      plan: samplePlan,
      weather: weatherClear.snapshot,
      api,
      now: () => ist(BASE_DATE, '08:00'),
    });
    expect(listTerraces).toHaveBeenCalledTimes(1);
    expect(noHourly.result.state).toBe('unknown');
    expect(noHourly.warnings.some((w) => w.includes('hourly weather series missing'))).toBe(true);

    const withHourly = await loadDhoopShiftView(
      {
        trip: makeTrip(),
        plan: samplePlan,
        weather: weatherClear.snapshot,
        api,
        now: () => ist(BASE_DATE, '08:00'),
      },
      { hourly: weatherClear.hourly },
    );
    expect(withHourly.result.state).toBe('ok');
    expect(withHourly.result.bestSingleMicroHours).toBeGreaterThanOrEqual(500_000);
    expect(withHourly.result.usedShortcut).toBe(true);

    const unmatched = await loadDhoopShiftView(
      {
        trip: makeTrip({ terraceId: 'missing-id' }),
        plan: samplePlan,
        weather: weatherClear.snapshot,
        api,
        now: () => ist(BASE_DATE, '08:00'),
      },
      { hourly: weatherClear.hourly },
    );
    expect(unmatched.result.state).toBe('unavailable');
  });

  it('DhoopShiftModule sync fallback flags pending terrace load and missing hourly series', () => {
    const view = DhoopShiftModule({
      trip: makeTrip(),
      plan: samplePlan,
      weather: weatherClear.snapshot,
      api: {} as ApiClient,
      now: () => ist(BASE_DATE, '08:00'),
    });
    expect(view.warnings.some((w) => w.includes('loadDhoopShiftView'))).toBe(true);
    expect(view.warnings.some((w) => w.includes('overview.hourlyWeather'))).toBe(true);
  });

  it('CONTRACT 1.2.0: DhoopShiftModule & loadDhoopShiftView use props.hourly and props.terraces without extra round-trips', async () => {
    const listTerraces = vi.fn();
    const api = { listTerraces } as unknown as ApiClient;
    const props = {
      trip: makeTrip(),
      plan: samplePlan,
      weather: weatherClear.snapshot,
      hourly: weatherClear.hourly,
      terraces: [terraceSmall],
      api,
      now: () => ist(BASE_DATE, '08:00'),
    };
    const syncView = DhoopShiftModule(props);
    expect(syncView.result.state).toBe('ok');
    expect(syncView.result.usedShortcut).toBe(true);
    expect(syncView.warnings).toHaveLength(0);

    const asyncView = await loadDhoopShiftView(props);
    expect(asyncView.result.state).toBe('ok');
    expect(listTerraces).not.toHaveBeenCalled();
  });

  it('CONTRACT 1.2.0: SunSideModule prefers props.hourly when provided', () => {
    const view = SunSideModule({
      trip: makeTrip(),
      plan: samplePlan,
      weather: weatherClear.snapshot,
      hourly: weatherClear.hourly,
      api: {} as ApiClient,
      now: () => ist(BASE_DATE, '08:00'),
    });
    expect(view.result.reason).toBe('ok');
    expect(view.result.side).toBe('right');
  });

  it('loadSunSideView uses shared hourly series when provided', async () => {
    const view = await loadSunSideView(
      {
        trip: makeTrip(),
        plan: samplePlan,
        weather: weatherClear.snapshot,
        api: {} as ApiClient,
        now: () => ist(BASE_DATE, '08:00'),
      },
      { hourly: weatherClear.hourly, preference: 'winter_warmth' },
    );
    expect(view.result.reason).toBe('ok');
    expect(view.result.side).toBe('right');
  });
});
