import { describe, expect, it } from 'vitest';
import { createLambdaReconcileInvoker, createSweepSchedulerReader } from '../src/index';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const GROUP = 'winterwise-trips-dev';

describe('tracker-sweep AWS adapters (spec 5.1, 9.3)', () => {
  it('paginates w-* schedules inside allowedTripGroup only and skips malformed inputs', async () => {
    const reader = createSweepSchedulerReader({
      allowedTripGroup: GROUP,
      scheduler: {
        async listSchedules(input) {
          expect(input.GroupName).toBe(GROUP);
          expect(input.NamePrefix).toBe('w-');
          if (!input.NextToken) {
            return {
              Schedules: [
                { Name: 'w-good', GroupName: GROUP },
                { Name: 'w-bad', GroupName: GROUP },
                { Name: 'maint-ignore', GroupName: GROUP },
              ],
              NextToken: 'page-2',
            };
          }
          return { Schedules: [{ Name: 'w-page2', GroupName: GROUP }] };
        },
        async getSchedule({ Name, GroupName }) {
          if (Name === 'w-bad') return { Name, GroupName, Target: { Input: '{broken' } };
          return {
            Name,
            GroupName,
            Target: {
              Input: JSON.stringify({
                deviceId: Name === 'w-good' ? 'dev-1' : 'dev-2',
                tripId: 'trip-1',
                generation: 1,
              }),
            },
          };
        },
      },
    });

    await expect(reader.listTripSchedules('winterwise-maint-dev')).rejects.toThrow(/SWEEP_GUARD/);
    const rows = await reader.listTripSchedules(GROUP);
    expect(rows).toEqual([
      { name: 'w-good', groupName: GROUP, input: { deviceId: 'dev-1', tripId: 'trip-1', generation: 1 } },
      { name: 'w-page2', groupName: GROUP, input: { deviceId: 'dev-2', tripId: 'trip-1', generation: 1 } },
    ]);
  });

  it('invokes reconcile actions only and propagates FunctionError/ok:false', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const invoker = createLambdaReconcileInvoker({
      functionArn: 'arn:aws:lambda:ap-south-1:0:function:tracker-api',
      lambda: {
        async invoke(input) {
          const payload = JSON.parse(decoder.decode(input.Payload)) as Record<string, unknown>;
          sent.push(payload);
          if (payload.scheduleName === 'w-err') return { FunctionError: 'Unhandled' };
          if (payload.scheduleName === 'w-rej') {
            return { Payload: encoder.encode(JSON.stringify({ ok: false, detail: 'denied' })) };
          }
          return { Payload: encoder.encode(JSON.stringify({ ok: true })) };
        },
      },
    });

    await invoker.invokeReconcile({
      internal: true,
      op: 'reconcile',
      action: 'stop_orphan',
      scheduleName: 'w-ok',
    });
    expect(sent).toHaveLength(1);
    await expect(
      invoker.invokeReconcile({ internal: true, op: 'eraseDevice' as never, action: 'repair_slot' }),
    ).rejects.toThrow(/SWEEP_GUARD/);
    await expect(
      invoker.invokeReconcile({ internal: true, op: 'reconcile', action: 'stop_orphan', scheduleName: 'w-err' }),
    ).rejects.toThrow(/Unhandled/);
    await expect(
      invoker.invokeReconcile({ internal: true, op: 'reconcile', action: 'stop_orphan', scheduleName: 'w-rej' }),
    ).rejects.toThrow(/denied/);
  });
});
