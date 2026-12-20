import { describe, expect, it } from 'vitest';
import { InMemoryDocumentStore } from '@winterwise/shared';
import { createTrackerSweepLambdaHandler, type ReconcileAction } from '../src/index';

const BASE_ENV = {
  TABLE_NAME: 'winterwise-dev',
  SCHEDULER_GROUP_TRIPS: 'winterwise-trips-dev',
  SCHEDULER_GROUP_MAINT: 'winterwise-maint-dev',
};

describe('createTrackerSweepLambdaHandler', () => {
  it('fails fast on missing env vars or matching trips/maint schedule groups', () => {
    const baseDeps = {
      store: new InMemoryDocumentStore(),
      scheduler: { listTripSchedules: async () => [] },
      reconciler: { invokeReconcile: async () => {} },
      loadKnownRuns: async () => [],
    };

    expect(() =>
      createTrackerSweepLambdaHandler({ ...baseDeps, env: { ...BASE_ENV, TABLE_NAME: '' } }),
    ).toThrow(/TABLE_NAME/);
    expect(() =>
      createTrackerSweepLambdaHandler({
        ...baseDeps,
        env: { ...BASE_ENV, SCHEDULER_GROUP_TRIPS: ' ' },
      }),
    ).toThrow(/SCHEDULER_GROUP_TRIPS/);
    expect(() =>
      createTrackerSweepLambdaHandler({
        ...baseDeps,
        env: { ...BASE_ENV, SCHEDULER_GROUP_MAINT: '' },
      }),
    ).toThrow(/SCHEDULER_GROUP_MAINT/);
    expect(() =>
      createTrackerSweepLambdaHandler({
        ...baseDeps,
        env: { ...BASE_ENV, SCHEDULER_GROUP_MAINT: BASE_ENV.SCHEDULER_GROUP_TRIPS },
      }),
    ).toThrow(/SWEEP_GUARD/);
  });

  it('loads known runs and invokes reconcile for orphan trip schedules', async () => {
    const actions: ReconcileAction[] = [];
    let loaded = 0;
    const handler = createTrackerSweepLambdaHandler({
      env: { ...BASE_ENV, STUCK_GRACE_MS: '60000' },
      store: new InMemoryDocumentStore(),
      scheduler: {
        listTripSchedules: async (group) =>
          group === BASE_ENV.SCHEDULER_GROUP_TRIPS
            ? [
                {
                  name: 'w-orphan',
                  groupName: group,
                  input: { deviceId: 'dev-1', tripId: 'trip-1', generation: 1 },
                },
              ]
            : [],
      },
      reconciler: {
        invokeReconcile: async (action) => {
          actions.push(action);
        },
      },
      loadKnownRuns: async () => {
        loaded++;
        return [];
      },
    });

    const res = await handler();
    expect(loaded).toBe(1);
    expect(res.invoked).toHaveLength(1);
    expect(actions[0]).toEqual({
      internal: true,
      op: 'reconcile',
      action: 'stop_orphan',
      scheduleName: 'w-orphan',
    });
  });
});
