import { describe, expect, it } from 'vitest';
import { CreateTripResponseSchema, ListTripsResponseSchema, TripSchema } from '@winterwise/contracts';
import {
  InMemoryDocumentStore,
  SK,
  devicePk,
  sha256Hex,
  signAccessToken,
} from '@winterwise/shared';
import {
  handleCreateTrip,
  handleDeleteTrip,
  handleDuplicateTrip,
  handleGetTrip,
  handleListTrips,
  handleReplaceLegs,
  handleUpdateTrip,
  hasDstTransitionOnLocalDate,
} from '../src/trips';

const AUTH_CFG = {
  secret: 'route-api-test-hmac-secret-32-bytes-minimum',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

const NOW = Date.parse('2026-12-20T06:00:00+05:30');
const TARGET = Date.parse('2026-12-21T08:40:00+05:30');

async function seedDevice(store: InMemoryDocumentStore, deviceId: string) {
  await store.transactWrite([
    {
      kind: 'put',
      key: { pk: devicePk(deviceId), sk: SK.PROFILE },
      itemType: 'PROFILE',
      item: {
        deviceId,
        status: 'active',
        tokenVersion: 1,
        renewalDigest: sha256Hex('secret'),
      },
    },
  ]);
  const token = signAccessToken(AUTH_CFG, { deviceId, tokenVersion: 1, issuedAtMs: NOW });
  return `Bearer ${token}`;
}

function makeLeg(legId: string, direction: 'outbound' | 'return', order: number, source: 'walk' | 'road_drive' | 'gtfs_bus' = 'walk') {
  return {
    legId,
    direction,
    order,
    mode: source === 'road_drive' ? ('car' as const) : source === 'gtfs_bus' ? ('bus' as const) : ('walk' as const),
    source,
    label: `Leg ${legId}`,
    scheduledDurationMin: 10,
  };
}

describe('route-api DST rejection (spec 7.1)', () => {
  it('accepts Asia/Kolkata and rejects America/New_York on spring-forward DST day', () => {
    expect(hasDstTransitionOnLocalDate(Date.parse('2026-12-21T08:40:00+05:30'), 'Asia/Kolkata')).toBe(false);
    // 2026-03-08 is US spring-forward DST transition day.
    expect(hasDstTransitionOnLocalDate(Date.parse('2026-03-08T14:00:00Z'), 'America/New_York')).toBe(true);
    expect(hasDstTransitionOnLocalDate(Date.parse('2026-06-15T14:00:00Z'), 'America/New_York')).toBe(false);
  });
});

describe('route-api trips CRUD, HMAC ids, MUT replay & baseRev ordering (spec 6.1, 6.3, 6.4, 6.5)', () => {
  it('creates trip deterministically, replays same mutation, rejects same key with different body', async () => {
    const store = new InMemoryDocumentStore();
    const authHeader = await seedDevice(store, 'dev-1');
    const body = {
      clientMutationId: 'mut-create-1',
      name: 'Campus Morning',
      timeZone: 'Asia/Kolkata',
      targetMs: TARGET,
      campusBufferMin: 10,
      marginMin: 5,
      outboundLegs: [makeLeg('l1', 'outbound', 0)],
      returnLegs: [makeLeg('r1', 'return', 0)],
      transfers: [],
    };

    const r1 = await handleCreateTrip({ store, auth: AUTH_CFG, authHeader, nowMs: NOW, rawBody: JSON.stringify(body) });
    expect(r1.statusCode).toBe(201);
    const parsed1 = CreateTripResponseSchema.parse(JSON.parse(r1.body));
    expect(parsed1.trip.tripId).toMatch(/^[a-z2-7]{26}$/);
    expect(parsed1.trip.rev).toBe(0);
    expect(parsed1.trip.structuralRev).toBe(0);

    // Replay same key + body -> same tripId & replayed: true
    const r2 = await handleCreateTrip({ store, auth: AUTH_CFG, authHeader, nowMs: NOW + 1000, rawBody: JSON.stringify(body) });
    expect(r2.statusCode).toBe(200);
    const parsed2 = CreateTripResponseSchema.parse(JSON.parse(r2.body));
    expect(parsed2.trip.tripId).toBe(parsed1.trip.tripId);
    expect(parsed2.replayed).toBe(true);

    // Same key + different body -> 409 CONFLICT
    const r3 = await handleCreateTrip({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW + 2000,
      rawBody: JSON.stringify({ ...body, name: 'Tampered Name' }),
    });
    expect(r3.statusCode).toBe(409);

    // List & Get
    const list = ListTripsResponseSchema.parse(JSON.parse((await handleListTrips({ store, auth: AUTH_CFG, authHeader, nowMs: NOW })).body));
    expect(list.items).toHaveLength(1);
    const get = TripSchema.parse(JSON.parse((await handleGetTrip({ store, auth: AUTH_CFG, authHeader, nowMs: NOW, tripId: parsed1.trip.tripId })).body));
    expect(get.name).toBe('Campus Morning');
  });

  it('isolates two devices using identical clientMutationIds (EDGE #15)', async () => {
    const store = new InMemoryDocumentStore();
    const a1 = await seedDevice(store, 'device-alpha');
    const a2 = await seedDevice(store, 'device-beta');
    const body = JSON.stringify({
      clientMutationId: 'same-mut',
      name: 'Shared Local Name',
      timeZone: 'Asia/Kolkata',
      targetMs: TARGET,
      campusBufferMin: 10,
      outboundLegs: [],
      returnLegs: [],
      transfers: [],
    });

    const t1 = CreateTripResponseSchema.parse(JSON.parse((await handleCreateTrip({ store, auth: AUTH_CFG, authHeader: a1, nowMs: NOW, rawBody: body })).body)).trip;
    const t2 = CreateTripResponseSchema.parse(JSON.parse((await handleCreateTrip({ store, auth: AUTH_CFG, authHeader: a2, nowMs: NOW, rawBody: body })).body)).trip;
    expect(t1.tripId).not.toBe(t2.tripId);
    // Cross-owner read fails with 410/404 (not found in alpha's partition)
    const crossRead = await handleGetTrip({ store, auth: AUTH_CFG, authHeader: a1, nowMs: NOW, tripId: t2.tripId });
    expect(crossRead.statusCode).toBe(404);
  });

  it('handles stale baseRev with {applied:false, reason:"stale", currentRev} and never overwrites (spec 6.4)', async () => {
    const store = new InMemoryDocumentStore();
    const authHeader = await seedDevice(store, 'dev-1');
    const created = CreateTripResponseSchema.parse(
      JSON.parse(
        (
          await handleCreateTrip({
            store,
            auth: AUTH_CFG,
            authHeader,
            nowMs: NOW,
            rawBody: JSON.stringify({
              clientMutationId: 'm0',
              name: 'Trip',
              timeZone: 'Asia/Kolkata',
              targetMs: TARGET,
              campusBufferMin: 10,
              outboundLegs: [],
              returnLegs: [],
              transfers: [],
            }),
          })
        ).body,
      ),
    ).trip;

    const u1 = await handleUpdateTrip({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: created.tripId,
      rawBody: JSON.stringify({ clientMutationId: 'm1', baseRev: 0, campusBufferMin: 15 }),
    });
    expect(u1.statusCode).toBe(200);
    expect(JSON.parse(u1.body)).toEqual({ applied: true, id: created.tripId, revision: 1 });

    // Stale baseRev = 0 with a NEW mutation id -> 200 { applied: false, reason: 'stale', currentRev: 1 }
    const stale = await handleUpdateTrip({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: created.tripId,
      rawBody: JSON.stringify({ clientMutationId: 'm2', baseRev: 0, campusBufferMin: 20 }),
    });
    expect(stale.statusCode).toBe(200);
    expect(JSON.parse(stale.body)).toEqual({ applied: false, reason: 'stale', currentRev: 1 });

    // Replay of m1 returns { replayed: true, id, revision: 1 } even though stored rev is checked after MUT!
    const replay = await handleUpdateTrip({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: created.tripId,
      rawBody: JSON.stringify({ clientMutationId: 'm1', baseRev: 0, campusBufferMin: 15 }),
    });
    expect(replay.statusCode).toBe(200);
    expect(JSON.parse(replay.body)).toEqual({ replayed: true, id: created.tripId, revision: 1 });
  });

  it('rejects outbound structural leg edit with 422 while TRACKSTATE exists, allows return edit & target edit (spec 6.1, 6.5)', async () => {
    const store = new InMemoryDocumentStore();
    const authHeader = await seedDevice(store, 'dev-1');
    const trip = CreateTripResponseSchema.parse(
      JSON.parse(
        (
          await handleCreateTrip({
            store,
            auth: AUTH_CFG,
            authHeader,
            nowMs: NOW,
            rawBody: JSON.stringify({
              clientMutationId: 'm-init',
              name: 'Tracked Trip',
              timeZone: 'Asia/Kolkata',
              targetMs: TARGET,
              campusBufferMin: 10,
              outboundLegs: [makeLeg('out-1', 'outbound', 0)],
              returnLegs: [makeLeg('ret-1', 'return', 0)],
              transfers: [],
            }),
          })
        ).body,
      ),
    ).trip;

    // Simulate active TRACKSTATE
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk('dev-1'), sk: SK.TRACKSTATE },
        itemType: 'TRACKSTATE',
        item: { tripId: trip.tripId, generation: 1 },
      },
    ]);

    // Outbound structural edit -> 422
    const blocked = await handleReplaceLegs({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: trip.tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'm-struct',
        baseRev: 0,
        outboundLegs: [makeLeg('out-1', 'outbound', 0), makeLeg('out-2', 'outbound', 1)],
        returnLegs: [makeLeg('ret-1', 'return', 0)],
        transfers: [],
      }),
    });
    expect(blocked.statusCode).toBe(422);

    // Return-list edit while tracking -> allowed; bumps inputRevision, NOT structuralRev
    const retOk = await handleReplaceLegs({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: trip.tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'm-ret',
        baseRev: 0,
        outboundLegs: [makeLeg('out-1', 'outbound', 0)],
        returnLegs: [makeLeg('ret-1', 'return', 0), makeLeg('ret-2', 'return', 1)],
        transfers: [],
      }),
    });
    expect(retOk.statusCode).toBe(200);
    const updated = TripSchema.parse(JSON.parse((await handleGetTrip({ store, auth: AUTH_CFG, authHeader, nowMs: NOW, tripId: trip.tripId })).body));
    expect(updated.rev).toBe(1);
    expect(updated.inputRevision).toBe(1);
    expect(updated.structuralRev).toBe(0);
    expect(updated.returnLegs).toHaveLength(2);
  });

  it('replaces max 24 legs (coalescing retained ids) and rejects > 6 road legs per direction (spec 6.3)', async () => {
    const store = new InMemoryDocumentStore();
    const authHeader = await seedDevice(store, 'dev-1');
    const initialOut = Array.from({ length: 12 }, (_, i) => makeLeg(`o${i}`, 'outbound', i));
    const initialRet = Array.from({ length: 12 }, (_, i) => makeLeg(`r${i}`, 'return', i));

    const trip = CreateTripResponseSchema.parse(
      JSON.parse(
        (
          await handleCreateTrip({
            store,
            auth: AUTH_CFG,
            authHeader,
            nowMs: NOW,
            rawBody: JSON.stringify({
              clientMutationId: 'm-full',
              name: 'Full 24 Legs',
              timeZone: 'Asia/Kolkata',
              targetMs: TARGET,
              campusBufferMin: 10,
              outboundLegs: initialOut,
              returnLegs: initialRet,
              transfers: [],
            }),
          })
        ).body,
      ),
    ).trip;

    // 7 road legs in one direction -> 422
    const tooManyRoad = await handleReplaceLegs({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: trip.tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'm-7road',
        baseRev: 0,
        outboundLegs: Array.from({ length: 7 }, (_, i) => makeLeg(`rd${i}`, 'outbound', i, 'road_drive')),
        returnLegs: [],
        transfers: [],
      }),
    });
    expect(tooManyRoad.statusCode).toBe(422);

    // Full replace keeping 2 retained ids + replacing the rest -> coalesced cleanly (no duplicate key error!)
    const nextOut = [makeLeg('o0', 'outbound', 0, 'gtfs_bus'), ...Array.from({ length: 11 }, (_, i) => makeLeg(`no${i}`, 'outbound', i + 1))];
    const nextRet = [makeLeg('r0', 'return', 0, 'gtfs_bus'), ...Array.from({ length: 11 }, (_, i) => makeLeg(`nr${i}`, 'return', i + 1))];
    const ok = await handleReplaceLegs({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: trip.tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'm-rep-24',
        baseRev: 0,
        outboundLegs: nextOut,
        returnLegs: nextRet,
        transfers: [],
      }),
    });
    expect(ok.statusCode).toBe(200);
    const reloaded = TripSchema.parse(JSON.parse((await handleGetTrip({ store, auth: AUTH_CFG, authHeader, nowMs: NOW, tripId: trip.tripId })).body));
    expect(reloaded.outboundLegs).toHaveLength(12);
    expect(reloaded.returnLegs).toHaveLength(12);
  });

  it('duplicates trip with fresh deterministic id & cleared choice, and deletes trip cleanly via internal erase callback (spec 6.5, 5.2)', async () => {
    const store = new InMemoryDocumentStore();
    const authHeader = await seedDevice(store, 'dev-1');
    const trip = CreateTripResponseSchema.parse(
      JSON.parse(
        (
          await handleCreateTrip({
            store,
            auth: AUTH_CFG,
            authHeader,
            nowMs: NOW,
            rawBody: JSON.stringify({
              clientMutationId: 'm-orig',
              name: 'Daily',
              timeZone: 'Asia/Kolkata',
              targetMs: TARGET,
              campusBufferMin: 10,
              outboundLegs: [makeLeg('o1', 'outbound', 0)],
              returnLegs: [],
              transfers: [],
            }),
          })
        ).body,
      ),
    ).trip;

    const dup = CreateTripResponseSchema.parse(
      JSON.parse(
        (
          await handleDuplicateTrip({
            store,
            auth: AUTH_CFG,
            authHeader,
            nowMs: NOW,
            tripId: trip.tripId,
            rawBody: JSON.stringify({ clientMutationId: 'm-dup', newTargetMs: TARGET + 86_400_000 }),
          })
        ).body,
      ),
    ).trip;
    expect(dup.tripId).not.toBe(trip.tripId);
    expect(dup.targetMs).toBe(TARGET + 86_400_000);
    expect(dup.rev).toBe(0);
    expect(dup.planRevision).toBe(0);

    let erasedTripId: string | null = null;
    const del = await handleDeleteTrip({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: trip.tripId,
      invokeTrackerEraseTrip: async (_dev, tid) => {
        erasedTripId = tid;
      },
    });
    expect(del.statusCode).toBe(200);
    expect(erasedTripId).toBe(trip.tripId);

    // Writing to deleted trip returns 410 GONE (spec 6.4)
    const writeAfterDelete = await handleUpdateTrip({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: trip.tripId,
      rawBody: JSON.stringify({ clientMutationId: 'm-after-del', baseRev: 0, name: 'Ghost' }),
    });
    expect(writeAfterDelete.statusCode).toBe(410);
  });
});

