import { describe, expect, it, vi } from 'vitest';
import type {
  ApiClient,
  CandidateResult,
  FogModeStatusResponse,
  Plan,
  Trip,
} from '@winterwise/contracts';
import { terraceLarge, terraceSmall, weatherClear, weatherFog } from '@winterwise/contracts/fixtures';
import {
  buildDhoopShiftView,
  buildFogBudgetView,
  buildFogModeView,
  buildSunSideView,
  commitFogBudgetChoice,
  confirmAndSwitch,
  createTerraceDraft,
  dhoopWindowFromTrip,
  escapeText,
  formatCandidateProbability,
  formatOutcomeMessage,
  modules,
  partitionAlternatives,
  saveTerraceDraft,
  submitManualReport,
  submitProgressCorrection,
  undoFogModeSwitch,
  updateTerraceBox,
  validateTerraceDraft,
} from '../src/index';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    owner: 'dev-owner-1',
    tripId: 'trip-abc',
    name: 'Morning Campus',
    timeZone: 'Asia/Kolkata',
    targetMs: ist(BASE_DATE, '09:30'),
    campusBufferMin: 10,
    marginMin: 5,
    usualCommuteMin: 35,
    expectedReturnMs: ist(BASE_DATE, '15:00'),
    terraceId: terraceSmall.terraceId,
    transfers: [],
    rev: 2,
    inputRevision: 3,
    structuralRev: 1,
    planRevision: 4,
    createdAtMs: ist(BASE_DATE, '06:00'),
    expireAt: ist('2026-12-27', '06:00'),
    outboundLegs: [
      {
        legId: 'walk-1',
        direction: 'outbound',
        order: 0,
        mode: 'walk',
        source: 'walk',
        label: 'Walk to stop',
        scheduledDurationMin: 5,
        headingDeg: 0,
        lengthMeters: 400,
      },
      {
        legId: 'bus-1',
        direction: 'outbound',
        order: 1,
        mode: 'bus',
        source: 'gtfs_bus',
        label: 'Campus Bus',
        scheduledDurationMin: 25,
        headingDeg: 0,
        lengthMeters: 6000,
      },
    ],
    returnLegs: [],
    ...overrides,
  };
}

function makePlan(overrides: Partial<Plan> = {}): Plan {
  return {
    tripId: 'trip-abc',
    inputRevision: 3,
    planRevision: 4,
    direction: 'outbound',
    dataTimeMs: ist(BASE_DATE, '08:00'),
    modelVersion: 'v3.7',
    chosenDepartureMs: ist(BASE_DATE, '08:40'),
    manualChoice: false,
    expectedReturnMs: ist(BASE_DATE, '15:00'),
    qualityLabel: 'full',
    w: 0,
    wQuality: 'full',
    seed: 'seed-1',
    legFetchTimesMs: { 'bus-1': ist(BASE_DATE, '08:00') },
    converged: true,
    approximate: false,
    tripDate: BASE_DATE,
    ...overrides,
  };
}

function makeMockApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    commitChoice: vi.fn().mockResolvedValue({ applied: true, plan: makePlan({ planRevision: 5 }) }),
    upsertTerrace: vi.fn().mockResolvedValue({ applied: true, id: terraceSmall.terraceId, revision: 2 }),
    deleteTerrace: vi.fn().mockResolvedValue({ deleted: true }),
    switchFogMode: vi.fn().mockResolvedValue({
      epoch: 1,
      planSwitch: {
        tripId: 'trip-abc',
        generation: 1,
        epoch: 1,
        previousEpoch: 0,
        stopIds: ['s1'],
        createdAtMs: ist(BASE_DATE, '08:45'),
      },
    }),
    undoFogMode: vi.fn().mockResolvedValue({ tripId: 'trip-abc', epoch: 2 }),
    reportLegDelay: vi.fn().mockResolvedValue({ applied: true, id: 'bus-1', revision: 1 }),
    updateProgress: vi.fn().mockResolvedValue({ applied: true, id: 'trip-abc', revision: 1 }),
    ...overrides,
  } as unknown as ApiClient;
}

describe('ModuleDescriptor export contract (CONTRACT §3)', () => {
  it('exports all four required modules with valid descriptors and Components', () => {
    expect(modules.map((m) => m.id)).toEqual(['fogbudget', 'sunside', 'dhoopshift', 'fogmode']);
    const api = makeMockApi();
    const trip = makeTrip();
    const plan = makePlan();
    for (const mod of modules) {
      expect(mod.title.length).toBeGreaterThan(0);
      expect(mod.icon.length).toBeGreaterThan(0);
      expect(typeof mod.Component).toBe('function');
      const rendered = mod.Component({
        trip,
        plan,
        weather: weatherClear.snapshot,
        api,
        now: () => ist(BASE_DATE, '08:00'),
      });
      expect(rendered).toBeTruthy();
    }
  });

  it('escapes HTML/script payloads safely (no raw HTML injection)', () => {
    expect(escapeText('<script>alert("x")</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
    );
  });
});

describe('FogBudget module UI rules (spec §7.2 & §9.1)', () => {
  it('applies band-vs-percentage rules for U/N <= 5% vs U/N > 5%', () => {
    const lowUnknown: CandidateResult = { departureMs: ist(BASE_DATE, '08:00'), H: 94, U: 4, N: 100, L: 0.94, B: 0.98 };
    const lowRes = formatCandidateProbability(lowUnknown);
    expect(lowRes.mode).toBe('percent');
    expect(lowRes.display).toBe('95%');
    expect(lowRes.note).toContain('4%');
    expect(lowRes.note).toContain('beyond timetable coverage');

    const highUnknown: CandidateResult = { departureMs: ist(BASE_DATE, '08:00'), H: 85, U: 10, N: 100, L: 0.85, B: 0.95 };
    const highRes = formatCandidateProbability(highUnknown);
    expect(highRes.mode).toBe('band');
    expect(highRes.display).toBe('85–95%');
    expect(highRes.note).toContain('lower bound');
  });

  it('formats distinct messages for all 8 outcomes', () => {
    const outcomes = [
      'OK',
      'LEAVE_NOW',
      'MARGIN_UNMET',
      'TARGET_UNMET',
      'INDETERMINATE',
      'NO_SERVICE',
      'NO_DATA',
      'EMPTY_WINDOW',
    ] as const;
    const seen = new Set<string>();
    for (const outcome of outcomes) {
      const msg = formatOutcomeMessage({
        outcome,
        threshold: 0.95,
        chosenDepartureMs: ist(BASE_DATE, '08:40'),
        leaveBy: { '0.5': ist(BASE_DATE, '08:50'), '0.8': ist(BASE_DATE, '08:45'), '0.95': ist(BASE_DATE, '08:40') },
        candidates: [{ departureMs: ist(BASE_DATE, '08:40'), H: 90, U: 0, N: 100, L: 0.9, B: 0.9 }],
        windowMs: [ist(BASE_DATE, '08:00'), ist(BASE_DATE, '09:20')],
        label: 'test',
      }, 'Asia/Kolkata');
      expect(msg.length).toBeGreaterThan(5);
      seen.add(msg);
    }
    expect(seen.size).toBe(8);
  });

  it('evaluates slider via core, labels local estimate, and warns > 30 min from pass fetch time', () => {
    const view = buildFogBudgetView({
      trip: makeTrip(),
      plan: makePlan({ legFetchTimesMs: { 'bus-1': ist(BASE_DATE, '08:00') } }),
      weather: weatherClear.snapshot,
      nowMs: ist(BASE_DATE, '08:00'),
      selectedDepartureMs: ist(BASE_DATE, '08:45'), // 45 min after fetch
      threshold: 0.95,
      timetables: [],
    });
    expect(view.estimateLabel.toLowerCase()).toContain('local estimate');
    expect(view.trafficModelWarning).toContain('traffic model is for');
    expect(view.trafficModelWarning).toContain('recalculate');
    expect(view.accessibility.role).toBe('region');
  });

  it('commits choice with expectedInputRevision, expectedPlanRevision, and in-memory signedScenario', async () => {
    const api = makeMockApi();
    const trip = makeTrip({ inputRevision: 3, planRevision: 4 });
    await commitFogBudgetChoice(api, trip, {
      clientMutationId: 'mut-choice-1',
      chosenDepartureMs: ist(BASE_DATE, '08:40'),
      signedScenario: 'sig-10min-scenario',
      manualChoice: false,
    });
    expect(api.commitChoice).toHaveBeenCalledWith('trip-abc', {
      clientMutationId: 'mut-choice-1',
      expectedInputRevision: 3,
      expectedPlanRevision: 4,
      chosenDepartureMs: ist(BASE_DATE, '08:40'),
      manualChoice: false,
      signedScenario: 'sig-10min-scenario',
      expectedReturnMs: trip.expectedReturnMs,
    });
  });
});

describe('SunSide module view (spec §10.2)', () => {
  it('recommends right side for morning northbound trip and labels local estimate', () => {
    const view = buildSunSideView({
      trip: makeTrip(),
      plan: makePlan({ chosenDepartureMs: ist(BASE_DATE, '08:15') }),
      hourly: weatherClear.hourly,
      preference: 'winter_warmth',
    });
    expect(view.estimateLabel.toLowerCase()).toContain('local estimate');
    expect(view.result.reason).toBe('ok');
    expect(view.result.side).toBe('right');
  });
});

describe('Terrace editor & DhoopShift module view (spec §6.5 & §10.3)', () => {
  it('validates terrace drafts, edits boxes, and calls upsertTerrace via ApiClient', async () => {
    const draft = createTerraceDraft(terraceSmall);
    expect(validateTerraceDraft(draft).valid).toBe(true);

    const invalid = { ...draft, widthMeters: -5, rotationDeg: 400 };
    expect(validateTerraceDraft(invalid).valid).toBe(false);
    expect(validateTerraceDraft(invalid).errors.length).toBeGreaterThanOrEqual(2);

    const edited = updateTerraceBox(draft, {
      id: 'new-tank',
      xMin: 1,
      yMin: 1,
      zMin: 0,
      xMax: 2,
      yMax: 2,
      zMax: 3,
    });
    expect(edited.boxes.some((b) => b.id === 'new-tank')).toBe(true);

    const api = makeMockApi();
    await saveTerraceDraft(api, edited, 'mut-terrace-1', terraceSmall.rev);
    expect(api.upsertTerrace).toHaveBeenCalledTimes(1);
  });

  it('suppresses move advice for duplicated trip with no fresh choice and flags worker mode on large terrace', () => {
    const dupTrip = makeTrip({ expectedReturnMs: ist(BASE_DATE, '14:00') });
    const win = dhoopWindowFromTrip(dupTrip, undefined, {
      suggestedWindowMs: [ist(BASE_DATE, '08:40'), ist(BASE_DATE, '14:00')],
    });
    expect(win.isSuggestionOnly).toBe(true);

    const dupView = buildDhoopShiftView({
      trip: dupTrip,
      plan: undefined,
      terrace: terraceSmall,
      hourly: weatherClear.hourly,
      helperSlots: [{ startMs: ist(BASE_DATE, '08:40'), endMs: ist(BASE_DATE, '14:00') }],
      suggestedWindowMs: [ist(BASE_DATE, '08:40'), ist(BASE_DATE, '14:00')],
    });
    expect(dupView.estimateLabel.toLowerCase()).toContain('local estimate');
    expect(dupView.isEditableSuggestion).toBe(true);
    expect(dupView.result.move).toBeUndefined();

    const largeView = buildDhoopShiftView({
      trip: makeTrip({ expectedReturnMs: ist(BASE_DATE, '10:00') }),
      plan: makePlan({ chosenDepartureMs: ist(BASE_DATE, '08:00') }),
      terrace: terraceLarge,
      hourly: weatherFog.hourly,
      helperSlots: [],
    });
    expect(largeView.requiresWorker).toBe(true);
  });
});

describe('Fog Mode module UI rules (spec §8.3 & §8.5)', () => {
  const baseStatus: FogModeStatusResponse = {
    tripId: 'trip-abc',
    active: true,
    state: 'ACTIVE',
    generation: 1,
    epoch: 0,
    band: 'Tight',
    pRounded5: 75,
    bandOnly: false,
    sourceLabel: 'official live',
    dataAgeMin: 1,
    heartbeatAtMs: ist(BASE_DATE, '08:45'),
    stopReason: null,
    progress: null,
    tracks: [],
    alternatives: [
      { id: 'alt-1', label: 'Metro Purple', source: 'gtfs_static', pOnTime: 0.9, qualifies: true, late: false, googleOnly: false, stopIds: ['s1'] },
      { id: 'alt-2', label: 'Bus 500C', source: 'fallback', pOnTime: 0.8, qualifies: true, late: false, googleOnly: false, stopIds: ['s2'] },
      { id: 'alt-3', label: 'Google Transit', source: 'google_transit', pOnTime: 0.85, qualifies: true, late: false, googleOnly: true, stopIds: ['s3'] },
      { id: 'alt-4', label: 'Bus 400', source: 'gtfs_static', pOnTime: 0.72, qualifies: true, late: false, googleOnly: false, stopIds: ['s4'] },
      { id: 'alt-late', label: 'Late Express', source: 'gtfs_static', pOnTime: 0.4, qualifies: false, late: true, googleOnly: false, stopIds: ['s5'] },
    ],
    alternativesStatus: 'ok',
  };

  it('enforces band-only display rule and never shows percentage when bandOnly is true', () => {
    const view = buildFogModeView({
      ...baseStatus,
      bandOnly: true,
      pRounded5: 75, // must be suppressed in display!
      sourceLabel: 'schedule only (assumed progress)',
      stopReason: null,
    });
    expect(view.displayProbability).toBe('Tight');
    expect(view.showPercentage).toBe(false);
    expect(view.allowPushBannerOnly).toBe(true);
  });

  it('partitions alternatives: max 3 qualifying, never padded, late separate, googleOnly labelled open in Maps', () => {
    const part = partitionAlternatives(baseStatus.alternatives, 'ok');
    expect(part.qualifying).toHaveLength(3);
    expect(part.late).toHaveLength(1);
    expect(part.qualifying.find((a) => a.id === 'alt-3')?.actionLabel).toBe('open in Maps');

    const empty = partitionAlternatives([], 'no_matches');
    expect(empty.qualifying).toHaveLength(0);
    expect(empty.statusLabel).toContain('No matching alternatives');

    const failed = partitionAlternatives([], 'provider_failure');
    expect(failed.statusLabel.toLowerCase()).toContain('provider unavailable');
  });

  it('requires explicit confirmation for switch and supports undo, manual report, and progress correction', async () => {
    const api = makeMockApi();
    const alt = baseStatus.alternatives[0];

    await expect(confirmAndSwitch(api, 'trip-abc', alt, false)).rejects.toThrow(/confirm/i);
    await confirmAndSwitch(api, 'trip-abc', alt, true);
    expect(api.switchFogMode).toHaveBeenCalledWith('trip-abc', {
      alternativeId: 'alt-1',
      stopIds: ['s1'],
      confirmed: true,
    });

    await undoFogModeSwitch(api, 'trip-abc');
    expect(api.undoFogMode).toHaveBeenCalledWith('trip-abc');

    await submitManualReport(api, 'trip-abc', 'bus-1', {
      clientMutationId: 'mut-rep-1',
      baseRev: 0,
      eventTimeMs: ist(BASE_DATE, '08:45'),
      reportedLateMin: 10,
      note: 'Stuck at Silk Board',
    });
    expect(api.reportLegDelay).toHaveBeenCalledTimes(1);

    await submitProgressCorrection(api, 'trip-abc', {
      clientMutationId: 'mut-prog-1',
      baseRev: 0,
      legId: 'bus-1',
      eventTimeMs: ist(BASE_DATE, '08:46'),
      elapsedMin: 12,
      source: 'manual',
    });
    expect(api.updateProgress).toHaveBeenCalledTimes(1);
  });

  it('shows visible stopReason when tracking stopped unexpectedly', () => {
    const stopped = buildFogModeView({
      ...baseStatus,
      active: false,
      state: 'STOPPED',
      stopReason: 'tracking stopped: trip changed or deleted',
    });
    expect(stopped.stopBanner).toBe('tracking stopped: trip changed or deleted');
  });
});
