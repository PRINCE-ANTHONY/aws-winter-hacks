import { describe, expect, it } from 'vitest';
import {
  CommitChoiceResponseSchema,
  ComputePlanResponseSchema,
  CreateDeviceResponseSchema,
  CreateTripResponseSchema,
  DeletionStatusResponseSchema,
  StartFogModeResponseSchema,
} from '@winterwise/contracts';
import { plan20000840, weatherFog } from '@winterwise/contracts/fixtures';
import { DAY_MS, InMemoryDocumentStore, SK, devicePk, signAccessToken } from '@winterwise/shared';
import { routeOverviewHttp, runDeviceCleanup } from '@winterwise/overview-api';
import { eraseDeviceTrips, routeTripsHttp } from '@winterwise/route-api';
import {
  InMemoryScheduler,
  handleInternalOp,
  handleStartFogMode,
  handleStopFogMode,
} from '../../services/tracker-api/src/index';

const AUTH_CFG = {
  secret: 'edge-c20-hmac-secret-at-least-32-bytes-minimum',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};
const ORIGINS = ['http://localhost:5173'];
const NOW = plan20000840.nowMs;

async function createDevice(store: InMemoryDocumentStore, ip: string, nowMs = NOW) {
  const res = await routeOverviewHttp(
    {
      rawPath: '/v1/device',
      requestContext: { http: { method: 'POST', sourceIp: ip } },
    },
    { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => nowMs },
  );
  expect(res.statusCode).toBe(201);
  return CreateDeviceResponseSchema.parse(JSON.parse(res.body));
}

async function createAndPlanTrip(store: InMemoryDocumentStore, accessToken: string, clientMutationId: string, nowMs = NOW) {
  const authHeader = `Bearer ${accessToken}`;
  const tripRes = await routeTripsHttp(
    {
      rawPath: '/v1/trips',
      headers: { authorization: authHeader },
      body: JSON.stringify({
        clientMutationId,
        name: 'Shared Commute Name',
        timeZone: 'Asia/Kolkata',
        targetMs: plan20000840.targetMs,
        campusBufferMin: 10,
        marginMin: 0,
        outboundLegs: plan20000840.legs,
        returnLegs: [],
        transfers: [],
      }),
      requestContext: { http: { method: 'POST' } },
    },
    { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => nowMs },
  );
  expect(tripRes.statusCode).toBe(201);
  const trip = CreateTripResponseSchema.parse(JSON.parse(tripRes.body)).trip;

  const planRes = ComputePlanResponseSchema.parse(
    JSON.parse(
      (
        await routeTripsHttp(
          {
            rawPath: '/v1/fogbudget/plan',
            headers: { authorization: authHeader },
            body: JSON.stringify({
              tripId: trip.tripId,
              direction: 'outbound',
              threshold: 0.95,
              weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: nowMs },
            }),
            requestContext: { http: { method: 'POST' } },
          },
          { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => nowMs },
        )
      ).body,
    ),
  );

  const chosenDepartureMs = planRes.chosenDepartureMs ?? nowMs + 3_600_000;
  const committed = CommitChoiceResponseSchema.parse(
    JSON.parse(
      (
        await routeTripsHttp(
          {
            rawPath: `/v1/trips/${trip.tripId}/choice`,
            headers: { authorization: authHeader },
            body: JSON.stringify({
              clientMutationId: `${clientMutationId}-choice`,
              expectedInputRevision: trip.inputRevision,
              expectedPlanRevision: trip.planRevision,
              chosenDepartureMs,
              manualChoice: planRes.chosenDepartureMs === null,
              ...(planRes.chosenDepartureMs !== null ? { signedScenario: planRes.signedScenario } : {}),
            }),
            requestContext: { http: { method: 'PUT' } },
          },
          { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => nowMs + 1000 },
        )
      ).body,
    ),
  );
  return { trip, planRevision: committed.plan.planRevision };
}

describe('EDGE #15: multi-device trip ID isolation, cross-owner denial & bad tokens', () => {
  it('derives distinct HMAC tripIds for identical payloads and blocks all cross-owner operations', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const devA = await createDevice(store, '198.51.100.10');
    const devB = await createDevice(store, '198.51.100.11');

    const { trip: tripA, planRevision: revA } = await createAndPlanTrip(store, devA.accessToken, 'same-local-id');
    const { trip: tripB } = await createAndPlanTrip(store, devB.accessToken, 'same-local-id');
    expect(tripA.tripId).not.toBe(tripB.tripId);

    const authB = `Bearer ${devB.accessToken}`;
    for (const [method, path, body, check] of [
      ['GET', `/v1/trips/${tripA.tripId}`, undefined, (s: number) => expect(s).toBe(404)],
      [
        'PUT',
        `/v1/trips/${tripA.tripId}`,
        JSON.stringify({ clientMutationId: 'x1', baseRev: revA, name: 'Hijack' }),
        (s: number) => expect(s).toBe(410),
      ],
      [
        'DELETE',
        `/v1/trips/${tripA.tripId}`,
        undefined,
        (s: number, raw: string) => {
          // Idempotent delete scoped to device B's own partition never reveals or touches device A
          expect(s).toBe(200);
          expect(JSON.parse(raw)).toEqual({ deleted: true });
        },
      ],
      [
        'POST',
        `/v1/trips/${tripA.tripId}/duplicate`,
        JSON.stringify({ clientMutationId: 'x2', newTargetMs: plan20000840.targetMs }),
        (s: number) => expect(s).toBe(410),
      ],
      [
        'GET',
        `/v1/trips/${tripA.tripId}/plan`,
        undefined,
        (s: number, raw: string) => {
          // Scoped to device B's own partition -> never leaks device A's plan
          expect(s).toBe(200);
          expect(JSON.parse(raw)).toEqual({ plan: null });
        },
      ],
      ['GET', `/v1/trips/${tripA.tripId}/traffic`, undefined, (s: number) => expect(s).toBe(404)],
      [
        'PUT',
        `/v1/trips/${tripA.tripId}/legs`,
        JSON.stringify({ clientMutationId: 'x3', baseRev: revA, outboundLegs: [], returnLegs: [], transfers: [] }),
        (s: number) => expect(s).toBe(410),
      ],
    ] as const) {
      const res = await routeTripsHttp(
        {
          rawPath: path,
          headers: { authorization: authB },
          body,
          requestContext: { http: { method } },
        },
        { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW + 2000 },
      );
      check(res.statusCode, res.body);
    }

    // Confirm device A's trip was not mutated or deleted by any cross-owner call
    const tripAStillIntact = await routeTripsHttp(
      {
        rawPath: `/v1/trips/${tripA.tripId}`,
        headers: { authorization: `Bearer ${devA.accessToken}` },
        requestContext: { http: { method: 'GET' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW + 2500 },
    );
    expect(tripAStillIntact.statusCode).toBe(200);
    expect(JSON.parse(tripAStillIntact.body).name).toBe('Shared Commute Name');

    // Cross-owner Fog Mode start must not succeed
    const fogAttempt = await handleStartFogMode(
      {
        store,
        auth: AUTH_CFG,
        serverKey: AUTH_CFG.secret,
        scheduler,
        tripScheduleGroup: 'winterwise-trips-dev',
        tickTargetArn: 'arn:aws:lambda:ap-south-1:123456789012:function:winterwise-tracker-tick-dev',
        nowMs: () => NOW + 2000,
      },
      {
        authorization: authB,
        tripId: tripA.tripId,
        rawBody: JSON.stringify({ expectedInputRevision: tripA.inputRevision, expectedPlanRevision: revA }),
      },
    );
    expect(fogAttempt.statusCode).toBe(410);

    // Expired and tampered tokens rejected with 401
    const expired = signAccessToken(AUTH_CFG, { deviceId: devA.deviceId, tokenVersion: 1, issuedAtMs: NOW - 40 * DAY_MS });
    const expiredRes = await routeTripsHttp(
      {
        rawPath: '/v1/trips',
        headers: { authorization: `Bearer ${expired}` },
        requestContext: { http: { method: 'GET' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
    );
    expect(expiredRes.statusCode).toBe(401);

    const tampered = `${devA.accessToken.slice(0, -2)}xx`;
    const tamperedRes = await routeOverviewHttp(
      {
        rawPath: '/v1/overview',
        headers: { authorization: `Bearer ${tampered}` },
        requestContext: { http: { method: 'GET' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
    );
    expect(tamperedRes.statusCode).toBe(401);
  });
});

describe('EDGE #11: start vs stop vs delete vs structural edit lifecycle invariants', () => {
  it('blocks a second trip from tracking concurrently, frees TRACKSTATE on stop, and cleans up on delete', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const dev = await createDevice(store, '198.51.100.20');
    const authHeader = `Bearer ${dev.accessToken}`;
    const trip1 = await createAndPlanTrip(store, dev.accessToken, 'race-t1', NOW);
    const trip2 = await createAndPlanTrip(store, dev.accessToken, 'race-t2', NOW);

    const trackerDeps = {
      store,
      auth: AUTH_CFG,
      serverKey: AUTH_CFG.secret,
      scheduler,
      tripScheduleGroup: 'winterwise-trips-dev',
      tickTargetArn: 'arn:aws:lambda:ap-south-1:123456789012:function:winterwise-tracker-tick-dev',
      nowMs: () => NOW + 2000,
    };

    // Start trip 1
    const start1 = await handleStartFogMode(trackerDeps, {
      authorization: authHeader,
      tripId: trip1.trip.tripId,
      rawBody: JSON.stringify({ expectedInputRevision: trip1.trip.inputRevision, expectedPlanRevision: trip1.planRevision }),
    });
    expect(start1.statusCode).toBe(200);
    const started1 = StartFogModeResponseSchema.parse(JSON.parse(start1.body));
    expect(started1.state).toBe('ACTIVE');

    // Concurrent start on trip 2 fails because DEVICE#<deviceId>/TRACKSTATE is occupied
    const start2Conflict = await handleStartFogMode(trackerDeps, {
      authorization: authHeader,
      tripId: trip2.trip.tripId,
      rawBody: JSON.stringify({ expectedInputRevision: trip2.trip.inputRevision, expectedPlanRevision: trip2.planRevision }),
    });
    expect(start2Conflict.statusCode).toBe(409);

    // Stop trip 1 -> frees TRACKSTATE
    const stop1 = await handleStopFogMode(trackerDeps, {
      authorization: authHeader,
      tripId: trip1.trip.tripId,
    });
    expect(stop1.statusCode).toBe(200);
    expect(await store.get({ pk: devicePk(dev.deviceId), sk: SK.TRACKSTATE })).toBeNull();

    // Now trip 2 can start, and deleting trip 2 via route-api erases tracker state cleanly
    const start2Ok = await handleStartFogMode(trackerDeps, {
      authorization: authHeader,
      tripId: trip2.trip.tripId,
      rawBody: JSON.stringify({ expectedInputRevision: trip2.trip.inputRevision, expectedPlanRevision: trip2.planRevision }),
    });
    expect(start2Ok.statusCode).toBe(200);
    expect(await store.get({ pk: devicePk(dev.deviceId), sk: SK.TRACKSTATE })).not.toBeNull();

    const del2 = await routeTripsHttp(
      {
        rawPath: `/v1/trips/${trip2.trip.tripId}`,
        headers: { authorization: authHeader },
        requestContext: { http: { method: 'DELETE' } },
      },
      {
        store,
        auth: AUTH_CFG,
        allowedOrigins: ORIGINS,
        now: () => NOW + 3000,
        invokeTrackerEraseTrip: async (deviceId, tripId) => {
          await handleInternalOp(trackerDeps, { internal: true, op: 'eraseTrip', deviceId, tripId });
        },
      },
    );
    expect(del2.statusCode).toBe(200);
    expect(await store.get({ pk: devicePk(dev.deviceId), sk: SK.TRACKSTATE })).toBeNull();
  });
});

describe('EDGE #17: DELETE /device lost response, immediate revocation & public receipt status', () => {
  it('returns 404 for unknown receipt, revokes token immediately, reads status publicly, and removes PROFILE last', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const dev = await createDevice(store, '198.51.100.30');
    const authHeader = `Bearer ${dev.accessToken}`;
    await createAndPlanTrip(store, dev.accessToken, 'del-t1', NOW);
    await createAndPlanTrip(store, dev.accessToken, 'del-t2', NOW);

    // Unknown receiptId -> 404 (client should resend DELETE)
    const missing = await routeOverviewHttp(
      {
        rawPath: '/v1/deletions/00000000000000000000000000000000',
        requestContext: { http: { method: 'GET', sourceIp: '198.51.100.30' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW + 1000 },
    );
    expect(missing.statusCode).toBe(404);

    // Initiate DELETE /v1/device
    const receiptId = '0123456789abcdef0123456789abcdef';
    const del1 = await routeOverviewHttp(
      {
        rawPath: '/v1/device',
        headers: { authorization: authHeader },
        body: JSON.stringify({ receiptId }),
        requestContext: { http: { method: 'DELETE' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW + 2000 },
    );
    expect(del1.statusCode).toBe(202);

    // Old token is revoked immediately
    const afterRevoke = await routeTripsHttp(
      {
        rawPath: '/v1/trips',
        headers: { authorization: authHeader },
        requestContext: { http: { method: 'GET' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW + 2100 },
    );
    expect(afterRevoke.statusCode).toBe(401);

    // Public capability GET /v1/deletions/{receiptId} works WITHOUT bearer token
    const statusBefore = DeletionStatusResponseSchema.parse(
      JSON.parse(
        (
          await routeOverviewHttp(
            {
              rawPath: `/v1/deletions/${receiptId}`,
              requestContext: { http: { method: 'GET', sourceIp: '198.51.100.30' } },
            },
            { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW + 2200 },
          )
        ).body,
      ),
    );
    expect(statusBefore.status).toBe('deleting');

    // Run resumable cleanup to completion
    await runDeviceCleanup(
      store,
      receiptId,
      {
        invokeTrackerEraseDevice: async (deviceId) => {
          await handleInternalOp(
            {
              store,
              auth: AUTH_CFG,
              serverKey: AUTH_CFG.secret,
              scheduler,
              tripScheduleGroup: 'winterwise-trips-dev',
              tickTargetArn: 'arn:aws:lambda:ap-south-1:123456789012:function:winterwise-tracker-tick-dev',
              nowMs: () => NOW + 3000,
            },
            { internal: true, op: 'eraseDevice', deviceId },
          );
        },
        invokeRouteEraseDevice: async (deviceId) => {
          await eraseDeviceTrips(store, deviceId);
        },
      },
      NOW + 3000,
    );

    const statusAfter = DeletionStatusResponseSchema.parse(
      JSON.parse(
        (
          await routeOverviewHttp(
            {
              rawPath: `/v1/deletions/${receiptId}`,
              requestContext: { http: { method: 'GET', sourceIp: '198.51.100.30' } },
            },
            { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW + 3100 },
          )
        ).body,
      ),
    );
    expect(statusAfter.status).toBe('complete');
    expect(await store.get({ pk: devicePk(dev.deviceId), sk: SK.PROFILE })).toBeNull();
  });
});
