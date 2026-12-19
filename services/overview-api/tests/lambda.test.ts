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

  it('fetches Open-Meteo only once per GET /v1/overview invocation and enforces comma-separated CORS', async () => {
    const store = new InMemoryDocumentStore();
    const fetchMock = vi.fn(
      async () =>
        new Response(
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
        ),
    ) as unknown as typeof fetch;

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

    const ovRes = await handler({
      rawPath: '/v1/overview',
      headers: { authorization: `Bearer ${accessToken}`, origin: 'http://localhost:5173' },
      requestContext: { http: { method: 'GET' } },
    });
    expect(ovRes.statusCode).toBe(200);
    expect(ovRes.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const ov = JSON.parse(ovRes.body);
    expect(ov.weather?.visibilityMetres).toBe(900);
    expect(ov.hourlyWeather).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

