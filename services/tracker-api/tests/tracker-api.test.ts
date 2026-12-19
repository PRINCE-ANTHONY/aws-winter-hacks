import { describe, expect, it } from 'vitest';
import {
  InMemoryDocumentStore,
  SK,
  TransactionCancelledError,
  assertWriteAllowed,
  devicePk,
  deriveTripId,
  formatScheduleName,
  profileActiveCheck,
  shortOwnerHash,
  signAccessToken,
  slotPk,
  tripPk,
  workPk,
} from '@winterwise/shared';
import {
  InMemoryScheduler,
  handleDeletePushSubscription,
  handleGetFogModeStatus,
  handleInternalOp,
  handleReportLegDelay,
  handleStartFogMode,
  handleStopFogMode,
  handleSubscribePush,
  handleSwitchFogMode,
  handleUndoFogMode,
  handleUpdateProgress,
  trackerApiAllowList,
  type TrackerApiDeps,
} from '../src/index';

const AUTH_CFG = {
  secret: 'tracker-api-test-secret-at-least-32-bytes',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};
const SERVER_KEY = 'tracker-api-server-key-32-bytes-ok';
const BASE_TIME = Date.parse('2026-12-20T07:30:00+05:30');
const TARGET_TIME = Date.parse('2026-12-20T08:40:00+05:30');

async function seedTrip(
  store: InMemoryDocumentStore,
  deviceId = 'd'.repeat(32),
  tripId = deriveTripId(SERVER_KEY, deviceId, 'mut-seed-1'),
  opts?: { large?: boolean; withEphemeral?: boolean; tokenVersion?: number },
) {
  const tokenVersion = opts?.tokenVersion ?? 1;
  await store.transactWrite([
    {
      kind: 'put',
      key: { pk: devicePk(deviceId), sk: SK.PROFILE },
      itemType: 'PROFILE',
      item: { deviceId, status: 'active', tokenVersion, expireAt: BASE_TIME + 90 * 86_400_000 },
    },
    {
      kind: 'put',
      key: { pk: devicePk(deviceId), sk: SK.tripPointer(tripId) },
      itemType: 'TRIP#',
      item: { tripId, expireAt: TARGET_TIME + 7 * 86_400_000 },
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
        marginMin: 5,
        structuralRev: 1,
        inputRevision: 2,
        planRevision: 3,
        transfers: [],
        outboundLegs: [
          {
            legId: 'walk-1',
            direction: 'outbound',
            order: 0,
            mode: 'walk',
            source: 'walk',
            label: opts?.large ? 'x'.repeat(310 * 1024) : 'Walk to stop',
            scheduledDurationMin: 5,
            ...(opts?.withEphemeral ? { ephemeralM: 10, ephemeralMaxM: 20, polyline: 'secret' } : {}),
          },
        ],
      },
    },
    {
      kind: 'put',
      key: { pk: tripPk(deviceId, tripId), sk: SK.PLAN },
      itemType: 'PLAN',
      item: {
        tripId,
        inputRevision: 2,
        planRevision: 3,
        direction: 'outbound',
        dataTimeMs: BASE_TIME,
        modelVersion: 'v3.7',
        chosenDepartureMs: Date.parse('2026-12-20T07:55:00+05:30'),
        qualityLabel: 'schedule_only',
        w: 0.12,
        wQuality: 'full',
        seed: 'seed-1',
        timetables: [],
      },
    },
  ]);

  const token = signAccessToken(AUTH_CFG, { deviceId, tokenVersion, issuedAtMs: BASE_TIME });
  return { deviceId, tripId, authHeader: `Bearer ${token}` };
}

function makeDeps(store: InMemoryDocumentStore, scheduler: InMemoryScheduler, now = BASE_TIME): TrackerApiDeps {
  return {
    store,
    auth: AUTH_CFG,
    serverKey: SERVER_KEY,
    scheduler,
    tripScheduleGroup: 'winterwise-trips-dev',
    tickTargetArn: 'arn:aws:lambda:ap-south-1:000000000000:function:winterwise-tracker-tick-dev',
    nowMs: () => now,
  };
}

describe('tracker-api lifecycle, races, manual reports, internal ops (spec 5.1, 5.2, 9.3)', () => {
  it('starts tracking with 7-item txn, strips ephemeral Google fields, creates <=46-char schedule with full deviceId', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deps = makeDeps(store, scheduler);
    const { deviceId, tripId, authHeader } = await seedTrip(store, undefined, undefined, { withEphemeral: true });

    const res = await handleStartFogMode(deps, {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body).toMatchObject({ tripId, generation: 1, epoch: 0, state: 'ACTIVE', slotId: 1 });

    // Schedule name <= 46 chars and input holds full opaque deviceId
    const expectedName = formatScheduleName(shortOwnerHash(SERVER_KEY, deviceId), tripId, 1);
    expect(expectedName.length).toBeLessThanOrEqual(46);
    const sched = await scheduler.get('winterwise-trips-dev', expectedName);
    expect(sched?.input).toEqual({ deviceId, tripId, generation: 1 });
    expect(sched?.maximumRetryAttempts).toBe(0);
    expect(sched?.flexibleTimeWindowMode).toBe('OFF');
    expect(sched?.endDateMs).toBe(TARGET_TIME + 30 * 60_000);

    // RUN has zero persisted ephemeral Google fields
    const run = await store.get({ pk: tripPk(deviceId, tripId), sk: SK.RUN });
    const serialized = JSON.stringify(run);
    expect(serialized).not.toContain('ephemeralM');
    expect(serialized).not.toContain('ephemeralMaxM');
    expect(serialized).not.toContain('polyline');

    // Idempotent repeat start returns existing ACTIVE run without claiming a second slot
    const repeat = await handleStartFogMode(deps, {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
    });
    expect(JSON.parse(repeat.body).slotId).toBe(1);
    expect((await store.get({ pk: slotPk(2), sk: 'STATE' }))).toBeNull();

    // Stop releases slot, deletes schedule & DEVICE#id/TRACKSTATE (spec 6.2)
    expect((await store.get({ pk: devicePk(deviceId), sk: SK.TRACKSTATE }))?.tripId).toBe(tripId);
    expect(await store.get({ pk: tripPk(deviceId, tripId), sk: SK.TRACKSTATE })).toBeNull();

    // Starting a second trip on the same device while TRACKSTATE exists is rejected (409)
    const trip2 = await seedTrip(store, deviceId, deriveTripId(SERVER_KEY, deviceId, 'mut-seed-2'));
    const secondRes = await handleStartFogMode(deps, {
      authorization: trip2.authHeader,
      tripId: trip2.tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
    });
    expect(secondRes.statusCode).toBe(409);

    const stopRes = await handleStopFogMode(deps, { authorization: authHeader, tripId });
    expect(stopRes.statusCode).toBe(200);
    expect(await scheduler.get('winterwise-trips-dev', expectedName)).toBeNull();
    expect(await store.get({ pk: devicePk(deviceId), sk: SK.TRACKSTATE })).toBeNull();
    expect((await store.get({ pk: slotPk(1), sk: 'STATE' }))?.state).toBe('free');
  });

  it('refuses trips larger than 300 KB with 422 and enforces 5-slot demo capacity', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deps = makeDeps(store, scheduler);

    // > 300 KB -> 422
    const big = await seedTrip(store, 'b'.repeat(32), deriveTripId(SERVER_KEY, 'b'.repeat(32), 'big'), { large: true });
    const bigRes = await handleStartFogMode(deps, {
      authorization: big.authHeader,
      tripId: big.tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
    });
    expect(bigRes.statusCode).toBe(422);

    // 5 slots succeed, 6th gets 429
    for (let i = 1; i <= 5; i++) {
      const dev = String(i).repeat(32);
      const t = await seedTrip(store, dev, deriveTripId(SERVER_KEY, dev, `slot-${i}`));
      const r = await handleStartFogMode(deps, {
        authorization: t.authHeader,
        tripId: t.tripId,
        rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
      });
      expect(r.statusCode).toBe(200);
      expect(JSON.parse(r.body).slotId).toBe(i);
    }
    const dev6 = '6'.repeat(32);
    const t6 = await seedTrip(store, dev6, deriveTripId(SERVER_KEY, dev6, 'slot-6'));
    const r6 = await handleStartFogMode(deps, {
      authorization: t6.authHeader,
      tripId: t6.tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
    });
    expect(r6.statusCode).toBe(429);
  });

  it('start vs structural edit race: exactly one wins atomically (both interleavings)', async () => {
    // Interleaving A: structural edit commits between start's HEADER read and start's txn -> start loses with 409!
    {
      const store = new InMemoryDocumentStore();
      const scheduler = new InMemoryScheduler();
      const { deviceId, tripId, authHeader } = await seedTrip(store);
      const pk = tripPk(deviceId, tripId);

      let injected = false;
      const racingStore: typeof store = Object.create(store);
      racingStore.transactWrite = async (actions) => {
        if (!injected && actions.some((a) => a.itemType === 'TRACKSTATE')) {
          injected = true;
          // Structural edit wins first while start has already read structuralRev=1
          await store.transactWrite([
            {
              kind: 'conditionCheck',
              key: { pk: devicePk(deviceId), sk: SK.TRACKSTATE },
              itemType: 'TRACKSTATE',
              condition: { notExists: true },
            },
            {
              kind: 'update',
              key: { pk, sk: SK.HEADER },
              itemType: 'HEADER',
              set: { structuralRev: 2 },
            },
          ]);
        }
        return store.transactWrite(actions);
      };

      const startRes = await handleStartFogMode(makeDeps(racingStore, scheduler), {
        authorization: authHeader,
        tripId,
        rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
      });
      expect(startRes.statusCode).toBe(409);
      expect((await store.get({ pk, sk: SK.HEADER }))?.structuralRev).toBe(2);
      expect(await store.get({ pk: devicePk(deviceId), sk: SK.TRACKSTATE })).toBeNull();
    }

    // Interleaving B: start commits TRACKSTATE first -> structural edit fails!
    {
      const store = new InMemoryDocumentStore();
      const scheduler = new InMemoryScheduler();
      const { deviceId, tripId, authHeader } = await seedTrip(store);
      const pk = tripPk(deviceId, tripId);

      const startRes = await handleStartFogMode(makeDeps(store, scheduler), {
        authorization: authHeader,
        tripId,
        rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
      });
      expect(startRes.statusCode).toBe(200);

      await expect(
        store.transactWrite([
          {
            kind: 'conditionCheck',
            key: { pk: devicePk(deviceId), sk: SK.TRACKSTATE },
            itemType: 'TRACKSTATE',
            condition: { notExists: true },
          },
          {
            kind: 'update',
            key: { pk, sk: SK.HEADER },
            itemType: 'HEADER',
            set: { structuralRev: 2 },
          },
        ]),
      ).rejects.toThrow(TransactionCancelledError);
      expect((await store.get({ pk, sk: SK.HEADER }))?.structuralRev).toBe(1);
    }
  });

  it('handles switch/undo epochs, manual reports bumping manualRev, MUT replay/stale, and push CRUD', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deps = makeDeps(store, scheduler);
    const { deviceId, tripId, authHeader } = await seedTrip(store);

    await handleStartFogMode(deps, {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
    });

    // Manual report bumps manualRev 0 -> 1, writes TRACK#.manual only
    const repBody = JSON.stringify({
      clientMutationId: 'mut-rep-1',
      baseRev: 0,
      eventTimeMs: BASE_TIME + 60_000,
      reportedLateMin: 12,
    });
    const rep1 = await handleReportLegDelay(deps, {
      authorization: authHeader,
      tripId,
      legId: 'walk-1',
      rawBody: repBody,
    });
    expect(JSON.parse(rep1.body)).toEqual({ applied: true, id: 'walk-1', revision: 1 });

    // Replay returns replayed:true with same revision
    const repReplay = await handleReportLegDelay(deps, {
      authorization: authHeader,
      tripId,
      legId: 'walk-1',
      rawBody: repBody,
    });
    expect(JSON.parse(repReplay.body)).toEqual({ replayed: true, id: 'walk-1', revision: 1 });

    // Stale baseRev=0 with different mutationId returns stale
    const repStale = await handleReportLegDelay(deps, {
      authorization: authHeader,
      tripId,
      legId: 'walk-1',
      rawBody: JSON.stringify({
        clientMutationId: 'mut-rep-2',
        baseRev: 0,
        eventTimeMs: BASE_TIME + 120_000,
        reportedLateMin: 15,
      }),
    });
    expect(JSON.parse(repStale.body)).toEqual({ applied: false, reason: 'stale', currentRev: 1 });

    // Progress update with baseRev=1 bumps manualRev 1 -> 2
    const progRes = await handleUpdateProgress(deps, {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'mut-prog-1',
        baseRev: 1,
        legId: 'walk-1',
        eventTimeMs: BASE_TIME + 120_000,
        source: 'manual',
      }),
    });
    expect(JSON.parse(progRes.body)).toEqual({ applied: true, id: tripId, revision: 2 });

    // Status reflects tracks & manualRev
    const statusRes = await handleGetFogModeStatus(deps, { authorization: authHeader, tripId });
    expect(statusRes.statusCode).toBe(200);
    expect(JSON.parse(statusRes.body).tracks).toHaveLength(1);

    // Switch advances epoch 0 -> 1 and clears epoch 0 TRACK#/PROGRESS
    const swRes = await handleSwitchFogMode(deps, {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({ alternativeId: 'alt-1', stopIds: ['S1', 'S2'], confirmed: true }),
    });
    expect(JSON.parse(swRes.body).epoch).toBe(1);
    expect(await store.get({ pk: tripPk(deviceId, tripId), sk: SK.track(1, 0, 'walk-1') })).toBeNull();
    expect(await store.get({ pk: tripPk(deviceId, tripId), sk: SK.PROGRESS })).toBeNull();

    // Undo creates fresh epoch 2 and removes PLANSWITCH
    const undoRes = await handleUndoFogMode(deps, { authorization: authHeader, tripId });
    expect(JSON.parse(undoRes.body).epoch).toBe(2);
    expect(await store.get({ pk: tripPk(deviceId, tripId), sk: SK.PLANSWITCH })).toBeNull();

    // Push subscribe and delete
    const subRes = await handleSubscribePush(deps, {
      authorization: authHeader,
      rawBody: JSON.stringify({
        endpoint: 'https://push.example/sub/1',
        keys: { p256dh: 'k1', auth: 'a1' },
      }),
    });
    const subId = JSON.parse(subRes.body).id;
    expect((await handleDeletePushSubscription(deps, { authorization: authHeader, id: subId })).statusCode).toBe(200);
  });

  it('handles internal reconcile (idempotent), eraseTrip, eraseDevice, and rejects non-internal calls', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deps = makeDeps(store, scheduler);
    const { deviceId, tripId, authHeader } = await seedTrip(store);

    await expect(handleInternalOp(deps, { internal: false } as never)).rejects.toThrow(/FORBIDDEN/);

    await handleStartFogMode(deps, {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 2, expectedPlanRevision: 3 }),
    });
    await handleSubscribePush(deps, {
      authorization: authHeader,
      rawBody: JSON.stringify({ endpoint: 'https://push.example/sub/2', keys: { p256dh: 'k', auth: 'a' } }),
    });

    // Orphan schedule deleted by reconcile; active schedule KEPT even if sweep wrongly calls stop_orphan
    const activeName = formatScheduleName(shortOwnerHash(SERVER_KEY, deviceId), tripId, 1);
    const keepRes = await handleInternalOp(deps, {
      internal: true,
      op: 'reconcile',
      action: 'stop_orphan',
      scheduleName: activeName,
    });
    expect(keepRes.action).toBe('stop_orphan_kept');
    expect(await scheduler.get('winterwise-trips-dev', activeName)).not.toBeNull();

    // Missing schedule on active RUN recreated by reconcile
    await scheduler.delete('winterwise-trips-dev', activeName);
    const recRes = await handleInternalOp(deps, {
      internal: true,
      op: 'reconcile',
      action: 'recreate_schedule',
      deviceId,
      tripId,
      generation: 1,
    });
    expect(recRes.action).toBe('recreate_created');

    // Orphan schedule removed
    await scheduler.create({
      name: 'w-deadbeef00-orphan12345678901234567890-9',
      groupName: 'winterwise-trips-dev',
      targetArn: deps.tickTargetArn,
      input: { deviceId: 'missing', tripId: 'orphan12345678901234567890', generation: 9 },
      endDateMs: TARGET_TIME,
      maximumRetryAttempts: 0,
      flexibleTimeWindowMode: 'OFF',
    });
    const orphanRes = await handleInternalOp(deps, {
      internal: true,
      op: 'reconcile',
      action: 'stop_orphan',
      scheduleName: 'w-deadbeef00-orphan12345678901234567890-9',
    });
    expect(orphanRes.action).toBe('stop_orphan_deleted');

    // eraseDevice works even after PROFILE is deleting
    await store.transactWrite([
      {
        kind: 'update',
        key: { pk: devicePk(deviceId), sk: SK.PROFILE },
        itemType: 'PROFILE',
        set: { status: 'deleting', tokenVersion: 2 },
      },
    ]);
    await handleInternalOp(deps, { internal: true, op: 'eraseDevice', deviceId });
    expect(await store.get({ pk: tripPk(deviceId, tripId), sk: SK.RUN })).toBeNull();
    expect(await scheduler.get('winterwise-trips-dev', activeName)).toBeNull();
    expect(await store.queryPrefix(devicePk(deviceId), 'PUSH#')).toEqual([]);
    expect((await store.get({ pk: slotPk(1), sk: 'STATE' }))?.state).toBe('free');
    expect(await store.queryPrefix(workPk('SEND'), '')).toEqual([]);

    // Confirm allow-list blocks tick-only RUN fields, TRACK#.live, and put/update on delete-only cleanup types
    expect(() => assertWriteAllowed(trackerApiAllowList, { itemType: 'RUN', op: 'update', attributes: ['failStreak'] })).toThrow();
    expect(() => assertWriteAllowed(trackerApiAllowList, { itemType: 'TRACK#', op: 'update', attributes: ['live'] })).toThrow();
    for (const itemType of ['WORK#SEND', 'SNAP#', 'NOTIF#']) {
      expect(() => assertWriteAllowed(trackerApiAllowList, { itemType, op: 'put' })).toThrow();
      expect(() => assertWriteAllowed(trackerApiAllowList, { itemType, op: 'update' })).toThrow();
      expect(() => assertWriteAllowed(trackerApiAllowList, { itemType, op: 'delete' })).not.toThrow();
    }
  });
});
