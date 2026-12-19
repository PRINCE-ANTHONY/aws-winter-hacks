import { describe, expect, it } from 'vitest';
import {
  CommitChoiceResponseSchema,
  ComputePlanResponseSchema,
  CreateDeviceResponseSchema,
  CreateTripResponseSchema,
  DeleteDeviceResponseSchema,
  DeletionStatusResponseSchema,
  OverviewResponseSchema,
} from '@winterwise/contracts';
import { plan20000840, weatherFog } from '@winterwise/contracts/fixtures';
import { InMemoryDocumentStore, SK, devicePk, tripPk } from '@winterwise/shared';
import {
  handleCreateDevice,
  handleDeleteDevice,
  handleGetDeletionStatus,
  handleGetOverview,
  handleUpdateSelection,
  runDeviceCleanup,
} from '@winterwise/overview-api';
import {
  eraseDeviceTrips,
  handleCommitChoice,
  handleComputePlan,
  handleCreateTrip,
} from '@winterwise/route-api';

const AUTH_CFG = {
  secret: 'integration-c4-hmac-secret-32-bytes-minimum',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

describe('Cycle 4 end-to-end backend contract flow (overview-api + route-api + deletion)', () => {
  it('validates every real handler response against shared Zod schemas through full device lifecycle', async () => {
    const store = new InMemoryDocumentStore();
    const now = plan20000840.nowMs;

    // 1. Create device
    const dev = CreateDeviceResponseSchema.parse(
      JSON.parse((await handleCreateDevice({ store, auth: AUTH_CFG, sourceIp: '203.0.113.1', nowMs: now })).body),
    );
    const authHeader = `Bearer ${dev.accessToken}`;

    // 2. Create trip (20:00 -> 08:40 next day)
    const trip = CreateTripResponseSchema.parse(
      JSON.parse(
        (
          await handleCreateTrip({
            store,
            auth: AUTH_CFG,
            authHeader,
            nowMs: now,
            rawBody: JSON.stringify({
              clientMutationId: 'e2e-trip-1',
              name: 'Morning Commute',
              timeZone: 'Asia/Kolkata',
              targetMs: plan20000840.targetMs,
              campusBufferMin: 10,
              marginMin: 0,
              outboundLegs: plan20000840.legs,
              returnLegs: [],
              transfers: [],
            }),
          })
        ).body,
      ),
    ).trip;

    // 3. Select trip on device
    await handleUpdateSelection({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: now,
      rawBody: JSON.stringify({ clientMutationId: 'e2e-sel-1', baseRev: 0, selectedTripId: trip.tripId }),
    });

    // 4. Compute FogBudget plan (using Z's real planner + weatherFactor)
    const planRes = ComputePlanResponseSchema.parse(
      JSON.parse(
        (
          await handleComputePlan({
            store,
            auth: AUTH_CFG,
            authHeader,
            nowMs: now,
            timetables: plan20000840.timetables,
            rawBody: JSON.stringify({
              tripId: trip.tripId,
              direction: 'outbound',
              threshold: 0.95,
              weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: now },
            }),
          })
        ).body,
      ),
    );
    expect(planRes.signedScenario).toContain('.');

    // 5. Commit choice to PLAN (stores only our outputs)
    const committed = CommitChoiceResponseSchema.parse(
      JSON.parse(
        (
          await handleCommitChoice({
            store,
            auth: AUTH_CFG,
            authHeader,
            nowMs: now + 5_000,
            tripId: trip.tripId,
            rawBody: JSON.stringify({
              clientMutationId: 'e2e-choice-1',
              expectedInputRevision: trip.inputRevision,
              expectedPlanRevision: trip.planRevision,
              chosenDepartureMs: planRes.chosenDepartureMs ?? plan20000840.nowMs + 3600_000,
              manualChoice: planRes.chosenDepartureMs === null,
              ...(planRes.chosenDepartureMs !== null ? { signedScenario: planRes.signedScenario } : {}),
            }),
          })
        ).body,
      ),
    );
    expect(committed.plan.planRevision).toBe(1);

    // 6. Overview resolves trip + committed plan
    const ov = OverviewResponseSchema.parse(
      JSON.parse(
        (await handleGetOverview({ store, auth: AUTH_CFG, authHeader, nowMs: now + 10_000, weather: weatherFog.snapshot })).body,
      ),
    );
    expect(ov.selectedTripId).toBe(trip.tripId);
    expect(ov.resolvedTrip?.tripId).toBe(trip.tripId);
    expect(ov.plan?.planRevision).toBe(1);

    // 7. Delete device + run internal route eraseDevice cleanup + verify no token needed for status poll
    const receiptId = 'fedcba9876543210fedcba9876543210';
    const del = DeleteDeviceResponseSchema.parse(
      JSON.parse((await handleDeleteDevice({ store, auth: AUTH_CFG, authHeader, nowMs: now + 20_000, rawBody: JSON.stringify({ receiptId }) })).body),
    );
    expect(del.status).toBe('deleting');

    await runDeviceCleanup(
      store,
      receiptId,
      {
        invokeRouteEraseDevice: async (deviceId) => {
          await eraseDeviceTrips(store, deviceId);
        },
      },
      now + 21_000,
    );

    const status = DeletionStatusResponseSchema.parse(
      JSON.parse(
        (await handleGetDeletionStatus({ store, auth: AUTH_CFG, receiptId, sourceIp: '203.0.113.1', nowMs: now + 22_000 })).body,
      ),
    );
    expect(status.status).toBe('complete');

    // Verify all device + trip records are completely gone
    expect(await store.get({ pk: devicePk(dev.deviceId), sk: SK.PROFILE })).toBeNull();
    expect(await store.get({ pk: tripPk(dev.deviceId, trip.tripId), sk: SK.HEADER })).toBeNull();
    expect(await store.get({ pk: tripPk(dev.deviceId, trip.tripId), sk: SK.PLAN })).toBeNull();
  });
});

