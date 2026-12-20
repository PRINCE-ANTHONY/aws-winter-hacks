import { describe, expect, it, vi } from 'vitest';
import { createTrackerApiRuntimeHandler } from '../src/entrypoint';

const BASE_ENV = {
  TABLE_NAME: 'winterwise-dev',
  ALLOWED_ORIGIN: 'https://preview.amplify.app,https://winterwise-app.vercel.app',
  JWT_SECRET: 'j'.repeat(32),
  SERVER_KEY: 's'.repeat(16),
  SCHEDULER_GROUP_TRIPS: 'winterwise-trips-dev',
  TRACKER_TICK_ARN: 'arn:aws:lambda:ap-south-1:111122223333:function:winterwise-tracker-tick-dev',
  TRIP_SCHEDULER_ROLE_ARN: 'arn:aws:iam::111122223333:role/trip-scheduler-role',
};

describe('tracker-api AWS runtime entrypoint', () => {
  it('rejects missing TRIP_SCHEDULER_ROLE_ARN', () => {
    expect(() =>
      createTrackerApiRuntimeHandler({
        env: { ...BASE_ENV, TRIP_SCHEDULER_ROLE_ARN: '' },
        docClient: { getItem: vi.fn(), query: vi.fn(), transactWrite: vi.fn() },
        schedulerClient: { createSchedule: vi.fn(), getSchedule: vi.fn(), deleteSchedule: vi.fn() },
      }),
    ).toThrow(/TRIP_SCHEDULER_ROLE_ARN/);
  });

  it('wires DynamoDbDocumentStore + EventBridgeSchedulerAdapter and handles CORS OPTIONS', async () => {
    const handler = createTrackerApiRuntimeHandler({
      env: BASE_ENV,
      docClient: { getItem: vi.fn(), query: vi.fn(), transactWrite: vi.fn() },
      schedulerClient: { createSchedule: vi.fn(), getSchedule: vi.fn(), deleteSchedule: vi.fn() },
    });
    const res = await handler({
      rawPath: '/v1/fogmode/trip-1/status',
      headers: { origin: 'https://preview.amplify.app' },
      requestContext: { http: { method: 'OPTIONS' } },
    });
    expect(res).toMatchObject({ statusCode: 204 });
    if ('headers' in res) {
      expect(res.headers['access-control-allow-origin']).toBe('https://preview.amplify.app');
    }
  });
});
