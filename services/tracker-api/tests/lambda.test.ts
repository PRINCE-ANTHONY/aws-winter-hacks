import { describe, expect, it } from 'vitest';
import { InMemoryDocumentStore } from '@winterwise/shared';
import { InMemoryScheduler, createTrackerApiLambdaHandler } from '../src/index';

const BASE_ENV = {
  TABLE_NAME: 'winterwise-dev',
  ALLOWED_ORIGIN: 'https://app.winterwise.test, https://demo.winterwise.test',
  JWT_SECRET: 's'.repeat(32),
  SERVER_KEY: 'k'.repeat(24),
  SCHEDULER_GROUP_TRIPS: 'winterwise-trips-dev',
  TRACKER_TICK_ARN: 'arn:aws:lambda:ap-south-1:0:function:tick',
};

describe('createTrackerApiLambdaHandler', () => {
  it('fails fast on missing or weak env vars', () => {
    const store = new InMemoryDocumentStore();
    const scheduler = new InMemoryScheduler();

    expect(() =>
      createTrackerApiLambdaHandler({ env: { ...BASE_ENV, TABLE_NAME: '  ' }, store, scheduler }),
    ).toThrow(/TABLE_NAME/);
    expect(() =>
      createTrackerApiLambdaHandler({ env: { ...BASE_ENV, JWT_SECRET: 'short' }, store, scheduler }),
    ).toThrow(/JWT_SECRET/);
    expect(() =>
      createTrackerApiLambdaHandler({ env: { ...BASE_ENV, SERVER_KEY: 'short' }, store, scheduler }),
    ).toThrow(/SERVER_KEY/);
    expect(() =>
      createTrackerApiLambdaHandler({ env: { ...BASE_ENV, SCHEDULER_GROUP_TRIPS: '' }, store, scheduler }),
    ).toThrow(/SCHEDULER_GROUP_TRIPS/);
    expect(() =>
      createTrackerApiLambdaHandler({ env: { ...BASE_ENV, TRACKER_TICK_ARN: '' }, store, scheduler }),
    ).toThrow(/TRACKER_TICK_ARN/);
  });

  it('wires strict CORS, internal reconcile, and returns 400 on malformed non-internal events', async () => {
    const handler = createTrackerApiLambdaHandler({
      env: BASE_ENV,
      store: new InMemoryDocumentStore(),
      scheduler: new InMemoryScheduler(),
    });

    const preflight = (await handler({
      rawPath: '/v1/fogmode/t1/status',
      headers: { Origin: 'https://demo.winterwise.test' },
      requestContext: { http: { method: 'OPTIONS' } },
    })) as { statusCode: number; headers: Record<string, string> };
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('https://demo.winterwise.test');

    const internalRes = await handler({ internal: true, op: 'reconcile', action: 'repair_slot', slotId: 2 });
    expect(internalRes).toEqual({ ok: true, action: 'repair_slot_noop' });

    const malformed = (await handler({
      internal: true,
      op: 'stop',
      rawPath: '/v1/fogmode/t1/stop',
    } as never)) as { statusCode: number; body: string };
    expect(malformed.statusCode).toBe(400);
    expect(JSON.parse(malformed.body).code).toBe('BAD_REQUEST');
  });
});
