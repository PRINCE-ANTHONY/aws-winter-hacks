import { describe, expect, it } from 'vitest';
import {
  InMemoryDocumentStore,
  SK,
  devicePk,
  deriveTripId,
  formatScheduleName,
  shortOwnerHash,
  signAccessToken,
  slotPk,
  tripPk,
} from '@winterwise/shared';
import {
  InMemoryScheduler,
  handleGetFogModeStatus,
  handleInternalOp,
  handleReportLegDelay,
  handleStartFogMode,
  handleSwitchFogMode,
  handleUndoFogMode,
  type TrackerApiDeps,
} from '../src/index';

const AUTH_CFG = {
  secret: 'tracker-races-secret-at-least-32-bytes-ok',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};
const SERVER_KEY = 'tracker-races-server-key-32-bytes!';
const BASE_TIME = Date.parse('2026-12-20T07:30:00+05:30');
const TARGET_TIME = Date.parse('2026-12-20T08:40:00+05:30');

async function seedDeviceTrip(store: InMemoryDocumentStore, deviceId: string, label = 't1') {
  const tripId = deriveTripId(SERVER_KEY, deviceId, label);
  await store.transactWrite([
    {
      kind: 'put',
      key: { pk: devicePk(deviceId), sk: SK.PROFILE },
      itemType: 'PROFILE',
      item: { deviceId, status: 'active', tokenVersion: 1, expireAt: BASE_TIME + 90 * 86_400_000 },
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
        marginMin: 0,
        structuralRev: 0,
        inputRevision: 0,
        planRevision: 1,
        transfers: [],
        outboundLegs: [
          { legId: 'l1', direction: 'outbound', order: 0, mode: 'walk', source: 'walk', label: 'Walk', scheduledDurationMin: 5 },
        ],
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
        chosenDepartureMs: BASE_TIME + 20 * 60_000,
        qualityLabel: 'schedule_only',
        w: 0,
        wQuality: 'none',
        seed: 'race-seed',
        timetables: [],
      },
    },
  ]);
  const token = signAccessToken(AUTH_CFG, { deviceId, tokenVersion: 1, issuedAtMs: BASE_TIME });
  return { tripId, authHeader: `Bearer ${token}` };
}

function depsFor(store: InMemoryDocumentStore, scheduler: InMemoryScheduler): TrackerApiDeps {
  return {
    store,
    auth: AUTH_CFG,
    serverKey: SERVER_KEY,
    scheduler,
    tripScheduleGroup: 'winterwise-trips-dev',
    tickTargetArn: 'arn:aws:lambda:ap-south-1:000000000000:function:winterwise-tracker-tick-dev',
    nowMs: () => BASE_TIME,
  };
}

describe('tracker-api C4-C5 races and privacy hardening', () => {
  it('start vs stop race: if stop wins before promote, start deletes schedule and leaves no orphan', async () => {
    const store = new InMemoryDocumentStore();
    const baseScheduler = new InMemoryScheduler();
    const deviceId = 'a'.repeat(32);
    const { tripId, authHeader } = await seedDeviceTrip(store, deviceId, 'start-stop');
    const deps = depsFor(store, baseScheduler);

    // Intercept scheduler.create so stop wins right before start promotes STARTING -> ACTIVE
    let raced = false;
    const racingScheduler: InMemoryScheduler = Object.create(baseScheduler);
    racingScheduler.create = async (record) => {
      const res = await baseScheduler.create(record);
      if (!raced) {
        raced = true;
        await handleInternalOp(deps, {
          internal: true,
          op: 'stop',
          deviceId,
          tripId,
          generation: 1,
          reason: 'stop_won_race',
        });
      }
      return res;
    };

    const startRes = await handleStartFogMode(depsFor(store, racingScheduler), {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 0, expectedPlanRevision: 1 }),
    });
    expect(startRes.statusCode).toBe(200);
    expect(JSON.parse(startRes.body).state).toBe('STOPPED');

    const schedName = formatScheduleName(shortOwnerHash(SERVER_KEY, deviceId), tripId, 1);
    expect(await baseScheduler.get('winterwise-trips-dev', schedName)).toBeNull();
    expect(baseScheduler.listByGroup('winterwise-trips-dev')).toEqual([]);
    expect((await store.get({ pk: slotPk(1), sk: 'STATE' }))?.state).toBe('free');
  });

  it('start vs delete race: if PROFILE flips to deleting before promote, start deletes schedule cleanly', async () => {
    const store = new InMemoryDocumentStore();
    const baseScheduler = new InMemoryScheduler();
    const deviceId = 'c'.repeat(32);
    const { tripId, authHeader } = await seedDeviceTrip(store, deviceId, 'start-del');

    let raced = false;
    const racingScheduler: InMemoryScheduler = Object.create(baseScheduler);
    racingScheduler.create = async (record) => {
      const res = await baseScheduler.create(record);
      if (!raced) {
        raced = true;
        await store.transactWrite([
          {
            kind: 'update',
            key: { pk: devicePk(deviceId), sk: SK.PROFILE },
            itemType: 'PROFILE',
            set: { status: 'deleting', tokenVersion: 2 },
          },
        ]);
      }
      return res;
    };

    const startRes = await handleStartFogMode(depsFor(store, racingScheduler), {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 0, expectedPlanRevision: 1 }),
    });
    expect(startRes.statusCode).toBe(200);
    expect(JSON.parse(startRes.body).state).toBe('STOPPED');
    expect(baseScheduler.listByGroup('winterwise-trips-dev')).toEqual([]);
  });

  it('eraseDevice frees orphaned SLOT even if trip pointer was already deleted', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deviceId = 'e'.repeat(32);
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk(deviceId), sk: SK.PROFILE },
        itemType: 'PROFILE',
        item: { deviceId, status: 'deleting', tokenVersion: 2 },
      },
      {
        kind: 'put',
        key: { pk: slotPk(4), sk: 'STATE' },
        itemType: 'SLOT',
        item: { state: 'claimed', owner: deviceId, tripId: 'already-deleted', generation: 1 },
      },
    ]);

    await handleInternalOp(depsFor(store, scheduler), {
      internal: true,
      op: 'eraseDevice',
      deviceId,
    });
    expect((await store.get({ pk: slotPk(4), sk: 'STATE' }))?.state).toBe('free');
  });

  it('keeps manual and live status strictly separated across switch/undo and hides rounded % on assumed/stale/lost', async () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();
    const deviceId = 'f'.repeat(32);
    const { tripId, authHeader } = await seedDeviceTrip(store, deviceId, 'status-band');
    const deps = depsFor(store, scheduler);

    await handleStartFogMode(deps, {
      authorization: authHeader,
      tripId,
      rawBody: JSON.stringify({ expectedInputRevision: 0, expectedPlanRevision: 1 }),
    });

    // Write tick-owned lastAlertP + stale live feed to verify status hides rounded %
    const pk = tripPk(deviceId, tripId);
    await store.transactWrite([
      {
        kind: 'update',
        key: { pk, sk: SK.RUN },
        itemType: 'RUN',
        set: { lastAlertP: 0.52 },
      },
      {
        kind: 'put',
        key: { pk, sk: SK.track(1, 0, 'l1') },
        itemType: 'TRACK#',
        item: {
          legId: 'l1',
          live: {
            freshness: 'stale',
            movement: 'moving',
            schedule: 'delayed',
            observedAtMs: BASE_TIME - 10 * 60_000,
            source: 'official_live',
          },
        },
      },
    ]);

    const st = JSON.parse((await handleGetFogModeStatus(deps, { authorization: authHeader, tripId })).body);
    expect(st.band).toBe('At risk');
    expect(st.bandOnly).toBe(true);
    expect(st.pRounded5).toBeNull();

    // Report manual delay on epoch 0, then switch -> undo -> verify epoch 0 isolated
    await handleReportLegDelay(deps, {
      authorization: authHeader,
      tripId,
      legId: 'l1',
      rawBody: JSON.stringify({ clientMutationId: 'm1', baseRev: 0, eventTimeMs: BASE_TIME, reportedLateMin: 5 }),
    });
    const sw = JSON.parse(
      (await handleSwitchFogMode(deps, {
        authorization: authHeader,
        tripId,
        rawBody: JSON.stringify({ alternativeId: 'a1', stopIds: ['S1'], confirmed: true }),
      })).body,
    );
    expect(sw.epoch).toBe(1);
    const un = JSON.parse((await handleUndoFogMode(deps, { authorization: authHeader, tripId })).body);
    expect(un.epoch).toBe(2);
    expect(await store.get({ pk, sk: SK.track(1, 0, 'l1') })).toBeNull();
  });
});
