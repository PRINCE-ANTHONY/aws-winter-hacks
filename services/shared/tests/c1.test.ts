import { describe, expect, it } from 'vitest';
import {
  InMemoryDocumentStore,
  ItemWriter,
  OwnershipViolationError,
  QuotaExceededError,
  authenticateRequest,
  computeAlertId,
  deriveTripId,
  devicePk,
  enforceQuota,
  formatScheduleName,
  generateRenewalCredential,
  hashIp,
  profileActiveCheck,
  sha256Hex,
  shortOwnerHash,
  signAccessToken,
  verifyAccessTokenSignature,
  DEVICE_QUOTA_LIMITS,
  IP_QUOTA_LIMITS,
  DAY_MS,
} from '../src/index';

const AUTH_CFG = {
  secret: 'test-hmac-secret-key-at-least-32-bytes-long',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

describe('keys & deterministic HMAC identifiers (spec 6.2, 6.4, 9.2, 9.3)', () => {
  it('derives stable 26-char lowercase base32 tripId from HMAC(key, "trip" + len(dev) + dev + mut)', () => {
    const id1 = deriveTripId(AUTH_CFG.secret, 'dev-abc', 'mut-1');
    const id2 = deriveTripId(AUTH_CFG.secret, 'dev-abc', 'mut-1');
    const id3 = deriveTripId(AUTH_CFG.secret, 'dev-abc', 'mut-2');
    const id4 = deriveTripId(AUTH_CFG.secret, 'dev-ab', 'cmut-1');
    expect(id1).toMatch(/^[a-z2-7]{26}$/);
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
    // Length prefix prevents boundary collision ("dev-abc"+"mut-1" vs "dev-ab"+"cmut-1").
    expect(id1).not.toBe(id4);
  });

  it('keeps schedule name <= 46 chars even for max-length ids', () => {
    const ownerHash = shortOwnerHash(AUTH_CFG.secret, 'device-with-very-long-opaque-id-1234567890');
    const tripId = deriveTripId(AUTH_CFG.secret, 'dev-1', 'mut-1');
    const name = formatScheduleName(ownerHash, tripId, 999999);
    expect(ownerHash).toHaveLength(10);
    expect(tripId).toHaveLength(26);
    expect(name.length).toBeLessThanOrEqual(46);
    expect(name.startsWith('w-')).toBe(true);
  });

  it('computes deterministic alertId including overlay epoch (spec 9.2)', () => {
    const a1 = computeAlertId(AUTH_CFG.secret, 'dev-1', 'trip-1', 1, 0, 1, 1);
    const a2 = computeAlertId(AUTH_CFG.secret, 'dev-1', 'trip-1', 1, 0, 1, 1);
    const a3 = computeAlertId(AUTH_CFG.secret, 'dev-1', 'trip-1', 1, 1, 1, 1);
    expect(a1).toBe(a2);
    expect(a1).not.toBe(a3);
  });
});

describe('ItemWriter allow-list, PROFILE-active check & forbidden Google fields (spec 5.1, 6.3, 11.5)', () => {
  it('fails if a write transaction omits the PROFILE-active ConditionCheck', async () => {
    const store = new InMemoryDocumentStore();
    const writer = new ItemWriter(store, {
      fnName: 'route-api',
      entries: [{ itemType: 'HEADER' }],
    });

    await expect(
      writer.transactWrite('dev-1', [
        {
          kind: 'put',
          key: { pk: 'TRIP#dev-1#t1', sk: 'HEADER' },
          itemType: 'HEADER',
          item: { name: 'Campus' },
        },
      ]),
    ).rejects.toThrow(/PROFILE_CHECK_MISSING/);
  });

  it('rejects writes outside item-type or attribute allow-list', async () => {
    const store = new InMemoryDocumentStore();
    const writer = new ItemWriter(store, {
      fnName: 'tracker-tick',
      entries: [
        { itemType: 'RUN', attributes: ['heartbeatAtMs', 'failStreak'] },
        { itemType: 'TRACK#', attributes: ['live'] },
      ],
    });

    await expect(
      writer.transactWrite('dev-1', [
        profileActiveCheck('dev-1'),
        {
          kind: 'update',
          key: { pk: 'TRIP#dev-1#t1', sk: 'RUN' },
          itemType: 'RUN',
          set: { state: 'STOPPED' },
        },
      ]),
    ).rejects.toThrow(OwnershipViolationError);

    await expect(
      writer.transactWrite('dev-1', [
        profileActiveCheck('dev-1'),
        {
          kind: 'update',
          key: { pk: 'TRIP#dev-1#t1', sk: 'TRACK#1#0#l1' },
          itemType: 'TRACK#',
          set: { manual: { eventTimeMs: 1 } },
        },
      ]),
    ).rejects.toThrow(OwnershipViolationError);

    // Operation-level allow-list (REQ-2 from Z): delete-only permits delete, denies put/update.
    const delOnlyWriter = new ItemWriter(store, {
      fnName: 'tracker-api',
      entries: [{ itemType: 'SNAP#', allowedOps: ['delete'] }],
    });
    await expect(
      delOnlyWriter.transactWrite('dev-1', [
        profileActiveCheck('dev-1'),
        { kind: 'put', key: { pk: 'TRIP#dev-1#t1', sk: 'SNAP#0001#0000#000001' }, itemType: 'SNAP#', item: { x: 1 } },
      ]),
    ).rejects.toThrow(OwnershipViolationError);
  });

  it('rejects duplicate key targeting inside one transaction (spec 6.3)', async () => {
    const store = new InMemoryDocumentStore();
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk('dev-1'), sk: 'PROFILE' },
        itemType: 'PROFILE',
        item: { deviceId: 'dev-1', status: 'active', tokenVersion: 1 },
      },
    ]);
    const writer = new ItemWriter(store, {
      fnName: 'route-api',
      entries: [{ itemType: 'LEG#' }],
    });

    await expect(
      writer.transactWrite('dev-1', [
        profileActiveCheck('dev-1'),
        { kind: 'delete', key: { pk: 'TRIP#dev-1#t1', sk: 'LEG#l1' }, itemType: 'LEG#' },
        { kind: 'put', key: { pk: 'TRIP#dev-1#t1', sk: 'LEG#l1' }, itemType: 'LEG#', item: { id: 'l1' } },
      ]),
    ).rejects.toThrow(/DUPLICATE_KEY/);
  });

  it('blocks persisting Google-derived duration/geometry fields (spec 11.5)', async () => {
    const store = new InMemoryDocumentStore();
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk('dev-1'), sk: 'PROFILE' },
        itemType: 'PROFILE',
        item: { deviceId: 'dev-1', status: 'active', tokenVersion: 1 },
      },
    ]);
    const writer = new ItemWriter(store, {
      fnName: 'route-api',
      entries: [{ itemType: 'PLAN' }],
    });

    await expect(
      writer.transactWrite('dev-1', [
        profileActiveCheck('dev-1'),
        {
          kind: 'put',
          key: { pk: 'TRIP#dev-1#t1', sk: 'PLAN' },
          itemType: 'PLAN',
          item: { tripId: 't1', ephemeralM: 25 },
        },
      ]),
    ).rejects.toThrow(/FORBIDDEN_PERSISTED_FIELD/);
  });

  it('rolls back atomically when PROFILE is deleting or condition fails', async () => {
    const store = new InMemoryDocumentStore();
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk('dev-1'), sk: 'PROFILE' },
        itemType: 'PROFILE',
        item: { deviceId: 'dev-1', status: 'deleting', tokenVersion: 2 },
      },
    ]);
    const writer = new ItemWriter(store, {
      fnName: 'overview-api',
      entries: [{ itemType: 'ANN#' }],
    });

    await expect(
      writer.transactWrite('dev-1', [
        profileActiveCheck('dev-1'),
        { kind: 'put', key: { pk: devicePk('dev-1'), sk: 'ANN#a1' }, itemType: 'ANN#', item: { id: 'a1' } },
      ]),
    ).rejects.toThrow(/TransactionCancelled/);

    expect(await store.get({ pk: devicePk('dev-1'), sk: 'ANN#a1' }, { consistentRead: true })).toBeNull();
  });
});

describe('auth token signing, verification & strongly-consistent PROFILE check (spec 11.1)', () => {
  it('signs and verifies active tokens, rejects expired, tampered, revoked and deleting', async () => {
    const store = new InMemoryDocumentStore();
    const now = 1_766_000_000_000;
    const token = signAccessToken(AUTH_CFG, { deviceId: 'dev-1', tokenVersion: 1, issuedAtMs: now });

    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk('dev-1'), sk: 'PROFILE' },
        itemType: 'PROFILE',
        item: {
          deviceId: 'dev-1',
          status: 'active',
          tokenVersion: 1,
          renewalDigest: sha256Hex(generateRenewalCredential()),
        },
      },
    ]);

    const ok = await authenticateRequest(store, AUTH_CFG, `Bearer ${token}`, now + DAY_MS);
    expect(ok.deviceId).toBe('dev-1');
    expect(ok.tokenVersion).toBe(1);

    // Tampered token rejected
    const tampered = `${token.slice(0, -2)}xx`;
    await expect(authenticateRequest(store, AUTH_CFG, `Bearer ${tampered}`, now + 1000)).rejects.toThrow(/Invalid token/i);

    // Expired at day 31 rejected for normal API
    await expect(authenticateRequest(store, AUTH_CFG, `Bearer ${token}`, now + 31 * DAY_MS)).rejects.toThrow(/expired/i);

    // Allowed for refresh check within [20, 44) days
    const refreshClaims = verifyAccessTokenSignature(AUTH_CFG, token, now + 40 * DAY_MS, {
      allowExpiredUntilRefreshDeadline: true,
    });
    expect(refreshClaims.deviceId).toBe('dev-1');

    // Rejected at day 44 (strictly before day 44 required!)
    expect(() =>
      verifyAccessTokenSignature(AUTH_CFG, token, now + 44 * DAY_MS, {
        allowExpiredUntilRefreshDeadline: true,
      }),
    ).toThrow(/window/i);

    // Revoked tokenVersion fails closed
    await store.transactWrite([
      {
        kind: 'update',
        key: { pk: devicePk('dev-1'), sk: 'PROFILE' },
        itemType: 'PROFILE',
        set: { tokenVersion: 2 },
      },
    ]);
    await expect(authenticateRequest(store, AUTH_CFG, `Bearer ${token}`, now + 1000)).rejects.toThrow(/revoked/i);

    // Deleting status fails closed
    await store.transactWrite([
      {
        kind: 'update',
        key: { pk: devicePk('dev-1'), sk: 'PROFILE' },
        itemType: 'PROFILE',
        set: { tokenVersion: 1, status: 'deleting' },
      },
    ]);
    await expect(authenticateRequest(store, AUTH_CFG, `Bearer ${token}`, now + 1000)).rejects.toThrow(/deleting/i);
  });
});

describe('quotas (spec 11.1)', () => {
  it('enforces per-device and hashed-IP hourly counters', async () => {
    const store = new InMemoryDocumentStore();
    const now = 1_766_000_000_000;
    const ipHash = hashIp(AUTH_CFG.secret, '203.0.113.10');

    expect(DEVICE_QUOTA_LIMITS.api).toBe(600);
    expect(DEVICE_QUOTA_LIMITS.poll).toBe(300);
    expect(IP_QUOTA_LIMITS.device_create).toBe(60);

    await enforceQuota(store, { scope: 'ip', key: ipHash, quotaClass: 'device_create', limit: 2, nowMs: now });
    await enforceQuota(store, { scope: 'ip', key: ipHash, quotaClass: 'device_create', limit: 2, nowMs: now });
    await expect(
      enforceQuota(store, { scope: 'ip', key: ipHash, quotaClass: 'device_create', limit: 2, nowMs: now }),
    ).rejects.toThrow(QuotaExceededError);

    // Next hour bucket resets cleanly
    await expect(
      enforceQuota(store, { scope: 'ip', key: ipHash, quotaClass: 'device_create', limit: 2, nowMs: now + 3_600_000 }),
    ).resolves.toBeUndefined();
  });
});

