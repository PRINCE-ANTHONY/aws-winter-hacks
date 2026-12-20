import { describe, expect, it, vi } from 'vitest';
import { HourlyWeatherSchema, WeatherSnapshotSchema } from '@winterwise/contracts';
import { fetchOpenMeteoWeather } from '../src/weather';

describe('fetchOpenMeteoWeather (spec §10.1, §12; Z live-test handoff)', () => {
  it('fetches forecast + air-quality pm2_5 in parallel and reports quality="full" when both succeed', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const u = new URL(String(input));
      requestedUrls.push(u.hostname + u.pathname);
      expect(u.searchParams.get('latitude')).toBe('12.9716');
      expect(u.searchParams.get('longitude')).toBe('77.5946');
      if (u.hostname.includes('air-quality')) {
        expect(u.searchParams.get('current')).toBe('pm2_5');
        return new Response(JSON.stringify({ current: { pm2_5: 42.5 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(u.searchParams.get('timezone')).toBe('UTC');
      return new Response(
        JSON.stringify({
          current: {
            visibility: 850,
            cloud_cover: 40,
            precipitation_probability: 10,
            direct_normal_irradiance: 320,
          },
          hourly: {
            time: ['2026-12-20T03:00', '2026-12-20T04:00'],
            direct_normal_irradiance: [450, null],
            cloud_cover: [15, 60],
            visibility: [1200, 700],
            precipitation_probability: [0, 20],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const nowMs = Date.parse('2026-12-20T03:15:00Z');
    const result = await fetchOpenMeteoWeather({
      lat: 12.9716,
      lon: 77.5946,
      nowMs,
      fetchImpl: mockFetch,
    });

    expect(requestedUrls.sort()).toEqual([
      'air-quality-api.open-meteo.com/v1/air-quality',
      'api.open-meteo.com/v1/forecast',
    ]);
    expect(result.snapshot).not.toBeNull();
    const snap = WeatherSnapshotSchema.parse(result.snapshot);
    expect(snap.quality).toBe('full');
    expect(snap.pm25).toBe(42.5);
    expect(snap.visibilityMetres).toBe(850);
    expect(snap.dniWm2).toBe(320);

    expect(result.hourly).toHaveLength(2);
    const h0 = HourlyWeatherSchema.parse(result.hourly![0]);
    const h1 = HourlyWeatherSchema.parse(result.hourly![1]);
    expect(h0.timeMs).toBe(Date.parse('2026-12-20T03:00:00Z'));
    expect(h0.dniWm2).toBe(450);
    expect(h1.dniWm2).toBeNull();
  });

  it('degrades gracefully to quality="partial" (pm25: null) when only air-quality fails', async () => {
    const partialFetch = vi.fn(async (input: string | URL | Request) => {
      const u = new URL(String(input));
      if (u.hostname.includes('air-quality')) {
        return new Response('unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          current: { visibility: 900, cloud_cover: 20, precipitation_probability: 5, direct_normal_irradiance: 300 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await fetchOpenMeteoWeather({ lat: 12.97, lon: 77.59, fetchImpl: partialFetch });
    expect(result.snapshot?.quality).toBe('partial');
    expect(result.snapshot?.pm25).toBeNull();
    expect(result.snapshot?.visibilityMetres).toBe(900);
  });

  it('returns { snapshot: null, hourly: undefined } on forecast HTTP error or network failure', async () => {
    const httpErr = vi.fn(async () => new Response('boom', { status: 503 })) as unknown as typeof fetch;
    expect(await fetchOpenMeteoWeather({ lat: 12.97, lon: 77.59, fetchImpl: httpErr })).toEqual({
      snapshot: null,
      hourly: undefined,
    });

    const netErr = vi.fn(async () => {
      throw new Error('timeout');
    }) as unknown as typeof fetch;
    expect(await fetchOpenMeteoWeather({ lat: 12.97, lon: 77.59, fetchImpl: netErr })).toEqual({
      snapshot: null,
      hourly: undefined,
    });
  });
});
