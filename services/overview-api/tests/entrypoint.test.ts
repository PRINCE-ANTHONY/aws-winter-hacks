import { describe, expect, it, vi } from 'vitest';
import type { DynamoDocClientLike } from '@winterwise/shared';
import { createOverviewRuntimeHandler, handler } from '../src/entrypoint';

const ENV = {
  TABLE_NAME: 'winterwise-dev',
  ALLOWED_ORIGIN: 'https://preview.amplifyapp.com,http://localhost:5174',
  JWT_SECRET: 'overview-runtime-secret-at-least-32-chars',
};

describe('overview-api Lambda runtime entrypoint', () => {
  it('exports handler function matching template.yaml Handler: dist/handler.handler', () => {
    expect(typeof handler).toBe('function');
  });

  it('wires DynamoDbDocumentStore and handles CORS preflight cleanly', async () => {
    const docClient: DynamoDocClientLike = {
      getItem: vi.fn(async () => ({ Item: undefined })),
      query: vi.fn(async () => ({ Items: [] })),
      transactWrite: vi.fn(async () => undefined),
    };
    const fn = createOverviewRuntimeHandler({ env: ENV, docClient });
    const res = await fn({
      rawPath: '/v1/overview',
      headers: { origin: 'https://preview.amplifyapp.com' },
      requestContext: { http: { method: 'OPTIONS' } },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://preview.amplifyapp.com');
  });
});

