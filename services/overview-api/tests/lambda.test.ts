import { describe, expect, it, vi } from 'vitest';
import { InMemoryDocumentStore } from '@winterwise/shared';
import { createOverviewLambdaHandler } from '../src/lambda';

const ENV = {
  TABLE_NAME: 'winterwise-dev',
  ALLOWED_ORIGIN: 'https://app.winterwise.example, http://localhost:5173',
  JWT_SECRET: 'lambda-factory-test-secret-at-least-32-chars',
};

describe('createOverviewLambdaHandler', () => {
  it('fails fast when JWT_SECRET is missing or shorter than 32 chars', () => {
    const store = new InMemoryDocumentStore();
    expect(() =>
      createOverviewLambdaHandler({ env: { ...ENV, JWT_SECRET: 'too-short' }, store }),
    ).toThrow(/JWT_SECRET/);
  });

  it('fetches Open-Meteo (forecast + pm2_5) once per coord pair, supports ?lat=&lon=, and ignores invalid coords', async () => {
    const store = new InMemoryDocumentStore();
    const seenCoords: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const u = new URL(String(input));
      seenCoords.push(`${u.hostname.includes('air-quality') ? 'aq' : 'fc'}:${u.searchParams.get('latitude')},${u.searchParams.get('longitude')}`);
      if (u.hostname.includes('air-quality')) {
        return new Response(JSON.stringify({ current: { pm2_5: 38 } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          current: { visibility: 900, cloud_cover: 20, precipitation_probability: 5, direct_normal_irradiance: 500 },
          hourly: {
            time: ['2026-12-20T03:00'],
            direct_normal_irradiance: [500],
            cloud_cover: [20],
            visibility: [900],
            precipitation_probability: [5],
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const handler = createOverviewLambdaHandler({
      env: ENV,
      store,
      fetchImpl: fetchMock,
      now: () => Date.parse('2026-12-20T03:10:00Z'),
    });

    const devRes = await handler({
      rawPath: '/v1/device',
      headers: { origin: 'https://app.winterwise.example' },
      requestContext: { http: { method: 'POST', sourceIp: '198.51.100.5' } },
    });
    expect(devRes.statusCode).toBe(201);
    expect(devRes.headers['access-control-allow-origin']).toBe('https://app.winterwise.example');
    const { accessToken } = JSON.parse(devRes.body);

    // 1. Custom ?lat=&lon= query params forwarded cleanly (forecast + air quality = 2 calls total)
    const ovRes = await handler({
      rawPath: '/v1/overview',
      rawQueryString: 'lat=28.6139&lon=77.2090',
      headers: { authorization: `Bearer ${accessToken}`, origin: 'http://localhost:5173' },
      requestContext: { http: { method: 'GET' } },
    });
    expect(ovRes.statusCode).toBe(200);
    expect(ovRes.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const ov = JSON.parse(ovRes.body);
    expect(ov.weather?.quality).toBe('full');
    expect(ov.weather?.pm25).toBe(38);
    expect(ov.weather?.lat).toBe(28.6139);
    expect(ov.weather?.lon).toBe(77.209);
    expect(ov.hourlyWeather).toHaveLength(1);
    expect(seenCoords.sort()).toEqual(['aq:28.6139,77.209', 'fc:28.6139,77.209']);

    // 2. Out-of-range ?lat=999 falls back cleanly to DEFAULT_LAT/DEFAULT_LON
    const fallbackRes = await handler({
      rawPath: '/v1/overview',
      rawQueryString: 'lat=999&lon=77.2',
      headers: { authorization: `Bearer ${accessToken}` },
      requestContext: { http: { method: 'GET' } },
    });
    expect(fallbackRes.statusCode).toBe(200);
    const fb = JSON.parse(fallbackRes.body);
    expect(fb.weather?.lat).toBe(12.9716);
    expect(fb.weather?.lon).toBe(77.5946);
  });
});
