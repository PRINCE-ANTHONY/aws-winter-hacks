import { describe, expect, it } from 'vitest';
import { EventBridgeSchedulerAdapter, type EventBridgeSchedulerClientLike } from '../src/index';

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
});
