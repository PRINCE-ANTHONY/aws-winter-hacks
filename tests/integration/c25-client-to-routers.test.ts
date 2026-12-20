import { describe, expect, it } from 'vitest';
import { createApiClient } from '@winterwise/contracts';
import { plan20000840, weatherClear, weatherFog } from '@winterwise/contracts/fixtures';
import { InMemoryDocumentStore } from '@winterwise/shared';
import { routeOverviewHttp } from '@winterwise/overview-api';
import { routeTripsHttp } from '@winterwise/route-api';
import { InMemoryScheduler, handleInternalOp, handleTrackerEvent } from '../../services/tracker-api/src/index';

const AUTH_CFG = {
  secret: 'c25-client-router-secret-at-least-32-bytes-long',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};
const ORIGINS = ['http://localhost:5174'];

/**
 * End-to-end test plugging @winterwise/contracts createApiClient directly into
 * P's overview-api + route-api HTTP API v2 routers and Z's tracker-api handleTrackerEvent
 * over one shared InMemoryDocumentStore (zero MSW mocks).
 */
describe('C25 full-stack wiring: createApiClient -> overview-api + route-api + tracker-api HTTP v2 routers', () => {
  it('completes device, overview (1.2.0), trip, plan/choice, Fog Mode, and deletion through createApiClient', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    let clockMs = plan20000840.nowMs;
    let accessToken: string | null = null;

    const trackerDeps = {
      store,
      auth: AUTH_CFG,
      serverKey: AUTH_CFG.secret,
      scheduler,
      tripScheduleGroup: 'winterwise-trips-dev',
      tickTargetArn: 'arn:aws:lambda:ap-south-1:123456789012:function:winterwise-tracker-tick-dev',
      allowedOrigins: ORIGINS,
      nowMs: () => clockMs,
    };

    const dispatchFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? 'GET').toUpperCase();
      const rawHeaders = new Headers(init?.headers);
      const headers: Record<string, string | undefined> = { origin: 'http://localhost:5174' };
      rawHeaders.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      const body = typeof init?.body === 'string' ? init.body : undefined;
      const rawPath = url.pathname;
      const rawQueryString = url.search.startsWith('?') ? url.search.slice(1) : '';

      let res;
      if (
        rawPath.startsWith('/v1/fogmode/') ||
        rawPath.startsWith('/v1/push') ||
        rawPath.endsWith('/progress') ||
        rawPath.includes('/report')
      ) {
        res = (await handleTrackerEvent(
          { rawPath, headers, body, requestContext: { http: { method } } },
          trackerDeps,
        )) as { statusCode: number; headers: Record<string, string>; body: string };
      } else if (rawPath.startsWith('/v1/trips') || rawPath === '/v1/fogbudget/plan') {
        res = await routeTripsHttp(
          { rawPath, headers, body, requestContext: { http: { method } } },
          {
            store,
            auth: AUTH_CFG,
            allowedOrigins: ORIGINS,
            now: () => clockMs,
            invokeTrackerEraseTrip: async (deviceId, tripId) => {
              await handleInternalOp(trackerDeps, { internal: true, op: 'eraseTrip', deviceId, tripId });
            },
          },
        );
      } else {
        res = await routeOverviewHttp(
          {
            rawPath,
            rawQueryString,
            headers,
            body,
            requestContext: { http: { method, sourceIp: '203.0.113.25' } },
          },
          {
            store,
            auth: AUTH_CFG,
            allowedOrigins: ORIGINS,
            now: () => clockMs,
            getWeather: async () => ({ ...weatherClear.snapshot, fetchedAtMs: clockMs }),
            getHourlyWeather: async () => weatherClear.hourly,
          },
        );
      }

      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5174');
      return new Response(res.body, { status: res.statusCode, headers: res.headers });
    };

    const api = createApiClient({
      baseUrl: 'https://api.winterwise.local',
      getToken: () => accessToken,
      fetchImpl: dispatchFetch,
    });

    // 1. Device bootstrap
    const dev = await api.createDevice();
    accessToken = dev.accessToken;

    // 2. Overview returns CONTRACT 1.2.0 weather + hourlyWeather
    const ov0 = await api.getOverview();
    expect(ov0.weather?.quality).toBe('full');
    expect(ov0.hourlyWeather?.length).toBeGreaterThan(0);

    // 3. Create trip -> compute plan -> commit choice
    const { trip } = await api.createTrip({
      clientMutationId: 'c25-trip',
      name: 'Client-Router E2E',
      timeZone: 'Asia/Kolkata',
      targetMs: plan20000840.targetMs,
      campusBufferMin: 10,
      marginMin: 0,
      outboundLegs: plan20000840.legs,
      returnLegs: [],
      transfers: [],
    });

    const plan = await api.computePlan({
      tripId: trip.tripId,
      direction: 'outbound',
      threshold: 0.95,
      weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: clockMs },
    });

    const chosenDepartureMs = plan.chosenDepartureMs ?? clockMs + 3_600_000;
    const committed = await api.commitChoice(trip.tripId, {
      clientMutationId: 'c25-choice',
      expectedInputRevision: trip.inputRevision,
      expectedPlanRevision: trip.planRevision,
      chosenDepartureMs,
      manualChoice: plan.chosenDepartureMs === null,
      ...(plan.chosenDepartureMs !== null ? { signedScenario: plan.signedScenario } : {}),
    });
    expect(committed.plan.planRevision).toBe(1);

    // 4. Z's tracker-api HTTP v2 adapter: start -> status -> stop
    clockMs += 1000;
    const started = await api.startFogMode(trip.tripId, {
      expectedInputRevision: trip.inputRevision,
      expectedPlanRevision: committed.plan.planRevision,
    });
    expect(started.state).toBe('ACTIVE');

    const status = await api.getFogModeStatus(trip.tripId);
    expect(status.state).toBe('ACTIVE');

    const stopped = await api.stopFogMode(trip.tripId);
    expect(stopped.stopped).toBe(true);
    expect(stopped.tripId).toBe(trip.tripId);

    const statusAfterStop = await api.getFogModeStatus(trip.tripId);
    expect(statusAfterStop.state).not.toBe('ACTIVE');

    // 5. DELETE /v1/device sends Bearer token, revokes immediately, public GET /deletions works without token
    const receiptId = 'abcdef0123456789abcdef0123456789';
    const del = await api.deleteDevice({ receiptId });
    expect(del.status).toBe('deleting');

    accessToken = null;
    const delStatus = await api.getDeletionStatus(receiptId);
    expect(delStatus.receiptId).toBe(receiptId);
    expect(delStatus.status).toBe('deleting');
  });
});
