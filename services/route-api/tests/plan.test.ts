import { describe, expect, it } from 'vitest';
import {
  CommitChoiceResponseSchema,
  ComputePlanResponseSchema,
  CreateTripResponseSchema,
  GetPlanResponseSchema,
} from '@winterwise/contracts';
import { plan20000840, weatherFog } from '@winterwise/contracts/fixtures';
import {
  InMemoryDocumentStore,
  SK,
  devicePk,
  sha256Hex,
  signAccessToken,
  tripPk,
} from '@winterwise/shared';
import { handleCreateTrip } from '../src/trips';
import { SCENARIO_TTL_MS, handleCommitChoice, handleComputePlan, handleGetPlan } from '../src/plan';

const AUTH_CFG = {
  secret: 'plan-test-hmac-secret-at-least-32-bytes-long',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

const NOW = plan20000840.nowMs;

async function setupTrip(store: InMemoryDocumentStore) {
  await store.transactWrite([
    {
      kind: 'put',
      key: { pk: devicePk('d1'), sk: SK.PROFILE },
      itemType: 'PROFILE',
      item: { deviceId: 'd1', status: 'active', tokenVersion: 1, renewalDigest: sha256Hex('s') },
    },
  ]);
  const authHeader = `Bearer ${signAccessToken(AUTH_CFG, { deviceId: 'd1', tokenVersion: 1, issuedAtMs: NOW })}`;
  const trip = CreateTripResponseSchema.parse(
    JSON.parse(
      (
        await handleCreateTrip({
          store,
          auth: AUTH_CFG,
          authHeader,
          nowMs: NOW,
          rawBody: JSON.stringify({
            clientMutationId: 'plan-trip-1',
            name: 'Morning 08:40',
            timeZone: 'Asia/Kolkata',
            targetMs: plan20000840.targetMs,
            campusBufferMin: 10,
            marginMin: 0,
            outboundLegs: [
              ...plan20000840.legs,
              {
                legId: 'road-1',
                direction: 'outbound',
                order: 3,
                mode: 'car',
                source: 'road_drive',
                label: 'Last mile drive',
                scheduledDurationMin: 10,
              },
            ],
            returnLegs: [],
            transfers: [],
          }),
        })
      ).body,
    ),
  ).trip;
  return { authHeader, trip };
}

describe('route-api FogBudget plan & choice commit (spec 6.1, 7.2, 11.5)', () => {
  it('computes w server-side, never persists road bounds in DynamoDB, and commits choice with signed scenario', async () => {
    const store = new InMemoryDocumentStore();
    const { authHeader, trip } = await setupTrip(store);

    const planRes = await handleComputePlan({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      timetables: plan20000840.timetables,
      fetchRoadBounds: async () => ({ m: 8, M: 16 }),
      rawBody: JSON.stringify({
        tripId: trip.tripId,
        direction: 'outbound',
        threshold: 0.95,
        weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: NOW - 60_000 },
      }),
    });
    expect(planRes.statusCode).toBe(200);
    const computed = ComputePlanResponseSchema.parse(JSON.parse(planRes.body));
    // visibility 800m -> 0.20 + PM2.5 140 -> 0.06 = 0.26
    expect(computed.w).toBeCloseTo(0.26, 5);
    expect(computed.wQuality).toBe('full');
    expect(computed.signedScenario).toContain('.');

    // Reject expired scenario (after 10 minutes) with 409 REPLAN_REQUIRED
    const expired = await handleCommitChoice({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW + SCENARIO_TTL_MS + 1000,
      tripId: trip.tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'choice-expired',
        expectedInputRevision: trip.inputRevision,
        expectedPlanRevision: trip.planRevision,
        chosenDepartureMs: NOW + 3600_000,
        manualChoice: false,
        signedScenario: computed.signedScenario,
      }),
    });
    expect(expired.statusCode).toBe(409);
    expect(JSON.parse(expired.body).error.code).toBe('REPLAN_REQUIRED');

    // Valid commit stores ONLY our outputs — zero road bounds / polylines!
    const committedRes = await handleCommitChoice({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW + 30_000,
      tripId: trip.tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'choice-ok',
        expectedInputRevision: trip.inputRevision,
        expectedPlanRevision: trip.planRevision,
        chosenDepartureMs: NOW + 3600_000,
        manualChoice: false,
        signedScenario: computed.signedScenario,
      }),
    });
    expect(committedRes.statusCode).toBe(200);
    const committed = CommitChoiceResponseSchema.parse(JSON.parse(committedRes.body));
    expect(committed.plan.planRevision).toBe(1);

    const rawStoredPlan = await store.get({ pk: tripPk('d1', trip.tripId), sk: SK.PLAN });
    expect(rawStoredPlan).not.toBeNull();
    expect(JSON.stringify(rawStoredPlan)).not.toContain('roadBounds');
    expect(JSON.stringify(rawStoredPlan)).not.toContain('ephemeralM');

    // Second choice on stale planRevision rejected with 409 REPLAN_REQUIRED (spec 6.4 X3)
    const staleChoice = await handleCommitChoice({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW + 40_000,
      tripId: trip.tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'choice-second',
        expectedInputRevision: trip.inputRevision,
        expectedPlanRevision: 0, // stale!
        chosenDepartureMs: NOW + 3600_000,
        manualChoice: false,
        signedScenario: computed.signedScenario,
      }),
    });
    expect(staleChoice.statusCode).toBe(409);

    // GET /plan matches
    const getPlan = GetPlanResponseSchema.parse(
      JSON.parse((await handleGetPlan({ store, auth: AUTH_CFG, authHeader, nowMs: NOW, tripId: trip.tripId })).body),
    );
    expect(getPlan.plan?.planRevision).toBe(1);
  });

  it('rejects weather snapshot older than 60 minutes with 422 (spec 7.2)', async () => {
    const store = new InMemoryDocumentStore();
    const { authHeader, trip } = await setupTrip(store);
    const res = await handleComputePlan({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      rawBody: JSON.stringify({
        tripId: trip.tripId,
        direction: 'outbound',
        threshold: 0.95,
        weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: NOW - 61 * 60_000 },
      }),
    });
    expect(res.statusCode).toBe(422);
  });
});

