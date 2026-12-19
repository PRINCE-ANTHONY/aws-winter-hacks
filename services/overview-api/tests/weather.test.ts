import { describe, expect, it, vi } from 'vitest';
import { HourlyWeatherSchema, WeatherSnapshotSchema } from '@winterwise/contracts';
import { fetchOpenMeteoWeather } from '../src/weather';

describe('fetchOpenMeteoWeather (spec §10.1, §12)', () => {
  it('parses current scalars and UTC preceding-hour series and preserves null DNI honestly', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const u = new URL(String(input));
      expect(u.searchParams.get('timezone')).toBe('UTC');
      expect(u.searchParams.get('latitude')).toBe('12.9716');
      expect(u.searchParams.get('longitude')).toBe('77.5946');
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

    expect(result.snapshot).not.toBeNull();
    const snap = WeatherSnapshotSchema.parse(result.snapshot);
    expect(snap.quality).toBe('partial'); // pm25 comes from separate air-quality endpoint -> honest null
    expect(snap.pm25).toBeNull();
    expect(snap.visibilityMetres).toBe(850);
    expect(snap.dniWm2).toBe(320);

    expect(result.hourly).toHaveLength(2);
    const h0 = HourlyWeatherSchema.parse(result.hourly![0]);
    const h1 = HourlyWeatherSchema.parse(result.hourly![1]);
    expect(h0.timeMs).toBe(Date.parse('2026-12-20T03:00:00Z'));
    expect(h0.dniWm2).toBe(450);
    expect(h1.dniWm2).toBeNull();
  });

  it('returns { snapshot: null, hourly: undefined } on HTTP error or network failure', async () => {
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

