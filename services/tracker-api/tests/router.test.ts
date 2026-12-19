import { describe, expect, it } from 'vitest';
import {
  InMemoryDocumentStore,
  SK,
  devicePk,
  deriveTripId,
  signAccessToken,
  tripPk,
} from '@winterwise/shared';
import { InMemoryScheduler, routeTrackerRequest, type TrackerApiDeps } from '../src/index';

const AUTH_CFG = {
  secret: 'tracker-router-secret-at-least-32-bytes!',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};
const SERVER_KEY = 'tracker-router-server-key-32byte';
const BASE_TIME = Date.parse('2026-12-20T07:30:00+05:30');
const TARGET_TIME = Date.parse('2026-12-20T08:40:00+05:30');

describe('routeTrackerRequest HTTP dispatch (spec 5.2 & 12)', () => {
  it('routes all 9 tracker endpoints and refuses privileged internal paths with 404', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deviceId = 'r'.repeat(32);
    const tripId = deriveTripId(SERVER_KEY, deviceId, 'router-1');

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
        item: { tripId, expireAt: TARGET_TIME + 86_400_000 },
      },
      {
        kind: 'put',
        key: { pk: tripPk(deviceId, tripId), sk: SK.HEADER },
        itemType: 'HEADER',
        item: {
          tripId,
          owner: deviceId,
          targetMs: TARGET_TIME,
          campusBufferMin: 10,
          marginMin: 0,
          structuralRev: 0,
          inputRevision: 0,
          planRevision: 1,
          transfers: [],
          outboundLegs: [{ legId: 'w1', direction: 'outbound', order: 0, mode: 'walk', source: 'walk', label: 'w', scheduledDurationMin: 5 }],
        },
      },
      {
        kind: 'put',
        key: { pk: tripPk(deviceId, tripId), sk: SK.PLAN },
        itemType: 'PLAN',
        item: {
          tripId,
          inputRevision: 0,
          planRevision: 1,
          direction: 'outbound',
          dataTimeMs: BASE_TIME,
          modelVersion: 'v3.7',
          chosenDepartureMs: BASE_TIME + 60_000,
          qualityLabel: 'schedule_only',
          w: 0,
          wQuality: 'none',
          seed: 'router-seed',
          timetables: [],
        },
      },
    ]);

    const auth = `Bearer ${signAccessToken(AUTH_CFG, { deviceId, tokenVersion: 1, issuedAtMs: BASE_TIME })}`;
    const deps: TrackerApiDeps = {
      store,
      auth: AUTH_CFG,
      serverKey: SERVER_KEY,
      scheduler,
      tripScheduleGroup: 'winterwise-trips-dev',
      tickTargetArn: 'arn:aws:lambda:ap-south-1:0:function:tick',
      nowMs: () => BASE_TIME,
    };

    expect((await routeTrackerRequest(deps, { method: 'POST', path: `/v1/fogmode/${tripId}/start`, authorization: auth, rawBody: JSON.stringify({ expectedInputRevision: 0, expectedPlanRevision: 1 }) })).statusCode).toBe(200);
    expect((await routeTrackerRequest(deps, { method: 'GET', path: `/v1/fogmode/${tripId}/status?foo=1`, authorization: auth })).statusCode).toBe(200);
    expect((await routeTrackerRequest(deps, { method: 'POST', path: `/v1/trips/${tripId}/legs/w1/report`, authorization: auth, rawBody: JSON.stringify({ clientMutationId: 'r1', baseRev: 0, eventTimeMs: BASE_TIME, reportedLateMin: 3 }) })).statusCode).toBe(200);
    expect((await routeTrackerRequest(deps, { method: 'PUT', path: `/v1/trips/${tripId}/progress`, authorization: auth, rawBody: JSON.stringify({ clientMutationId: 'r2', baseRev: 1, legId: 'w1', eventTimeMs: BASE_TIME, source: 'manual' }) })).statusCode).toBe(200);
    expect((await routeTrackerRequest(deps, { method: 'POST', path: `/v1/fogmode/${tripId}/switch`, authorization: auth, rawBody: JSON.stringify({ alternativeId: 'alt1', stopIds: ['S1'], confirmed: true }) })).statusCode).toBe(200);
    expect((await routeTrackerRequest(deps, { method: 'POST', path: `/v1/fogmode/${tripId}/undo`, authorization: auth })).statusCode).toBe(200);
    const sub = await routeTrackerRequest(deps, { method: 'POST', path: '/v1/push/subscribe', authorization: auth, rawBody: JSON.stringify({ endpoint: 'https://push.example/r', keys: { p256dh: 'p', auth: 'a' } }) });
    expect(sub.statusCode).toBe(200);
    const subId = JSON.parse(sub.body).id;
    expect((await routeTrackerRequest(deps, { method: 'DELETE', path: `/v1/push/${subId}`, authorization: auth })).statusCode).toBe(200);
    expect((await routeTrackerRequest(deps, { method: 'POST', path: `/v1/fogmode/${tripId}/stop`, authorization: auth })).statusCode).toBe(200);

    // Privileged internal ops MUST NOT be exposed via HTTP (spec 5.2)
    for (const path of ['/v1/internal/reconcile', `/v1/fogmode/${tripId}/reconcile`, `/v1/internal/eraseDevice`, `/v1/internal/eraseTrip`]) {
      expect((await routeTrackerRequest(deps, { method: 'POST', path, authorization: auth, rawBody: '{}' })).statusCode).toBe(404);
    }
  });
});
