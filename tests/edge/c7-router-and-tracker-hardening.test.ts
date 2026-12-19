import { describe, expect, it } from 'vitest';
import {
  CommitChoiceResponseSchema,
  ComputePlanResponseSchema,
  CreateDeviceResponseSchema,
  CreateTripResponseSchema,
} from '@winterwise/contracts';
import { plan20000840, weatherFog } from '@winterwise/contracts/fixtures';
import {
  DEFAULT_MAX_BODY_BYTES,
  InMemoryDocumentStore,
  OwnershipViolationError,
  assertWriteAllowed,
} from '@winterwise/shared';
import { routeOverviewHttp } from '@winterwise/overview-api';
import { routeTripsHttp } from '@winterwise/route-api';
import { trackerApiAllowList } from '../../services/tracker-api/src/allowlist';

const AUTH_CFG = {
  secret: 'edge-c7-hmac-secret-at-least-32-bytes-minimum',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};
const ORIGINS = ['https://app.winterwise.example', 'http://localhost:5173'];
const NOW = plan20000840.nowMs;

const FORBIDDEN_KEYS = new Set([
  'ephemeralM',
  'ephemeralMaxM',
  'roadBounds',
  'polyline',
  'polylines',
  'encodedPolyline',
  'routeGeometry',
  'rawDurationMs',
  'rawDurationMin',
  'lowMin',
  'modeMin',
  'highMin',
]);

function findForbiddenKeys(obj: unknown, path = '$'): string[] {
  if (!obj || typeof obj !== 'object') return [];
  if (Array.isArray(obj)) {
    return obj.flatMap((item, i) => findForbiddenKeys(item, `${path}[${i}]`));
  }
  const hits: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) hits.push(`${path}.${k}`);
    hits.push(...findForbiddenKeys(v, `${path}.${k}`));
  }
  return hits;
}

describe('EDGE #19 (C6 update): tracker-api delete-only allowedOps enforcement', () => {
  it('allows delete on SNAP#, NOTIF#, WORK#SEND and rejects put/update', () => {
    for (const itemType of ['SNAP#', 'NOTIF#', 'WORK#SEND']) {
      expect(() => assertWriteAllowed(trackerApiAllowList, { itemType, op: 'delete' })).not.toThrow();
      expect(() => assertWriteAllowed(trackerApiAllowList, { itemType, op: 'put' })).toThrow(OwnershipViolationError);
      expect(() => assertWriteAllowed(trackerApiAllowList, { itemType, op: 'update' })).toThrow(OwnershipViolationError);
    }
  });
});

describe('HTTP API v2 router hardening (spec 6.3, 11.1, 11.5)', () => {
  it('handles CORS preflight, rejects foreign origins, rejects oversized bodies, rejects malformed JSON and unknown routes', async () => {
    const store = new InMemoryDocumentStore();

    const preflight = await routeOverviewHttp(
      {
        rawPath: '/v1/device',
        headers: { origin: 'https://app.winterwise.example' },
        requestContext: { http: { method: 'OPTIONS' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
    );
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('https://app.winterwise.example');

    const badOrigin = await routeTripsHttp(
      {
        rawPath: '/v1/trips',
        headers: { origin: 'https://attacker.example' },
        requestContext: { http: { method: 'GET' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
    );
    expect(badOrigin.statusCode).toBe(401);
    expect(badOrigin.headers['access-control-allow-origin']).toBeUndefined();

    const notFound = await routeOverviewHttp(
      {
        rawPath: '/v1/does-not-exist',
        requestContext: { http: { method: 'GET' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
    );
    expect(notFound.statusCode).toBe(404);

    // Oversized body on default 64 KiB route -> 400
    const dev = CreateDeviceResponseSchema.parse(
      JSON.parse(
        (
          await routeOverviewHttp(
            {
              rawPath: '/v1/device',
              requestContext: { http: { method: 'POST', sourceIp: '198.51.100.77' } },
            },
            { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
          )
        ).body,
      ),
    );
    const oversized = await routeOverviewHttp(
      {
        rawPath: '/v1/announcements',
        headers: { authorization: `Bearer ${dev.accessToken}` },
        body: JSON.stringify({ clientMutationId: 'big', originalText: 'x'.repeat(DEFAULT_MAX_BODY_BYTES + 100), source: 's' }),
        requestContext: { http: { method: 'POST' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
    );
    expect(oversized.statusCode).toBe(400);

    const malformed = await routeOverviewHttp(
      {
        rawPath: '/v1/announcements',
        headers: { authorization: `Bearer ${dev.accessToken}` },
        body: '{not-valid-json',
        requestContext: { http: { method: 'POST' } },
      },
      { store, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
    );
    expect(malformed.statusCode).toBe(400);
  });

  it('rejects inverted road range (M < m) with 422 and guarantees zero Google-derived fields persisted (EDGE #20)', async () => {
    const baseStore = new InMemoryDocumentStore();
    const writtenItems: unknown[] = [];
    const spyStore = {
      get: baseStore.get.bind(baseStore),
      queryPrefix: baseStore.queryPrefix.bind(baseStore),
      async transactWrite(actions: Parameters<typeof baseStore.transactWrite>[0]) {
        for (const a of actions) {
          if (a.kind === 'put') writtenItems.push(a.item);
          if (a.kind === 'update') writtenItems.push(a.set);
        }
        return baseStore.transactWrite(actions);
      },
    };

    const dev = CreateDeviceResponseSchema.parse(
      JSON.parse(
        (
          await routeOverviewHttp(
            {
              rawPath: '/v1/device',
              requestContext: { http: { method: 'POST', sourceIp: '198.51.100.78' } },
            },
            { store: spyStore, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
          )
        ).body,
      ),
    );
    const authHeader = `Bearer ${dev.accessToken}`;

    const trip = CreateTripResponseSchema.parse(
      JSON.parse(
        (
          await routeTripsHttp(
            {
              rawPath: '/v1/trips',
              headers: { authorization: authHeader },
              body: JSON.stringify({
                clientMutationId: 'road-scan-1',
                name: 'Road Check',
                timeZone: 'Asia/Kolkata',
                targetMs: plan20000840.targetMs,
                campusBufferMin: 10,
                outboundLegs: [
                  {
                    legId: 'drive-1',
                    direction: 'outbound',
                    order: 0,
                    mode: 'car',
                    source: 'road_drive',
                    label: 'Drive leg',
                    scheduledDurationMin: 20,
                  },
                ],
                returnLegs: [],
                transfers: [],
              }),
              requestContext: { http: { method: 'POST' } },
            },
            { store: spyStore, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW },
          )
        ).body,
      ),
    ).trip;

    // Inverted range (M = 10 < m = 25) rejected with 422
    const inverted = await routeTripsHttp(
      {
        rawPath: '/v1/fogbudget/plan',
        headers: { authorization: authHeader },
        body: JSON.stringify({
          tripId: trip.tripId,
          direction: 'outbound',
          threshold: 0.95,
          weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: NOW },
        }),
        requestContext: { http: { method: 'POST' } },
      },
      {
        store: spyStore,
        auth: AUTH_CFG,
        allowedOrigins: ORIGINS,
        now: () => NOW,
        fetchRoadBounds: async () => ({ m: 25, M: 10 }),
      },
    );
    expect(inverted.statusCode).toBe(422);

    // Valid road range -> plan + commit choice; scan ALL persisted items for forbidden keys
    const plan = ComputePlanResponseSchema.parse(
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
                weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: NOW },
              }),
              requestContext: { http: { method: 'POST' } },
            },
            {
              store: spyStore,
              auth: AUTH_CFG,
              allowedOrigins: ORIGINS,
              now: () => NOW,
              fetchRoadBounds: async () => ({ m: 20, M: 40 }),
            },
          )
        ).body,
      ),
    );
    expect(plan.signedScenario).toContain('.');

    const committed = CommitChoiceResponseSchema.parse(
      JSON.parse(
        (
          await routeTripsHttp(
            {
              rawPath: `/v1/trips/${trip.tripId}/choice`,
              headers: { authorization: authHeader },
              body: JSON.stringify({
                clientMutationId: 'road-choice-1',
                expectedInputRevision: trip.inputRevision,
                expectedPlanRevision: trip.planRevision,
                chosenDepartureMs: plan.chosenDepartureMs ?? NOW + 3600_000,
                manualChoice: plan.chosenDepartureMs === null,
                ...(plan.chosenDepartureMs !== null ? { signedScenario: plan.signedScenario } : {}),
              }),
              requestContext: { http: { method: 'PUT' } },
            },
            { store: spyStore, auth: AUTH_CFG, allowedOrigins: ORIGINS, now: () => NOW + 1000 },
          )
        ).body,
      ),
    );
    expect(committed.plan.planRevision).toBe(1);

    expect(findForbiddenKeys(writtenItems)).toEqual([]);
  });
});
