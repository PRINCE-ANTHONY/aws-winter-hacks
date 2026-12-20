import { describe, expect, it, vi } from 'vitest';
import type { LegDef } from '@winterwise/contracts';
import { createGoogleRoutesBoundsFetcher, parseGoogleDurationMinutes } from '../src/routes-client';

const DRIVE_LEG: LegDef = {
  legId: 'drv-1',
  direction: 'outbound',
  order: 0,
  mode: 'car',
  source: 'road_drive',
  label: 'Drive leg',
  fromCoord: { lat: 12.9716, lon: 77.5946 },
  toCoord: { lat: 12.9352, lon: 77.6245 },
};

describe('createGoogleRoutesBoundsFetcher (spec §7.2, §11.5)', () => {
  it('parses Google duration strings strictly in seconds -> minutes', () => {
    expect(parseGoogleDurationMinutes('1200s')).toBe(20);
    expect(parseGoogleDurationMinutes('90.5s')).toBeCloseTo(90.5 / 60, 6);
    expect(parseGoogleDurationMinutes('invalid')).toBeNull();
    expect(parseGoogleDurationMinutes('-5s')).toBeNull();
  });

  it('requests ONLY routes.duration with OPTIMISTIC and PESSIMISTIC in parallel', async () => {
    const calls: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ headers, body });
      const duration = body.trafficModel === 'OPTIMISTIC' ? '1200s' : '2100s';
      return new Response(
        JSON.stringify({ routes: [{ duration, polyline: { encodedPolyline: 'should-be-ignored' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const fetcher = createGoogleRoutesBoundsFetcher({ apiKey: 'test-key', fetchImpl: mockFetch });
    const bounds = await fetcher(DRIVE_LEG, Date.parse('2026-12-20T02:30:00Z'));

    expect(bounds).toEqual({ m: 20, M: 35 });
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.headers['X-Goog-FieldMask']).toBe('routes.duration');
      expect(c.headers['X-Goog-Api-Key']).toBe('test-key');
      expect(c.body.routingPreference).toBe('TRAFFIC_AWARE_OPTIMAL');
    }
    expect(calls.map((c) => c.body.trafficModel).sort()).toEqual(['OPTIMISTIC', 'PESSIMISTIC']);
    // Only { m, M } returned — zero polyline or raw Google payload leakage
    expect(Object.keys(bounds!).sort()).toEqual(['M', 'm']);
  });

  it('returns null on missing coords, HTTP error, or network failure', async () => {
    const mockFetch = vi.fn(async () => new Response('fail', { status: 500 })) as unknown as typeof fetch;
    const fetcher = createGoogleRoutesBoundsFetcher({ apiKey: 'test-key', fetchImpl: mockFetch });

    expect(await fetcher({ ...DRIVE_LEG, fromCoord: undefined }, 1_766_000_000_000)).toBeNull();
    expect(await fetcher(DRIVE_LEG, 1_766_000_000_000)).toBeNull();
  });
});
