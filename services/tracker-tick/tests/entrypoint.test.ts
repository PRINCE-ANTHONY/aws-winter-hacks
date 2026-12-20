import { describe, expect, it, vi } from 'vitest';
import { createTrackerTickRuntimeHandler } from '../src/entrypoint';

const BASE_ENV = {
  TABLE_NAME: 'winterwise-dev',
  SERVER_KEY: 's'.repeat(16),
  TRACKER_API_ARN: 'arn:aws:lambda:ap-south-1:111122223333:function:winterwise-tracker-api-dev',
  ALARM_TOPIC_ARN: 'arn:aws:sns:ap-south-1:111122223333:winterwise-tracker-alarms-dev',
};

describe('tracker-tick AWS runtime entrypoint', () => {
  it('rejects empty ALARM_TOPIC_ARN or TRACKER_API_ARN', () => {
    expect(() =>
      createTrackerTickRuntimeHandler({
        env: { ...BASE_ENV, ALARM_TOPIC_ARN: '' },
        docClient: { getItem: vi.fn(), query: vi.fn(), transactWrite: vi.fn() },
        lambdaClient: { invoke: vi.fn() },
        snsClient: { publish: vi.fn() },
      }),
    ).toThrow(/ALARM_TOPIC_ARN/);
  });

  it('wires runtime ports and executes maintenance tick cleanly against empty store', async () => {
    const query = vi.fn().mockResolvedValue({ Items: [] });
    const handler = createTrackerTickRuntimeHandler({
      env: BASE_ENV,
      docClient: { getItem: vi.fn().mockResolvedValue({}), query, transactWrite: vi.fn() },
      lambdaClient: { invoke: vi.fn() },
      snsClient: { publish: vi.fn() },
      nowMs: () => 1_700_000_000_000,
    });
    const res = await handler({ kind: 'maintenance' });
    expect(res).toBeDefined();
    expect(query).toHaveBeenCalled();
  });
});
