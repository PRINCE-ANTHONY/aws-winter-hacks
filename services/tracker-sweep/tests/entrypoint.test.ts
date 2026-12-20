import { describe, expect, it, vi } from 'vitest';
import { createTrackerSweepRuntimeHandler } from '../src/entrypoint';

const BASE_ENV = {
  TABLE_NAME: 'winterwise-dev',
  SCHEDULER_GROUP_TRIPS: 'winterwise-trips-dev',
  SCHEDULER_GROUP_MAINT: 'winterwise-maint-dev',
  TRACKER_API_ARN: 'arn:aws:lambda:ap-south-1:111122223333:function:winterwise-tracker-api-dev',
};

describe('tracker-sweep AWS runtime entrypoint', () => {
  it('refuses equal trip and maint schedule groups', () => {
    expect(() =>
      createTrackerSweepRuntimeHandler({
        env: { ...BASE_ENV, SCHEDULER_GROUP_MAINT: BASE_ENV.SCHEDULER_GROUP_TRIPS },
        docClient: { getItem: vi.fn().mockResolvedValue({}), query: vi.fn().mockResolvedValue({ Items: [] }), transactWrite: vi.fn() },
        schedulerClient: { listSchedules: vi.fn(), getSchedule: vi.fn() },
        lambdaClient: { invoke: vi.fn() },
      }),
    ).toThrow(/SWEEP_GUARD/);
  });

  it('lists ONLY trip group schedules with w- prefix and runs cleanly', async () => {
    const listSchedules = vi.fn().mockResolvedValue({ Schedules: [] });
    const handler = createTrackerSweepRuntimeHandler({
      env: BASE_ENV,
      docClient: { getItem: vi.fn().mockResolvedValue({}), query: vi.fn().mockResolvedValue({ Items: [] }), transactWrite: vi.fn() },
      schedulerClient: { listSchedules, getSchedule: vi.fn() },
      lambdaClient: { invoke: vi.fn() },
    });
    const res = await handler();
    expect(res).toEqual({ invoked: [] });
    expect(listSchedules).toHaveBeenCalledWith({
      GroupName: 'winterwise-trips-dev',
      NamePrefix: 'w-',
    });
  });
});
