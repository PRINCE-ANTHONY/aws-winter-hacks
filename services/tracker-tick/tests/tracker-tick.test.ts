import { describe, expect, it } from 'vitest';
import {
  InMemoryDocumentStore,
  SK,
  devicePk,
  tripPk,
  workPk,
} from '@winterwise/shared';
import {
  handleTrackerTick,
  type DeliveryPort,
  type RoutesEstimate,
  type TrackerTickDeps,
} from '../src/index';

const SERVER_KEY = 'tick-test-server-key-32-bytes-long';
const DEVICE_ID = 'd'.repeat(32);
const TRIP_ID = 'abcdefghijklmnopqrstuvwxyz';
const T0 = Date.parse('2026-12-20T08:00:00+05:30');
const TARGET = Date.parse('2026-12-20T08:20:00+05:30');

async function seedActiveRun(
  store: InMemoryDocumentStore,
  opts?: {
    roadLeg?: boolean;
    lateReport?: boolean;
    pushSub?: boolean;
    horizonMs?: number;
  },
) {
  const pk = tripPk(DEVICE_ID, TRIP_ID);
  const actions: Parameters<InMemoryDocumentStore['transactWrite']>[0] = [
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
        seed: 'tick-seed-1',
        w: 0,
        chosenDepartureMs: T0,
        targetMs: TARGET,
        horizonMs: opts?.horizonMs ?? TARGET + 30 * 60_000,
        campusBufferMin: 0,
        marginMin: 0,
        label: 'live',
        modelVersion: 'v3.7',
        failStreak: 0,
        riskLatched: false,
        episode: 0,
        alertOrdinal: 0,
        outboundLegs: [
          opts?.roadLeg
            ? {
                legId: 'car-1',
                direction: 'outbound',
                order: 0,
                mode: 'car',
                source: 'road_drive',
                label: 'Drive',
              }
            : {
                legId: 'metro-1',
                direction: 'outbound',
                order: 0,
                mode: 'metro',
                source: 'metro',
                label: 'Metro',
                scheduledDurationMin: opts?.lateReport ? 30 : 10,
                delayTypMin: 1,
                delayMaxMin: 6,
              },
        ],
        transfers: [],
        timetables: [],
      },
    },
  ];
  if (opts?.pushSub) {
    actions.push({
      kind: 'put',
      key: { pk: devicePk(DEVICE_ID), sk: SK.push('sub1') },
      itemType: 'PUSH#',
      item: {
        id: 'sub1',
        endpoint: 'https://push.example/1',
        keys: { p256dh: 'p', auth: 'a' },
      },
    });
  }
  await store.transactWrite(actions);
}

describe('tracker-tick lease, 19-item commit, guard failures, delivery recovery (spec 9.1-9.2)', () => {
  it('commits snapshot once for duplicate/overlapping ticks and ignores events older than 120s', async () => {
    const store = new InMemoryDocumentStore();
    await seedActiveRun(store);
    const deps: TrackerTickDeps = {
      store,
      serverKey: SERVER_KEY,
      routes: { fetchRoadLeg: async () => null },
      liveFeed: { fetchLegStatus: async () => null },
      delivery: {
        sendWebPush: async () => ({ status: 'sent' }),
        publishSns: async () => ({ status: 'sent' }),
      },
      trackerApi: { stop: async () => {}, endTrip: async () => {} },
      nowMs: () => T0,
    };

    const stale = await handleTrackerTick(deps, {
      deviceId: DEVICE_ID,
      tripId: TRIP_ID,
      generation: 1,
      scheduledTimeMs: T0 - 121_000,
    });
    expect(stale.outcome).toBe('ignored_stale_event');

    const first = await handleTrackerTick(deps, {
      deviceId: DEVICE_ID,
      tripId: TRIP_ID,
      generation: 1,
      scheduledTimeMs: T0,
    });
    expect(first.outcome).toBe('committed');

    const dup = await handleTrackerTick(deps, {
      deviceId: DEVICE_ID,
      tripId: TRIP_ID,
      generation: 1,
      scheduledTimeMs: T0,
    });
    expect(dup.outcome).toBe('skipped_watermark');

    const snaps = await store.queryPrefix(tripPk(DEVICE_ID, TRIP_ID), 'SNAP#');
    expect(snaps).toHaveLength(1);
  });

  it('recomputes once when manual report lands between claim and commit, preserving manual map', async () => {
    const store = new InMemoryDocumentStore();
    await seedActiveRun(store, { roadLeg: false });
    let injected = false;
    const pk = tripPk(DEVICE_ID, TRIP_ID);

    const deps: TrackerTickDeps = {
      store,
      serverKey: SERVER_KEY,
      routes: { fetchRoadLeg: async () => null },
      liveFeed: {
        fetchLegStatus: async (legId, nowMs) => {
          if (!injected) {
            injected = true;
            // Simulate concurrent manual report landing between claim and commit!
            await store.transactWrite([
              {
                kind: 'update',
                key: { pk, sk: SK.RUN },
                itemType: 'RUN',
                set: { manualRev: 1 },
              },
              {
                kind: 'update',
                key: { pk, sk: SK.track(1, 0, legId) },
                itemType: 'TRACK#',
                set: {},
                setNested: {
                  manual: { eventTimeMs: nowMs, reportedLateMin: 25, source: 'manual' },
                },
              },
            ]);
          }
          return {
            freshness: 'fresh',
            movement: 'moving',
            schedule: 'on_time',
            observedAtMs: nowMs - 60_000,
            source: 'official_live',
          };
        },
      },
      delivery: {
        sendWebPush: async () => ({ status: 'sent' }),
        publishSns: async () => ({ status: 'sent' }),
      },
      trackerApi: { stop: async () => {}, endTrip: async () => {} },
      nowMs: () => T0,
    };

    const res = await handleTrackerTick(deps, {
      deviceId: DEVICE_ID,
      tripId: TRIP_ID,
      generation: 1,
      scheduledTimeMs: T0,
    });
    expect(res.outcome).toBe('recomputed_and_committed');
    // Both live and manual maps exist on TRACK# (neither overwrote the other!)
    const track = await store.get({ pk, sk: SK.track(1, 0, 'metro-1') });
    expect((track?.manual as { reportedLateMin?: number })?.reportedLateMin).toBe(25);
    expect((track?.live as { source?: string })?.source).toBe('official_live');
    // Manual delay (25 min) drove on-time probability down to 0!
    expect(res.p).toBe(0);
  });

  it('stops run visibly after 2 consecutive PROFILE/HEADER guard failures', async () => {
    const store = new InMemoryDocumentStore();
    await seedActiveRun(store);
    const stops: string[] = [];
    // Bump HEADER.structuralRev to cause guard failure
    await store.transactWrite([
      {
        kind: 'update',
        key: { pk: tripPk(DEVICE_ID, TRIP_ID), sk: SK.HEADER },
        itemType: 'HEADER',
        set: { structuralRev: 99 },
      },
    ]);

    const deps: TrackerTickDeps = {
      store,
      serverKey: SERVER_KEY,
      routes: { fetchRoadLeg: async () => null },
      liveFeed: { fetchLegStatus: async () => null },
      delivery: {
        sendWebPush: async () => ({ status: 'sent' }),
        publishSns: async () => ({ status: 'sent' }),
      },
      trackerApi: {
        stop: async ({ reason }) => {
          stops.push(reason);
        },
        endTrip: async () => {},
      },
      nowMs: () => T0,
    };

    const f1 = await handleTrackerTick(deps, { deviceId: DEVICE_ID, tripId: TRIP_ID, generation: 1, scheduledTimeMs: T0 });
    expect(f1.outcome).toBe('stopped_guard_failure');
    expect(f1.failStreak).toBe(1);
    expect(stops).toHaveLength(0);

    const f2 = await handleTrackerTick(deps, { deviceId: DEVICE_ID, tripId: TRIP_ID, generation: 1, scheduledTimeMs: T0 + 60_000 });
    expect(f2.outcome).toBe('stopped_guard_failure');
    expect(f2.failStreak).toBe(2);
    expect(stops).toEqual(['tracking stopped: trip changed or deleted']);
  });

  it('creates NOTIF# + WORK#SEND, drains once across two concurrent drainers, removes 410 push sub, deletes WORK#SEND', async () => {
    const store = new InMemoryDocumentStore();
    await seedActiveRun(store, { lateReport: true, pushSub: true });
    let snsCalls = 0;
    let pushCalls = 0;
    const delivery: DeliveryPort = {
      sendWebPush: async () => {
        pushCalls++;
        return { status: 'gone', statusCode: 410 };
      },
      publishSns: async () => {
        snsCalls++;
        return { status: 'sent' };
      },
    };
    const deps: TrackerTickDeps = {
      store,
      serverKey: SERVER_KEY,
      routes: { fetchRoadLeg: async () => null },
      liveFeed: {
        fetchLegStatus: async (_, nowMs) => ({
          freshness: 'fresh',
          movement: 'moving',
          schedule: 'delayed',
          observedAtMs: nowMs,
          reportedLateMin: 20,
          source: 'official_live',
        }),
      },
      delivery,
      trackerApi: { stop: async () => {}, endTrip: async () => {} },
      nowMs: () => T0,
    };

    // Seed live progress so bandOnly=false and alert emits
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: tripPk(DEVICE_ID, TRIP_ID), sk: SK.PROGRESS },
        itemType: 'PROGRESS',
        item: { live: { legId: 'metro-1', startedAtMs: T0, observedAtMs: T0, source: 'official_live' } },
      },
    ]);

    const res = await handleTrackerTick(deps, {
      deviceId: DEVICE_ID,
      tripId: TRIP_ID,
      generation: 1,
      scheduledTimeMs: T0,
    });
    expect(res.outcome).toBe('committed');
    expect(res.alertId).toBeDefined();
    expect(snsCalls).toBe(1);
    expect(pushCalls).toBe(1);
    // 410 deleted the push subscription and terminal WORK#SEND was deleted
    expect(await store.get({ pk: devicePk(DEVICE_ID), sk: SK.push('sub1') })).toBeNull();
    expect(await store.queryPrefix(workPk('SEND'), '')).toEqual([]);

    // Crash recovery test: put a PENDING WORK#SEND + NOTIF#, run two concurrent maintenance drainers
    snsCalls = 0;
    const crashAlertId = 'crash-alert-1';
    const workSk = SK.work(DEVICE_ID, TRIP_ID, 1, crashAlertId);
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: tripPk(DEVICE_ID, TRIP_ID), sk: SK.notif(crashAlertId) },
        itemType: 'NOTIF#',
        item: {
          alertId: crashAlertId,
          tripId: TRIP_ID,
          generation: 1,
          epoch: 0,
          createdAtMs: T0,
          expiresAtMs: T0 + 10 * 60_000,
          band: 'At risk',
          deliveryRev: 0,
          destinations: {
            sns: { status: 'PENDING', attempts: 0, updatedAtMs: T0 },
          },
        },
      },
      {
        kind: 'put',
        key: { pk: workPk('SEND'), sk: workSk },
        itemType: 'WORK#SEND',
        item: { owner: DEVICE_ID, tripId: TRIP_ID, generation: 1, alertId: crashAlertId, job: crashAlertId },
      },
    ]);

    await Promise.all([
      handleTrackerTick(deps, { kind: 'maintenance' }),
      handleTrackerTick(deps, { kind: 'maintenance' }),
    ]);
    expect(snsCalls).toBe(1); // two drainers sent EXACTLY once!
    expect(await store.queryPrefix(workPk('SEND'), '')).toEqual([]);
  });

  it('cold container fetches missing Routes values regardless of 5-min throttle and reuses warm cache', async () => {
    const store = new InMemoryDocumentStore();
    await seedActiveRun(store, { roadLeg: true });
    let fetchCount = 0;
    const cache = new Map<string, RoutesEstimate>();
    let now = T0;
    const deps: TrackerTickDeps = {
      store,
      serverKey: SERVER_KEY,
      routesMemoryCache: cache,
      routes: {
        fetchRoadLeg: async (_legId, reqTime) => {
          fetchCount++;
          expect(reqTime).toBeGreaterThanOrEqual(now + 60_000);
          return { mMin: 12, maxMin: 20, fetchedAtMs: now };
        },
      },
      liveFeed: { fetchLegStatus: async () => null },
      delivery: {
        sendWebPush: async () => ({ status: 'sent' }),
        publishSns: async () => ({ status: 'sent' }),
      },
      trackerApi: { stop: async () => {}, endTrip: async () => {} },
      nowMs: () => now,
    };

    // Cold container fetch #1
    await handleTrackerTick(deps, { deviceId: DEVICE_ID, tripId: TRIP_ID, generation: 1, scheduledTimeMs: now });
    expect(fetchCount).toBe(1);

    // 2 min later: warm cache reused -> still 1 fetch
    now = T0 + 2 * 60_000;
    await handleTrackerTick(deps, { deviceId: DEVICE_ID, tripId: TRIP_ID, generation: 1, scheduledTimeMs: now });
    expect(fetchCount).toBe(1);

    // 6 min later: stale cache -> refetched (2 fetches)
    now = T0 + 6 * 60_000;
    await handleTrackerTick(deps, { deviceId: DEVICE_ID, tripId: TRIP_ID, generation: 1, scheduledTimeMs: now });
    expect(fetchCount).toBe(2);
  });

  it('ends trip via tracker-api endTrip when now >= target + 30 min', async () => {
    const store = new InMemoryDocumentStore();
    await seedActiveRun(store, { horizonMs: T0 });
    const ended: string[] = [];
    const res = await handleTrackerTick(
      {
        store,
        serverKey: SERVER_KEY,
        routes: { fetchRoadLeg: async () => null },
        liveFeed: { fetchLegStatus: async () => null },
        delivery: { sendWebPush: async () => ({ status: 'sent' }), publishSns: async () => ({ status: 'sent' }) },
        trackerApi: { stop: async () => {}, endTrip: async ({ reason }) => void ended.push(reason) },
        nowMs: () => T0,
      },
      { deviceId: DEVICE_ID, tripId: TRIP_ID, generation: 1, scheduledTimeMs: T0 },
    );
    expect(res.outcome).toBe('ended_trip');
    expect(ended).toEqual(['horizon_reached']);
  });
});
