import { describe, expect, it } from 'vitest';
import { InMemoryDocumentStore, SK, devicePk, deriveTripId, signAccessToken } from '@winterwise/shared';
import { InMemoryScheduler, handleTrackerEvent, type TrackerApiDeps } from '../src/index';

const AUTH_CFG = {
  secret: 'tracker-handler-secret-at-least-32-bytes',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};
const SERVER_KEY = 'tracker-handler-server-key-32byt';
const BASE_TIME = Date.parse('2026-12-20T07:30:00+05:30');

describe('handleTrackerEvent HTTP v2 + internal invoke adapter (spec 5.2 & 12)', () => {
  it('handles strict CORS OPTIONS preflight, authenticated HTTP v2 requests, and rejects foreign origins', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deviceId = 'h'.repeat(32);
    const tripId = deriveTripId(SERVER_KEY, deviceId, 'h-trip');
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk(deviceId), sk: SK.PROFILE },
        itemType: 'PROFILE',
        item: { deviceId, status: 'active', tokenVersion: 1, expireAt: BASE_TIME + 86_400_000 },
      },
      {
        kind: 'put',
        key: { pk: devicePk(deviceId), sk: SK.tripPointer(tripId) },
        itemType: 'TRIP#',
        item: { tripId, expireAt: BASE_TIME + 86_400_000 },
      },
    ]);

    const deps: TrackerApiDeps = {
      store,
      auth: AUTH_CFG,
      serverKey: SERVER_KEY,
      scheduler,
      tripScheduleGroup: 'winterwise-trips-dev',
      tickTargetArn: 'arn:aws:lambda:ap-south-1:0:function:tick',
      allowedOrigins: ['https://app.winterwise.test'],
      nowMs: () => BASE_TIME,
    };

    const preflightAllowed = (await handleTrackerEvent(
      {
        rawPath: `/v1/fogmode/${tripId}/status`,
        headers: { Origin: 'https://app.winterwise.test' },
        requestContext: { http: { method: 'OPTIONS' } },
      },
      deps,
    )) as { statusCode: number; headers: Record<string, string> };
    expect(preflightAllowed.statusCode).toBe(204);
    expect(preflightAllowed.headers['access-control-allow-origin']).toBe('https://app.winterwise.test');

    const preflightDenied = (await handleTrackerEvent(
      {
        rawPath: `/v1/fogmode/${tripId}/status`,
        headers: { Origin: 'https://evil.example' },
        requestContext: { http: { method: 'OPTIONS' } },
      },
      deps,
    )) as { statusCode: number; headers: Record<string, string> };
    expect(preflightDenied.statusCode).toBe(204);
    expect(preflightDenied.headers['access-control-allow-origin']).toBeUndefined();

    const token = signAccessToken(AUTH_CFG, { deviceId, tokenVersion: 1, issuedAtMs: BASE_TIME });
    const statusRes = (await handleTrackerEvent(
      {
        rawPath: `/v1/fogmode/${tripId}/status`,
        headers: { Authorization: `Bearer ${token}`, origin: 'https://app.winterwise.test' },
        requestContext: { http: { method: 'GET' } },
      },
      deps,
    )) as { statusCode: number; headers: Record<string, string>; body: string };
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.headers['access-control-allow-origin']).toBe('https://app.winterwise.test');
    expect(JSON.parse(statusRes.body).active).toBe(false);
  });

  it('dispatches pure internal events and never treats mixed HTTP+internal payloads as privileged', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deps: TrackerApiDeps = {
      store,
      auth: AUTH_CFG,
      serverKey: SERVER_KEY,
      scheduler,
      tripScheduleGroup: 'winterwise-trips-dev',
      tickTargetArn: 'arn:aws:lambda:ap-south-1:0:function:tick',
      nowMs: () => BASE_TIME,
    };

    const internalRes = await handleTrackerEvent(
      { internal: true, op: 'reconcile', action: 'repair_slot', slotId: 1 },
      deps,
    );
    expect(internalRes).toEqual({ ok: true, action: 'repair_slot_noop' });

    const mixedRes = (await handleTrackerEvent(
      {
        internal: true,
        op: 'eraseDevice',
        deviceId: 'x',
        rawPath: '/v1/fogmode/t1/status',
        requestContext: { http: { method: 'POST' } },
      } as never,
      deps,
    )) as { statusCode: number };
    expect(mixedRes.statusCode).toBe(404);
  });
});
