import { describe, expect, it } from 'vitest';
import {
  CreateDeviceResponseSchema,
  RefreshDeviceResponseSchema,
} from '@winterwise/contracts';
import {
  DAY_MS,
  InMemoryDocumentStore,
  authenticateRequest,
  devicePk,
  SK,
} from '@winterwise/shared';
import { handleCreateDevice, handleRefreshDevice } from '../src/device';

const CFG = {
  secret: 'overview-api-test-secret-key-32-bytes-minimum',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

describe('overview-api device session & renewal credential rotation (spec 11.1)', () => {
  it('creates device profile with hashed renewal credential only (never plaintext)', async () => {
    const store = new InMemoryDocumentStore();
    const now = 1_766_000_000_000;
    const res = await handleCreateDevice({ store, auth: CFG, sourceIp: '198.51.100.5', nowMs: now });

    expect(res.statusCode).toBe(201);
    const body = CreateDeviceResponseSchema.parse(JSON.parse(res.body));
    expect(body.expiresAtMs).toBe(now + 30 * DAY_MS);
    expect(body.refreshFromMs).toBe(now + 20 * DAY_MS);
    expect(body.refreshDeadlineMs).toBe(now + 44 * DAY_MS);

    const profile = await store.get({ pk: devicePk(body.deviceId), sk: SK.PROFILE });
    expect(profile).not.toBeNull();
    expect(profile?.status).toBe('active');
    expect(profile?.tokenVersion).toBe(1);
    // Must store SHA-256 digest, never raw renewalCredential!
    expect(profile?.renewalDigest).not.toBe(body.renewalCredential);
    expect(String(profile?.renewalDigest)).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects refresh before day 20, allows day 20..before day 44 with renewal credential, rejects expired token alone', async () => {
    const store = new InMemoryDocumentStore();
    const t0 = 1_766_000_000_000;
    const created = CreateDeviceResponseSchema.parse(
      JSON.parse((await handleCreateDevice({ store, auth: CFG, sourceIp: '198.51.100.6', nowMs: t0 })).body),
    );
    const newSecret = 'new-client-generated-renewal-secret-256bit-a';

    // Day 10 -> rejected (too early)
    const tooEarly = await handleRefreshDevice({
      store,
      auth: CFG,
      nowMs: t0 + 10 * DAY_MS,
      rawBody: JSON.stringify({
        accessToken: created.accessToken,
        renewalCredential: created.renewalCredential,
        newRenewalCredential: newSecret,
      }),
    });
    expect(tooEarly.statusCode).toBe(401);

    // Day 35 with WRONG renewal credential -> rejected (expired token alone cannot renew!)
    const wrongCred = await handleRefreshDevice({
      store,
      auth: CFG,
      nowMs: t0 + 35 * DAY_MS,
      rawBody: JSON.stringify({
        accessToken: created.accessToken,
        renewalCredential: 'wrong-credential-value-00000000000000',
        newRenewalCredential: newSecret,
      }),
    });
    expect(wrongCred.statusCode).toBe(401);

    // Day 44 -> rejected (must be strictly before day 44!)
    const tooLate = await handleRefreshDevice({
      store,
      auth: CFG,
      nowMs: t0 + 44 * DAY_MS,
      rawBody: JSON.stringify({
        accessToken: created.accessToken,
        renewalCredential: created.renewalCredential,
        newRenewalCredential: newSecret,
      }),
    });
    expect(tooLate.statusCode).toBe(401);

    // Day 35 with valid renewal credential -> succeeds and rotates digest
    const ok = await handleRefreshDevice({
      store,
      auth: CFG,
      nowMs: t0 + 35 * DAY_MS,
      rawBody: JSON.stringify({
        accessToken: created.accessToken,
        renewalCredential: created.renewalCredential,
        newRenewalCredential: newSecret,
      }),
    });
    expect(ok.statusCode).toBe(200);
    const refreshed = RefreshDeviceResponseSchema.parse(JSON.parse(ok.body));
    const authDevice = await authenticateRequest(store, CFG, `Bearer ${refreshed.accessToken}`, t0 + 36 * DAY_MS);
    expect(authDevice.deviceId).toBe(created.deviceId);

    // Retry after lost response (same old + same new secret) -> succeeds again!
    const retry = await handleRefreshDevice({
      store,
      auth: CFG,
      nowMs: t0 + 35 * DAY_MS + 5_000,
      rawBody: JSON.stringify({
        accessToken: created.accessToken,
        renewalCredential: created.renewalCredential,
        newRenewalCredential: newSecret,
      }),
    });
    expect(retry.statusCode).toBe(200);

    // Old credential with a DIFFERENT new credential fails after rotation!
    const replayDifferent = await handleRefreshDevice({
      store,
      auth: CFG,
      nowMs: t0 + 35 * DAY_MS + 10_000,
      rawBody: JSON.stringify({
        accessToken: created.accessToken,
        renewalCredential: created.renewalCredential,
        newRenewalCredential: 'different-attacker-chosen-secret-256bit',
      }),
    });
    expect(replayDifferent.statusCode).toBe(401);
  });

  it('rate-limits POST /device by hashed IP at 60/hour', async () => {
    const store = new InMemoryDocumentStore();
    const t0 = 1_766_000_000_000;
    for (let i = 0; i < 60; i++) {
      const r = await handleCreateDevice({ store, auth: CFG, sourceIp: '203.0.113.99', nowMs: t0 + i });
      expect(r.statusCode).toBe(201);
    }
    const blocked = await handleCreateDevice({ store, auth: CFG, sourceIp: '203.0.113.99', nowMs: t0 + 100 });
    expect(blocked.statusCode).toBe(429);
  });
});

