import { describe, expect, it } from 'vitest';
import {
  InMemoryDocumentStore,
  SK,
  computeAlertId,
  devicePk,
  tripPk,
  workPk,
  type TxAction,
} from '@winterwise/shared';
import { handleTrackerTick, type TrackerTickDeps } from '../src/index';

const SERVER_KEY = 'delivery-edges-server-key-32byte';
const DEVICE_ID = 'd'.repeat(32);
const TRIP_ID = 'abcdefghijklmnopqrstuvwxyz';
const T0 = Date.parse('2026-12-20T08:00:00+05:30');
const TARGET = Date.parse('2026-12-20T08:15:00+05:30');

describe('tracker-tick C4-C5 delivery edges and 19-item worst-case commit', () => {
  it('commits exactly 19 items in worst case (12 changed legs + RUN + PROFILE + HEADER + SNAP# + NOTIF# + WORK#SEND + PROGRESS)', async () => {
    const store = new InMemoryDocumentStore();
    const pk = tripPk(DEVICE_ID, TRIP_ID);
    const legs = Array.from({ length: 12 }, (_, idx) => ({
      legId: `leg-${idx}`,
      direction: 'outbound' as const,
      order: idx,
      mode: 'metro' as const,
      source: 'metro' as const,
      label: `Leg ${idx}`,
      scheduledDurationMin: 10,
      delayTypMin: 1,
      delayMaxMin: 6,
    }));

    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk(DEVICE_ID), sk: SK.PROFILE },
        itemType: 'PROFILE',
        item: { deviceId: DEVICE_ID, status: 'active', tokenVersion: 1 },
      },
      {
        kind: 'put',
        key: { pk, sk: SK.HEADER },
        itemType: 'HEADER',
        item: { tripId: TRIP_ID, structuralRev: 1 },
      },
      {
        kind: 'put',
        key: { pk, sk: SK.RUN },
        itemType: 'RUN',
        item: {
          owner: DEVICE_ID,
          tripId: TRIP_ID,
          state: 'ACTIVE',
          generation: 1,
          epoch: 0,
          manualRev: 0,
          structuralRev: 1,
          seed: 'commit-19',
          w: 0,
          chosenDepartureMs: T0,
          targetMs: TARGET,
          horizonMs: TARGET + 30 * 60_000,
          campusBufferMin: 0,
          marginMin: 0,
          label: 'live',
          modelVersion: 'v3.7',
          failStreak: 0,
          riskLatched: false,
          episode: 0,
          alertOrdinal: 0,
          outboundLegs: legs,
          transfers: [],
          timetables: [],
        },
      },
      {
        kind: 'put',
        key: { pk, sk: SK.PROGRESS },
        itemType: 'PROGRESS',
        item: { live: { legId: 'leg-0', startedAtMs: T0, observedAtMs: T0, source: 'official_live' } },
      },
    ]);

    const txSizes: number[] = [];
    const spyingStore: InMemoryDocumentStore = Object.create(store);
    spyingStore.transactWrite = async (actions: TxAction[]) => {
      txSizes.push(actions.length);
      return store.transactWrite(actions);
    };

    const res = await handleTrackerTick(
      {
        store: spyingStore,
        serverKey: SERVER_KEY,
        routes: { fetchRoadLeg: async () => null },
        liveFeed: {
          fetchLegStatus: async (_, nowMs) => ({
            freshness: 'fresh',
            movement: 'moving',
            schedule: 'delayed',
            observedAtMs: nowMs,
            reportedLateMin: 5,
            source: 'official_live',
          }),
        },
        delivery: {
          sendWebPush: async () => ({ status: 'sent' }),
          publishSns: async () => ({ status: 'sent' }),
        },
        trackerApi: { stop: async () => {}, endTrip: async () => {} },
        nowMs: () => T0,
      },
      { deviceId: DEVICE_ID, tripId: TRIP_ID, generation: 1, scheduledTimeMs: T0 },
    );

    expect(res.outcome).toBe('committed');
    expect(txSizes).toContain(19);
    expect(res.alertId).toBe(computeAlertId(SERVER_KEY, DEVICE_ID, TRIP_ID, 1, 0, 1, 1));
  });

  it('expires alerts past 10 min, cancels on stopped run, reclaims expired SENDING lease, retries FAILED x3, and never fetches on maintenance', async () => {
    const store = new InMemoryDocumentStore();
    const pk = tripPk(DEVICE_ID, TRIP_ID);
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk, sk: SK.RUN },
        itemType: 'RUN',
        item: { owner: DEVICE_ID, tripId: TRIP_ID, state: 'ACTIVE', generation: 1, epoch: 0 },
      },
      {
        kind: 'put',
        key: { pk: devicePk(DEVICE_ID), sk: SK.push('p404') },
        itemType: 'PUSH#',
        item: { id: 'p404', endpoint: 'https://push.example/404', keys: { p256dh: 'p', auth: 'a' } },
      },
      {
        kind: 'put',
        key: { pk: devicePk(DEVICE_ID), sk: SK.push('pflaky') },
        itemType: 'PUSH#',
        item: { id: 'pflaky', endpoint: 'https://push.example/flaky', keys: { p256dh: 'p', auth: 'a' } },
      },
    ]);

    let now = T0;
    let routeCalls = 0;
    let feedCalls = 0;
    let flakyAttempts = 0;
    let snsSent = 0;

    const deps: TrackerTickDeps = {
      store,
      serverKey: SERVER_KEY,
      routes: { fetchRoadLeg: async () => { routeCalls++; return null; } },
      liveFeed: { fetchLegStatus: async () => { feedCalls++; return null; } },
      delivery: {
        sendWebPush: async ({ subscriptionId }) => {
          if (subscriptionId === 'p404') return { status: 'gone', statusCode: 404 };
          flakyAttempts++;
          return { status: 'failed', error: 'timeout' };
        },
        publishSns: async () => { snsSent++; return { status: 'sent' }; },
      },
      trackerApi: { stop: async () => {}, endTrip: async () => {} },
      nowMs: () => now,
    };

    // 1. Mixed destinations: 404 deletes sub, SNS succeeds independently, expired SENDING reclaimed, flaky retries x3 with backoff
    const a1 = 'alert-mixed';
    const w1 = SK.work(DEVICE_ID, TRIP_ID, 1, a1);
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk, sk: SK.notif(a1) },
        itemType: 'NOTIF#',
        item: {
          alertId: a1,
          tripId: TRIP_ID,
          generation: 1,
          epoch: 0,
          createdAtMs: T0,
          expiresAtMs: T0 + 10 * 60_000,
          band: 'At risk',
          deliveryRev: 0,
          destinations: {
            sns: { status: 'SENDING', attempts: 0, owner: 'dead-worker', leaseExpiresAtMs: T0 - 1, updatedAtMs: T0 - 31_000 },
            'push:p404': { status: 'PENDING', attempts: 0, updatedAtMs: T0 },
            'push:pflaky': { status: 'PENDING', attempts: 0, updatedAtMs: T0 },
          },
        },
      },
      {
        kind: 'put',
        key: { pk: workPk('SEND'), sk: w1 },
        itemType: 'WORK#SEND',
        item: { owner: DEVICE_ID, tripId: TRIP_ID, generation: 1, alertId: a1, job: a1 },
      },
    ]);

    await handleTrackerTick(deps, { kind: 'maintenance' });
    expect(snsSent).toBe(1); // reclaimed expired SENDING lease!
    expect(await store.get({ pk: devicePk(DEVICE_ID), sk: SK.push('p404') })).toBeNull();
    expect(flakyAttempts).toBe(1);
    // Still not terminal -> WORK#SEND remains!
    expect(await store.get({ pk: workPk('SEND'), sk: w1 })).not.toBeNull();

    // Advance 31s -> attempt #2
    now = T0 + 31_000;
    await handleTrackerTick(deps, { kind: 'maintenance' });
    expect(flakyAttempts).toBe(2);

    // Advance another 61s (backoff = 60s) -> attempt #3 (exhausted -> WORK#SEND deleted!)
    now = T0 + 92_000;
    await handleTrackerTick(deps, { kind: 'maintenance' });
    expect(flakyAttempts).toBe(3);
    expect(await store.get({ pk: workPk('SEND'), sk: w1 })).toBeNull();

    // 2. Expired alert (> 10 min) never sends and cleans up WORK#SEND
    const aExp = 'alert-exp';
    const wExp = SK.work(DEVICE_ID, TRIP_ID, 1, aExp);
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk, sk: SK.notif(aExp) },
        itemType: 'NOTIF#',
        item: {
          alertId: aExp,
          tripId: TRIP_ID,
          generation: 1,
          epoch: 0,
          createdAtMs: T0,
          expiresAtMs: T0 + 10 * 60_000,
          band: 'At risk',
          deliveryRev: 0,
          destinations: { sns: { status: 'PENDING', attempts: 0, updatedAtMs: T0 } },
        },
      },
      {
        kind: 'put',
        key: { pk: workPk('SEND'), sk: wExp },
        itemType: 'WORK#SEND',
        item: { owner: DEVICE_ID, tripId: TRIP_ID, generation: 1, alertId: aExp, job: aExp },
      },
    ]);
    now = T0 + 11 * 60_000;
    await handleTrackerTick(deps, { kind: 'maintenance' });
    expect(snsSent).toBe(1); // NOT sent!
    expect(await store.get({ pk: workPk('SEND'), sk: wExp })).toBeNull();

    // 3. Stopped run cancels alert without sending and cleans up WORK#SEND
    await store.transactWrite([
      { kind: 'update', key: { pk, sk: SK.RUN }, itemType: 'RUN', set: { state: 'STOPPED' } },
      {
        kind: 'put',
        key: { pk, sk: SK.notif('alert-cancel') },
        itemType: 'NOTIF#',
        item: {
          alertId: 'alert-cancel',
          tripId: TRIP_ID,
          generation: 1,
          epoch: 0,
          createdAtMs: now,
          expiresAtMs: now + 10 * 60_000,
          band: 'At risk',
          deliveryRev: 0,
          destinations: { sns: { status: 'PENDING', attempts: 0, updatedAtMs: now } },
        },
      },
      {
        kind: 'put',
        key: { pk: workPk('SEND'), sk: SK.work(DEVICE_ID, TRIP_ID, 1, 'alert-cancel') },
        itemType: 'WORK#SEND',
        item: { owner: DEVICE_ID, tripId: TRIP_ID, generation: 1, alertId: 'alert-cancel', job: 'alert-cancel' },
      },
    ]);
    await handleTrackerTick(deps, { kind: 'maintenance' });
    expect(snsSent).toBe(1); // NOT sent!
    expect(await store.queryPrefix(workPk('SEND'), '')).toEqual([]);

    // Maintenance input NEVER called routes or live feed
    expect(routeCalls).toBe(0);
    expect(feedCalls).toBe(0);
  });
});
