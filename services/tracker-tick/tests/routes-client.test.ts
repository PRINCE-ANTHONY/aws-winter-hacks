import { describe, expect, it } from 'vitest';
import type { LegDef } from '@winterwise/contracts';
import { createTrackerGoogleRoutesFetcher, parseRoutesDurationMinutes } from '../src/index';

const DRIVE_LEG: LegDef = {
  legId: 'cab-1',
  direction: 'outbound',
  order: 0,
  mode: 'car',
  source: 'road_drive',
  label: 'Cab',
  fromPlaceId: 'place-a',
  toCoord: { lat: 12.97, lon: 77.59 },
};

const WALK_LEG: LegDef = {
  legId: 'walk-1',
  direction: 'outbound',
  order: 1,
  mode: 'walk',
  source: 'road_drive',
  label: 'Walk',
  fromPlaceId: 'place-b',
  toPlaceId: 'place-c',
};

const T0 = Date.parse('2026-12-20T08:00:00+05:30');

describe('createTrackerGoogleRoutesFetcher (spec 7.2, 9.1, 11.5)', () => {
  it('parses Google duration strings strictly', () => {
    expect(parseRoutesDurationMinutes('1200s')).toBe(20);
    expect(parseRoutesDurationMinutes('90.6s')).toBeCloseTo(1.51);
    expect(parseRoutesDurationMinutes('-5s')).toBeNull();
    expect(parseRoutesDurationMinutes('20m')).toBeNull();
    expect(parseRoutesDurationMinutes(undefined)).toBeNull();
  });

  it('requests ONLY routes.duration with OPTIMISTIC/PESSIMISTIC models and omits trafficModel for WALK', async () => {
    const calls: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ headers, body });
      const duration = body.trafficModel === 'PESSIMISTIC' ? '1800s' : '1200s';
      return new Response(
        JSON.stringify({ routes: [{ duration, polyline: { encodedPolyline: 'must-be-ignored' } }] }),
        { status: 200 },
      );
    };

    const fetcher = createTrackerGoogleRoutesFetcher({
      apiKey: 'test-key',
      resolveLeg: (id) => (id === 'cab-1' ? DRIVE_LEG : id === 'walk-1' ? WALK_LEG : undefined),
      fetchImpl,
      nowMs: () => T0,
    });

    const est = await fetcher.fetchRoadLeg('cab-1', T0 + 60_000);
    expect(est).toEqual({ mMin: 20, maxMin: 30, fetchedAtMs: T0 });
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.headers['X-Goog-FieldMask']).toBe('routes.duration');
      expect(c.body.routingPreference).toBe('TRAFFIC_AWARE_OPTIMAL');
    }
    expect(calls.map((c) => c.body.trafficModel).sort()).toEqual(['OPTIMISTIC', 'PESSIMISTIC']);

    calls.length = 0;
    const walkEst = await fetcher.fetchRoadLeg('walk-1', T0 + 60_000);
    expect(walkEst).toEqual({ mMin: 20, maxMin: 20, fetchedAtMs: T0 });
    expect(calls.every((c) => !('trafficModel' in c.body) && !('routingPreference' in c.body))).toBe(true);
  });

  it('rejects inverted bounds (M < m), missing legs/keys, HTTP errors, and network failures', async () => {
    const inverted = createTrackerGoogleRoutesFetcher({
      apiKey: 'test-key',
      resolveLeg: () => DRIVE_LEG,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { trafficModel?: string };
        return new Response(
          JSON.stringify({ routes: [{ duration: body.trafficModel === 'PESSIMISTIC' ? '600s' : '900s' }] }),
          { status: 200 },
        );
      },
    });
    expect(await inverted.fetchRoadLeg('cab-1', T0)).toBeNull();
    expect(
      await createTrackerGoogleRoutesFetcher({ apiKey: '', resolveLeg: () => DRIVE_LEG }).fetchRoadLeg('cab-1', T0),
    ).toBeNull();
    expect(
      await createTrackerGoogleRoutesFetcher({ apiKey: 'test-key', resolveLeg: () => undefined }).fetchRoadLeg(
        'missing',
        T0,
      ),
    ).toBeNull();
    expect(
      await createTrackerGoogleRoutesFetcher({
        apiKey: 'test-key',
        resolveLeg: () => DRIVE_LEG,
        fetchImpl: async () => new Response('boom', { status: 503 }),
      }).fetchRoadLeg('cab-1', T0),
    ).toBeNull();
    expect(
      await createTrackerGoogleRoutesFetcher({
        apiKey: 'test-key',
        resolveLeg: () => DRIVE_LEG,
        fetchImpl: async () => {
          throw new Error('offline');
        },
      }).fetchRoadLeg('cab-1', T0),
    ).toBeNull();
  });
});
