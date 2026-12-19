import { describe, expect, it } from 'vitest';
import { InMemoryDocumentStore, SK, slotPk, tripPk } from '@winterwise/shared';
import {
  runTrackerSweep,
  trackerSweepAllowList,
  type ReconcileAction,
} from '../src/index';

const T0 = Date.parse('2026-12-20T08:00:00+05:30');

describe('tracker-sweep read-only reconciliation (spec 5.1, 5.3, 9.3)', () => {
  it('has zero write rights and refuses equal trip/maint groups', async () => {
    expect(trackerSweepAllowList.entries).toEqual([]);
    const store = new InMemoryDocumentStore();
    await expect(
      runTrackerSweep({
        store,
        scheduler: { listTripSchedules: async () => [] },
        reconciler: { invokeReconcile: async () => {} },
        tripScheduleGroup: 'same',
        maintScheduleGroup: 'same',
        knownRuns: [],
      }),
    ).rejects.toThrow(/SWEEP_GUARD/);
  });

  it('lists ONLY winterwise-trips w-* and invokes reconcile for orphan, missing schedule, stuck start, and leaked slot', async () => {
    const store = new InMemoryDocumentStore();
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: tripPk('dev1', 'trip-missing-sched'), sk: SK.RUN },
        itemType: 'RUN',
        item: { owner: 'dev1', tripId: 'trip-missing-sched', generation: 1, state: 'ACTIVE' },
      },
      {
        kind: 'put',
        key: { pk: tripPk('dev2', 'trip-stuck'), sk: SK.RUN },
        itemType: 'RUN',
        item: {
          owner: 'dev2',
          tripId: 'trip-stuck',
          generation: 1,
          state: 'STARTING',
          createdAtMs: T0 - 10 * 60_000,
          updatedAtMs: T0 - 10 * 60_000,
        },
      },
      {
        kind: 'put',
        key: { pk: slotPk(3), sk: 'STATE' },
        itemType: 'SLOT',
        item: { state: 'claimed', owner: 'dev-gone', tripId: 'trip-gone', generation: 1 },
      },
    ]);

    const listedGroups: string[] = [];
    const actions: ReconcileAction[] = [];

    await runTrackerSweep({
      store,
      tripScheduleGroup: 'winterwise-trips-dev',
      maintScheduleGroup: 'winterwise-maint-dev',
      nowMs: () => T0,
      knownRuns: [
        { deviceId: 'dev1', tripId: 'trip-missing-sched', generation: 1 },
        { deviceId: 'dev2', tripId: 'trip-stuck', generation: 1 },
      ],
      scheduler: {
        listTripSchedules: async (group) => {
          listedGroups.push(group);
          return [
            {
              name: 'w-orphan1234-trip0000000000000000000000-1',
              groupName: 'winterwise-trips-dev',
              input: { deviceId: 'dev-orphan', tripId: 'trip0000000000000000000000', generation: 1 },
            },
            // Non w-* schedule ignored defensively
            {
              name: 'winterwise-maint-drain-dev',
              groupName: 'winterwise-maint-dev',
              input: { deviceId: 'x', tripId: 'y', generation: 1 },
            },
          ];
        },
      },
      reconciler: {
        invokeReconcile: async (ev) => {
          actions.push(ev);
        },
      },
    });

    expect(listedGroups).toEqual(['winterwise-trips-dev']);
    expect(actions.map((a) => a.action)).toEqual([
      'stop_orphan',
      'recreate_schedule',
      'fail_run',
      'repair_slot',
    ]);
    expect(actions[3].slotId).toBe(3);
  });
});
