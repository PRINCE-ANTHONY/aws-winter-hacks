import { describe, expect, it } from 'vitest';
import {
  CONTRACT_VERSION,
  ComputePlanResponseSchema,
  DeleteDeviceRequestSchema,
  ErrorEnvelopeSchema,
  OverviewResponseSchema,
  PlanSchema,
  TerraceSchema,
  TrackItemSchema,
  TransferSchema,
  TripSchema,
  WeatherSnapshotSchema,
  createApiClient,
} from '../src/index';
import {
  lastServiceMissed,
  overtakingExpress,
  plan20000840,
  railDelay,
  terraceLarge,
  terraceSmall,
  trackerReplayMissedTransfer,
  trackerReplayStaleVehicle,
  weatherClear,
  weatherFog,
} from '../fixtures/index';

describe('contracts & shared fixtures (Cycle 0)', () => {
  it('exports semver CONTRACT_VERSION', () => {
    expect(CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('validates all shared fixtures against Zod schemas', () => {
    expect(TerraceSchema.parse(terraceSmall).widthMeters).toBe(12);
    expect(TerraceSchema.parse(terraceLarge).widthMeters).toBe(300);
    expect(WeatherSnapshotSchema.parse(weatherFog.snapshot).visibilityMetres).toBe(800);
    expect(WeatherSnapshotSchema.parse(weatherClear.snapshot).visibilityMetres).toBe(10000);
    expect(TrackItemSchema.parse(trackerReplayStaleVehicle.tracks[0]).live?.freshness).toBe('lost');
    expect(TrackItemSchema.parse(trackerReplayMissedTransfer.tracks[0]).live?.schedule).toBe('delayed');

    expect(overtakingExpress.legs).toHaveLength(2);
    expect(plan20000840.campusBufferMin).toBe(10);
    expect(railDelay.transfers).toHaveLength(1);
    expect(lastServiceMissed.timetables[0].departuresMs).toHaveLength(2);
  });

  it('rejects inconsistent transfer triples (spec 7.3)', () => {
    expect(() =>
      TransferSchema.parse({
        fromLegId: 'a',
        toLegId: 'b',
        minMin: 8,
        typMin: 5,
        maxMin: 10,
      }),
    ).toThrow();
  });

  it('validates DatedDepartures.arrivalsMs invariant and LiveTrackMap C2 optional fields (REQ-1)', () => {
    expect(overtakingExpress.timetables[0].arrivalsMs).toHaveLength(2);
    expect(() =>
      TrackItemSchema.parse({
        tripId: 't1',
        generation: 1,
        epoch: 0,
        legId: 'l1',
        live: {
          freshness: 'fresh',
          movement: 'moving',
          schedule: 'on_time',
          observedAtMs: 1000,
          scheduledDepartureMs: 2000,
          boardingCutoffMs: 1900,
          confirmedHoldUntilMs: 2100,
          headwayMin: 15,
          vehicleKnown: true,
          source: 'official_live',
        },
      }),
    ).not.toThrow();
  });

  it('validates DeleteDeviceRequest receiptId as 128-bit hex', () => {
    expect(DeleteDeviceRequestSchema.safeParse({ receiptId: 'a'.repeat(32) }).success).toBe(true);
    expect(DeleteDeviceRequestSchema.safeParse({ receiptId: 'short' }).success).toBe(false);
  });

  it('enforces Trip revisions and Plan schema without Google-persisted duration fields', () => {
    const trip = TripSchema.parse({
      owner: 'dev-1',
      tripId: 'abcdefghijklmnopqrstuvwxyz',
      name: 'Morning Campus',
      timeZone: 'Asia/Kolkata',
      targetMs: 1797736200000,
      campusBufferMin: 10,
      marginMin: 5,
      transfers: [],
      rev: 0,
      inputRevision: 0,
      structuralRev: 0,
      planRevision: 0,
      createdAtMs: 1797690000000,
      expireAt: 1798341000000,
      outboundLegs: [],
      returnLegs: [],
    });
    expect(trip.structuralRev).toBe(0);

    const plan = PlanSchema.parse({
      tripId: trip.tripId,
      inputRevision: 0,
      planRevision: 1,
      direction: 'outbound',
      dataTimeMs: 1797690000000,
      modelVersion: 'v3.7',
      qualityLabel: 'schedule_only',
      w: 0,
      wQuality: 'none',
      seed: 'seed-1',
      legFetchTimesMs: {},
    });
    expect(plan.planRevision).toBe(1);
    expect(Object.keys(plan)).not.toContain('ephemeralM');
    expect(Object.keys(plan)).not.toContain('polylines');
  });

  it('validates ErrorEnvelope and ComputePlanResponse', () => {
    const err = ErrorEnvelopeSchema.parse({
      error: { code: 'REPLAN_REQUIRED', message: 'Scenario expired' },
    });
    expect(err.error.code).toBe('REPLAN_REQUIRED');

    const res = ComputePlanResponseSchema.parse({
      tripId: 't1',
      inputRevision: 1,
      planRevision: 1,
      seed: 'seed',
      w: 0.2,
      wQuality: 'full',
      outcome: 'OK',
      threshold: 0.95,
      chosenDepartureMs: 1000,
      leaveBy: { '0.5': 1000, '0.8': 1000, '0.95': 1000 },
      windowMs: [0, 2000],
      label: 'stub',
      converged: true,
      approximate: false,
      legFetchTimesMs: {},
      signedScenario: 'sig.payload',
      scenarioExpiresAtMs: 600000,
    });
    expect(res.outcome).toBe('OK');

    const ov = OverviewResponseSchema.parse({
      selectedTripId: null,
      resolvedTrip: null,
      plan: null,
      isTracked: false,
      weather: weatherClear.snapshot,
      hourlyWeather: weatherClear.hourly,
      announcements: [],
      terraces: [],
      serverTimeMs: 1000,
    });
    expect(ov.hourlyWeather).toHaveLength(weatherClear.hourly.length);
  });

  it('createApiClient skips auth only on POST /device, POST /device/refresh, GET /deletions/* and sends Bearer on DELETE /device (A REQ-1)', async () => {
    const seen: Array<{ method: string; url: string; auth: string | null }> = [];
    const client = createApiClient({
      baseUrl: 'https://example.test',
      getToken: () => 'tok-123',
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        seen.push({ method: init?.method ?? 'GET', url: String(input), auth: headers.get('authorization') });
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      },
    });

    await client.createDevice();
    await client.refreshDevice({ accessToken: 'a', renewalCredential: 'b', newRenewalCredential: 'c'.repeat(20) });
    await client.getDeletionStatus('a'.repeat(32));
    await client.deleteDevice({ receiptId: 'a'.repeat(32) });
    await client.listTrips();

    expect(seen[0]).toEqual({ method: 'POST', url: 'https://example.test/v1/device', auth: null });
    expect(seen[1]).toEqual({ method: 'POST', url: 'https://example.test/v1/device/refresh', auth: null });
    expect(seen[2].auth).toBeNull();
    expect(seen[3]).toEqual({ method: 'DELETE', url: 'https://example.test/v1/device', auth: 'Bearer tok-123' });
    expect(seen[4]).toEqual({ method: 'GET', url: 'https://example.test/v1/trips', auth: 'Bearer tok-123' });
  });
});

