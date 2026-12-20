import { describe, expect, it } from 'vitest';
import { InMemoryDocumentStore, SK, devicePk, deriveTripId, signAccessToken, tripPk } from '@winterwise/shared';
import {
  EventBridgeSchedulerAdapter,
  createTrackerApiLambdaHandler,
  type EventBridgeSchedulerClientLike,
} from '../src/index';

const GROUP = 'winterwise-trips-dev';
const ROLE = 'arn:aws:iam::000000000000:role/scheduler-invoke';
const DLQ = 'arn:aws:sqs:ap-south-1:000000000000:sched-dlq';
const TARGET = 'arn:aws:lambda:ap-south-1:000000000000:function:tick';
const T0 = Date.parse('2026-12-20T09:00:00+05:30');

function makeFakeClient(): {
  client: EventBridgeSchedulerClientLike;
  items: Map<string, Parameters<EventBridgeSchedulerClientLike['createSchedule']>[0]>;
} {
  const items = new Map<string, Parameters<EventBridgeSchedulerClientLike['createSchedule']>[0]>();
  const key = (g: string, n: string) => `${g}::${n}`;
  const client: EventBridgeSchedulerClientLike = {
    async createSchedule(input) {
      const k = key(input.GroupName, input.Name);
      if (items.has(k)) {
        const err = new Error('exists');
        err.name = 'ConflictException';
        throw err;
      }
      items.set(k, input);
    },
    async getSchedule({ GroupName, Name }) {
      const item = items.get(key(GroupName, Name));
      if (!item) {
        const err = new Error('missing');
        err.name = 'ResourceNotFoundException';
        throw err;
      }
      return {
        Name: item.Name,
        GroupName: item.GroupName,
        EndDate: item.EndDate,
        FlexibleTimeWindow: item.FlexibleTimeWindow,
        Target: item.Target,
      };
    },
    async deleteSchedule({ GroupName, Name }) {
      const k = key(GroupName, Name);
      if (!items.has(k)) {
        const err = new Error('missing');
        err.name = 'ResourceNotFoundException';
        throw err;
      }
      items.delete(k);
    },
  };
  return { client, items };
}

describe('EventBridgeSchedulerAdapter (spec 5.1, 9.1)', () => {
  it('creates, reads, deduplicates conflicts, and idempotently deletes w-* trip schedules', async () => {
    const { client, items } = makeFakeClient();
    const adapter = new EventBridgeSchedulerAdapter({
      client,
      allowedTripGroup: GROUP,
      roleArn: ROLE,
      dlqArn: DLQ,
    });

    const record = {
      name: 'w-abc123',
      groupName: GROUP,
      targetArn: TARGET,
      input: { deviceId: 'dev-1', tripId: 'trip-1', generation: 2 },
      endDateMs: T0,
      maximumRetryAttempts: 0 as const,
      flexibleTimeWindowMode: 'OFF' as const,
    };

    expect(await adapter.create(record)).toEqual({ created: true });
    expect(await adapter.create(record)).toEqual({ created: false });
    const raw = items.get(`${GROUP}::w-abc123`);
    expect(raw?.ScheduleExpression).toBe('rate(1 minute)');
    expect(raw?.Target.DeadLetterConfig).toEqual({ Arn: DLQ });
    expect(raw?.Target.RetryPolicy).toEqual({ MaximumRetryAttempts: 0 });
    expect(raw?.FlexibleTimeWindow).toEqual({ Mode: 'OFF' });

    expect(await adapter.get(GROUP, 'w-abc123')).toEqual(record);
    await adapter.delete(GROUP, 'w-abc123');
    await adapter.delete(GROUP, 'w-abc123'); // idempotent on ResourceNotFoundException
    expect(await adapter.get(GROUP, 'w-abc123')).toBeNull();
  });

  it('rejects wrong groups, non-w- names, and names over 46 chars', async () => {
    const { client } = makeFakeClient();
    const adapter = new EventBridgeSchedulerAdapter({ client, allowedTripGroup: GROUP, roleArn: ROLE });

    await expect(adapter.get('winterwise-maint-dev', 'w-1')).rejects.toThrow(/SCHEDULER_GUARD/);
    await expect(adapter.get(GROUP, 'bad-prefix')).rejects.toThrow(/SCHEDULER_GUARD/);
    await expect(adapter.get(GROUP, `w-${'a'.repeat(45)}`)).rejects.toThrow(/SCHEDULER_GUARD/);
  });

  it('round-trips start -> idempotent restart (ISO EndDate) -> stop through createTrackerApiLambdaHandler', async () => {
    const { client, items } = makeFakeClient();
    const isoClient: EventBridgeSchedulerClientLike = {
      createSchedule: (input) => client.createSchedule(input),
      deleteSchedule: (input) => client.deleteSchedule(input),
      async getSchedule(input) {
        const res = await client.getSchedule(input);
        return {
          ...res,
          EndDate: res.EndDate instanceof Date ? res.EndDate.toISOString() : res.EndDate,
        };
      },
    };
    const scheduler = new EventBridgeSchedulerAdapter({
      client: isoClient,
      allowedTripGroup: GROUP,
      roleArn: ROLE,
      dlqArn: DLQ,
    });
    const store = new InMemoryDocumentStore();
    const authSecret = 'z'.repeat(32);
    const serverKey = 'k'.repeat(24);
    const now = Date.parse('2026-12-20T08:00:00+05:30');
    const deviceId = 'a'.repeat(32);
    const tripId = deriveTripId(serverKey, deviceId, 'glue-trip');
    const token = signAccessToken(
      { secret: authSecret, issuer: 'winterwise', audience: 'winterwise-app' },
      { deviceId, tokenVersion: 1, issuedAtMs: now },
    );

    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk(deviceId), sk: SK.PROFILE },
        itemType: 'PROFILE',
        item: { deviceId, status: 'active', tokenVersion: 1, expireAt: now + 86_400_000 },
      },
      {
        kind: 'put',
        key: { pk: devicePk(deviceId), sk: SK.tripPointer(tripId) },
        itemType: 'TRIP#',
        item: { tripId, expireAt: now + 86_400_000 },
      },
      {
        kind: 'put',
        key: { pk: tripPk(deviceId, tripId), sk: SK.HEADER },
        itemType: 'HEADER',
        item: {
          tripId,
          owner: deviceId,
          targetMs: now + 40 * 60_000,
          campusBufferMin: 5,
          marginMin: 0,
          structuralRev: 1,
          inputRevision: 1,
          planRevision: 1,
          transfers: [],
          outboundLegs: [],
          expireAt: now + 86_400_000,
        },
      },
      {
        kind: 'put',
        key: { pk: tripPk(deviceId, tripId), sk: SK.PLAN },
        itemType: 'PLAN',
        item: {
          tripId,
          inputRevision: 1,
          planRevision: 1,
          direction: 'outbound',
          dataTimeMs: now,
          chosenDepartureMs: now,
          qualityLabel: 'schedule_only',
          seed: 'glue-seed',
          w: 0,
          wQuality: 'full',
          modelVersion: 'v3.7',
          timetables: [],
          expireAt: now + 86_400_000,
        },
      },
    ]);

    const handler = createTrackerApiLambdaHandler({
      env: {
        TABLE_NAME: 'winterwise-dev',
        ALLOWED_ORIGIN: 'https://app.winterwise.test',
        JWT_SECRET: authSecret,
        SERVER_KEY: serverKey,
        SCHEDULER_GROUP_TRIPS: GROUP,
        TRACKER_TICK_ARN: TARGET,
      },
      store,
      scheduler,
      nowMs: () => now,
    });

    const startEvent = {
      rawPath: `/v1/fogmode/${tripId}/start`,
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://app.winterwise.test' },
      body: JSON.stringify({ expectedInputRevision: 1, expectedPlanRevision: 1 }),
      requestContext: { http: { method: 'POST' } },
    };

    const s1 = (await handler(startEvent)) as { statusCode: number; body: string };
    expect(s1.statusCode).toBe(200);
    expect(JSON.parse(s1.body).state).toBe('ACTIVE');
    expect(items.size).toBe(1);

    const s2 = (await handler(startEvent)) as { statusCode: number; body: string };
    expect(s2.statusCode).toBe(200);
    expect(JSON.parse(s2.body).generation).toBe(JSON.parse(s1.body).generation);
    expect(items.size).toBe(1);

    const stopRes = (await handler({
      rawPath: `/v1/fogmode/${tripId}/stop`,
      headers: { Authorization: `Bearer ${token}` },
      requestContext: { http: { method: 'POST' } },
    })) as { statusCode: number };
    expect(stopRes.statusCode).toBe(200);
    expect(items.size).toBe(0);
    expect(await store.get({ pk: devicePk(deviceId), sk: SK.TRACKSTATE })).toBeNull();
  });
});
