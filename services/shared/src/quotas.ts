import { HttpError } from './http';
import { quotaPk } from './keys';
import { TransactionCancelledError, type DocumentStore } from './store';

// Spec v3.7 §11.1 hourly quota classes.
export const DEVICE_QUOTA_LIMITS = {
  api: 600,
  poll: 300,
  voice: 20,
  draft: 200,
  bedrock: 60,
} as const;

export const IP_QUOTA_LIMITS = {
  device_create: 60,
  deletion_poll: 60,
} as const;

export class QuotaExceededError extends HttpError {
  constructor(quotaClass: string, limit: number) {
    super(429, 'RATE_LIMITED', `Hourly quota exceeded for ${quotaClass} (limit ${limit})`);
    this.name = 'QuotaExceededError';
  }
}

export function hourBucketUtc(nowMs: number): string {
  const d = new Date(nowMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}`;
}

/**
 * Atomic conditional counter inside QUOTA# (2-hour TTL).
 * Retries up to 3 times on concurrent contention.
 */
export async function enforceQuota(
  store: DocumentStore,
  params: {
    scope: 'device' | 'ip';
    key: string;
    quotaClass: string;
    limit: number;
    nowMs: number;
  },
): Promise<void> {
  const bucket = hourBucketUtc(params.nowMs);
  const key = { pk: quotaPk(params.scope, params.key, bucket), sk: params.quotaClass };
  const expireAt = Math.floor(params.nowMs / 1000) + 7200;

  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await store.get(key, { consistentRead: true });
    const count = typeof existing?.count === 'number' ? existing.count : 0;
    if (count >= params.limit) {
      throw new QuotaExceededError(params.quotaClass, params.limit);
    }

    try {
      if (!existing) {
        await store.transactWrite([
          {
            kind: 'put',
            key,
            itemType: 'QUOTA#',
            item: { count: 1, expireAt },
            condition: { notExists: true },
          },
        ]);
      } else {
        await store.transactWrite([
          {
            kind: 'update',
            key,
            itemType: 'QUOTA#',
            set: { count: count + 1, expireAt },
            condition: { equals: { count } },
          },
        ]);
      }
      return;
    } catch (err) {
      if (err instanceof TransactionCancelledError) continue;
      throw err;
    }
  }

  throw new QuotaExceededError(params.quotaClass, params.limit);
}

