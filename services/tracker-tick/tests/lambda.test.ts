import { describe, expect, it } from 'vitest';
import { InMemoryDocumentStore } from '@winterwise/shared';
import { createTrackerTickLambdaHandler } from '../src/index';

const BASE_ENV = {
  TABLE_NAME: 'winterwise-dev',
  SERVER_KEY: 'k'.repeat(24),
  ROUTES_CACHE_MAX_AGE_MS: 'invalid',
};

describe('createTrackerTickLambdaHandler', () => {
  it('validates required env vars', () => {
    const baseDeps = {
      store: new InMemoryDocumentStore(),
      liveFeed: { fetchLegStatus: async () => null },
      delivery: {
        sendWebPush: async () => ({ status: 'sent' as const }),
        publishSns: async () => ({ status: 'sent' as const }),
      },
      trackerApi: { stop: async () => {}, endTrip: async () => {} },
    };

    expect(() =>
      createTrackerTickLambdaHandler({ ...baseDeps, env: { ...BASE_ENV, TABLE_NAME: '' } }),
    ).toThrow(/TABLE_NAME/);
    expect(() =>
      createTrackerTickLambdaHandler({ ...baseDeps, env: { ...BASE_ENV, SERVER_KEY: 'tiny' } }),
    ).toThrow(/SERVER_KEY/);
  });

  it('drains maintenance events cleanly without invoking Routes or live feeds', async () => {
    let fetchCalled = false;
    let feedCalled = false;
    const handler = createTrackerTickLambdaHandler({
      env: { ...BASE_ENV, GOOGLE_ROUTES_API_KEY: 'key' },
      store: new InMemoryDocumentStore(),
      liveFeed: {
        fetchLegStatus: async () => {
          feedCalled = true;
          return null;
        },
      },
      delivery: {
        sendWebPush: async () => ({ status: 'sent' }),
        publishSns: async () => ({ status: 'sent' }),
      },
      trackerApi: { stop: async () => {}, endTrip: async () => {} },
      resolveLeg: () => undefined,
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('must not fetch');
      },
    });

    const res = await handler({ kind: 'maintenance' });
    expect(res).toEqual({ mode: 'maintenance', outcome: 'drained', deliveredCount: 0 });
    expect(fetchCalled).toBe(false);
    expect(feedCalled).toBe(false);
  });
});
