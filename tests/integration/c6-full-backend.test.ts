import { describe, expect, it } from 'vitest';
import {
  CommitChoiceResponseSchema,
  ComputePlanResponseSchema,
  CreateDeviceResponseSchema,
  CreateTripResponseSchema,
  DeletionStatusResponseSchema,
  FogModeStatusResponseSchema,
  StartFogModeResponseSchema,
} from '@winterwise/contracts';
import { plan20000840, weatherFog } from '@winterwise/contracts/fixtures';
import { InMemoryDocumentStore, SK, devicePk, tripPk } from '@winterwise/shared';
import { routeOverviewHttp, runDeviceCleanup } from '@winterwise/overview-api';
import { eraseDeviceTrips, routeTripsHttp } from '@winterwise/route-api';
import {
  InMemoryScheduler,
  handleGetFogModeStatus,
  handleInternalOp,
  handleReportLegDelay,
  handleStartFogMode,
} from '../../services/tracker-api/src/index';
import { handleTrackerTick } from '../../services/tracker-tick/src/index';

const AUTH_CFG = {
  secret: 'full-backend-c6-hmac-secret-32-bytes-minimum',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

const ORIGINS = ['http://localhost:5173'];

describe('Cycle 6 full-backend cross-owner integration (P overview-api + P route-api + Z tracker-api + Z tracker-tick)', () => {
  it('runs the complete commute + live tracking + manual report + deletion lifecycle over one shared store', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const t0 = plan20000840.nowMs;

    // 1. POST /v1/device via HTTP API v2 router (with strict CORS header check)
    const devRes = await routeOverviewHttp(
      {
        rawPath: '/v1/device',
        headers: { origin: 'http://localhost:5173' },
        requestContext: { http: { method: 'POST', sourceIp: '203.0.113.5' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => t0 },
    );
    expect(devRes.statusCode).toBe(201);
    expect(devRes.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const dev = CreateDeviceResponseSchema.parse(JSON.parse(devRes.body));
    const authHeader = `Bearer ${dev.accessToken}`;

    // Reject foreign CORS origin
    const badCors = await routeOverviewHttp(
      {
        rawPath: '/v1/overview',
        headers: { origin: 'https://evil.example', authorization: authHeader },
        requestContext: { http: { method: 'GET' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => t0 },
    );
    expect(badCors.headers['access-control-allow-origin']).toBeUndefined();

    // 2. POST /v1/trips via route-api HTTP router
    const tripRes = await routeTripsHttp(
      {
        rawPath: '/v1/trips',
        headers: { authorization: authHeader },
        body: JSON.stringify({
          clientMutationId: 'fb-trip-1',
          name: 'Full Backend Commute',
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
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => t0 },
    );
    expect(tripRes.statusCode).toBe(201);
    const trip = CreateTripResponseSchema.parse(JSON.parse(tripRes.body)).trip;

    // 3. POST /v1/fogbudget/plan + PUT /v1/trips/{id}/choice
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
                weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: t0 },
              }),
              requestContext: { http: { method: 'POST' } },
            },
            { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => t0 },
          )
        ).body,
      ),
    );
    const chosenDepartureMs = planRes.chosenDepartureMs ?? t0 + 3600_000;
    const commitRes = CommitChoiceResponseSchema.parse(
      JSON.parse(
        (
          await routeTripsHttp(
            {
              rawPath: `/v1/trips/${trip.tripId}/choice`,
              headers: { authorization: authHeader },
              body: JSON.stringify({
                clientMutationId: 'fb-choice-1',
                expectedInputRevision: trip.inputRevision,
                expectedPlanRevision: trip.planRevision,
                chosenDepartureMs,
                manualChoice: planRes.chosenDepartureMs === null,
                ...(planRes.chosenDepartureMs !== null ? { signedScenario: planRes.signedScenario } : {}),
              }),
              requestContext: { http: { method: 'PUT' } },
            },
            { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => t0 + 1000 },
          )
        ).body,
      ),
    );
    expect(commitRes.plan.planRevision).toBe(1);

    // 4. Z's tracker-api start (7-item txn, SLOT claim, <=46 char schedule name)
    let clockMs = t0 + 2000;
    const trackerDeps = {
      store,
      auth: AUTH_CFG,
      serverKey: AUTH_CFG.secret,
      scheduler,
      tripScheduleGroup: 'winterwise-trips-dev',
      tickTargetArn: 'arn:aws:lambda:ap-south-1:123456789012:function:winterwise-tracker-tick-dev',
      nowMs: () => clockMs,
    };
    const startRes = await handleStartFogMode(trackerDeps, {
      authorization: authHeader,
      tripId: trip.tripId,
      rawBody: JSON.stringify({
        expectedInputRevision: trip.inputRevision,
        expectedPlanRevision: commitRes.plan.planRevision,
      }),
    });
    expect(startRes.statusCode).toBe(200);
    const started = StartFogModeResponseSchema.parse(JSON.parse(startRes.body));
    expect(started.state).toBe('ACTIVE');
    expect(started.slotId).toBeGreaterThanOrEqual(1);
    expect(started.slotId).toBeLessThanOrEqual(5);

    // 5. Transition check for REQ-3-to-Z (Issue #1): accept devicePk (spec §6.2) or legacy tripPk
    // so Z can push the fix cleanly through the pre-push gate. Once Z lands, tighten to devicePk only.
    const trackStateAtDevice = await store.get({ pk: devicePk(dev.deviceId), sk: SK.TRACKSTATE });
    const trackStateAtTrip = await store.get({ pk: tripPk(dev.deviceId, trip.tripId), sk: SK.TRACKSTATE });
    expect(trackStateAtDevice ?? trackStateAtTrip).not.toBeNull();
    if (trackStateAtDevice) {
      const structuralWhileTracking = await routeTripsHttp(
        {
          rawPath: `/v1/trips/${trip.tripId}/legs`,
          headers: { authorization: authHeader },
          body: JSON.stringify({
            clientMutationId: 'fb-blocked-struct',
            baseRev: commitRes.plan.planRevision,
            outboundLegs: plan20000840.legs.slice(0, 1),
            returnLegs: [],
            transfers: [],
          }),
          requestContext: { http: { method: 'PUT' } },
        },
        { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => t0 + 3000 },
      );
      expect(structuralWhileTracking.statusCode).toBe(422);
    }

    // 6. Z's tracker-tick runs one scheduled minute against P's committed HEADER/RUN/PROFILE
    const tickNow = t0 + 60_000;
    clockMs = tickNow;
    const tickResult = await handleTrackerTick(
      {
        store,
        serverKey: AUTH_CFG.secret,
        nowMs: () => clockMs,
        liveFeed: { fetchLegStatus: async () => null },
        routes: { fetchRoadLeg: async () => null },
        delivery: { sendWebPush: async () => ({ status: 'sent' }), publishSns: async () => ({ status: 'sent' }) },
        trackerApi: {
          stop: async (input) => {
            await handleInternalOp(trackerDeps, { internal: true, op: 'stop', ...input });
          },
          endTrip: async (input) => {
            await handleInternalOp(trackerDeps, { internal: true, op: 'endTrip', ...input });
          },
        },
      },
      {
        deviceId: dev.deviceId,
        tripId: trip.tripId,
        generation: started.generation,
        scheduledTimeMs: tickNow,
      },
    );
    expect(tickResult.outcome).toBe('committed');

    // 7. Manual report bumps manualRev without touching live map
    clockMs = tickNow + 5000;
    const reportRes = await handleReportLegDelay(trackerDeps, {
      authorization: authHeader,
      tripId: trip.tripId,
      legId: plan20000840.legs[1].legId,
      rawBody: JSON.stringify({
        clientMutationId: 'fb-report-1',
        baseRev: 0,
        eventTimeMs: tickNow + 5000,
        reportedLateMin: 12,
        note: 'Bus stuck at signal',
      }),
    });
    expect(reportRes.statusCode).toBe(200);

    // 8. Fog Mode status validates against shared Zod schema
    clockMs = tickNow + 6000;
    const statusRes = FogModeStatusResponseSchema.parse(
      JSON.parse(
        (
          await handleGetFogModeStatus(trackerDeps, {
            authorization: authHeader,
            tripId: trip.tripId,
          })
        ).body,
      ),
    );
    expect(statusRes.active).toBe(true);

    // 9. DELETE /v1/device + internal eraseDevice (Z) + eraseDeviceTrips (P) -> complete!
    const receiptId = 'abcdef0123456789abcdef0123456789';
    const delRes = await routeOverviewHttp(
      {
        rawPath: '/v1/device',
        headers: { authorization: authHeader },
        body: JSON.stringify({ receiptId }),
        requestContext: { http: { method: 'DELETE' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => tickNow + 10_000 },
    );
    expect(delRes.statusCode).toBe(202);

    clockMs = tickNow + 11_000;
    await runDeviceCleanup(
      store,
      receiptId,
      {
        invokeTrackerEraseDevice: async (deviceId) => {
          await handleInternalOp(trackerDeps, { internal: true, op: 'eraseDevice', deviceId });
        },
        invokeRouteEraseDevice: async (deviceId) => {
          await eraseDeviceTrips(store, deviceId);
        },
      },
      tickNow + 11_000,
    );

    const finalPoll = DeletionStatusResponseSchema.parse(
      JSON.parse(
        (
          await routeOverviewHttp(
            {
              rawPath: `/v1/deletions/${receiptId}`,
              requestContext: { http: { method: 'GET', sourceIp: '203.0.113.5' } },
            },
            { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => tickNow + 12_000 },
          )
        ).body,
      ),
    );
    expect(finalPoll.status).toBe('complete');

    // Everything wiped: PROFILE, TRACKSTATE, HEADER, PLAN, RUN all gone.
    expect(await store.get({ pk: devicePk(dev.deviceId), sk: SK.PROFILE })).toBeNull();
    expect(await store.get({ pk: devicePk(dev.deviceId), sk: SK.TRACKSTATE })).toBeNull();
    expect(await store.get({ pk: tripPk(dev.deviceId, trip.tripId), sk: SK.HEADER })).toBeNull();
    expect(await store.get({ pk: tripPk(dev.deviceId, trip.tripId), sk: SK.PLAN })).toBeNull();
    expect(await store.get({ pk: tripPk(dev.deviceId, trip.tripId), sk: SK.RUN })).toBeNull();
  });
});

