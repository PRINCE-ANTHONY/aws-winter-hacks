import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  InMemoryDocumentStore,
  ItemWriter,
  OwnershipViolationError,
  assertWriteAllowed,
  devicePk,
  profileActiveCheck,
  SK,
} from '@winterwise/shared';
import { overviewApiAllowList, handleCreateDevice, handleRefreshDevice } from '@winterwise/overview-api';
import { routeApiAllowList } from '@winterwise/route-api';
import { trackerApiAllowList } from '../../services/tracker-api/src/allowlist';
import { trackerTickAllowList } from '../../services/tracker-tick/src/allowlist';
import { trackerSweepAllowList } from '../../services/tracker-sweep/src/allowlist';

const AUTH_CFG = {
  secret: 'edge-test-hmac-secret-at-least-32-bytes-long',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

describe('EDGE #19: allow-lists across all 5 deployed functions (spec 5.1)', () => {
  it('overview-api cannot write route or tracker types', () => {
    for (const itemType of ['HEADER', 'LEG#', 'PLAN', 'RUN', 'WORK#RUN', 'WORK#SEND', 'SLOT', 'TRACKSTATE', 'SNAP#']) {
      expect(() => assertWriteAllowed(overviewApiAllowList, { itemType, op: 'put' })).toThrow(OwnershipViolationError);
    }
  });

  it('route-api cannot write PROFILE, RECEIPT#, or tracker types', () => {
    for (const itemType of ['PROFILE', 'RECEIPT#', 'RUN', 'WORK#RUN', 'WORK#SEND', 'SLOT', 'TRACKSTATE', 'CACHE#weather']) {
      expect(() => assertWriteAllowed(routeApiAllowList, { itemType, op: 'put' })).toThrow(OwnershipViolationError);
    }
  });

  it('tracker-api writes only manual map on TRACK#/PROGRESS and never writes PROFILE/PLAN/HEADER', () => {
    expect(() => assertWriteAllowed(trackerApiAllowList, { itemType: 'TRACK#', op: 'update', attributes: ['manual'] })).not.toThrow();
    expect(() => assertWriteAllowed(trackerApiAllowList, { itemType: 'TRACK#', op: 'update', attributes: ['live'] })).toThrow(OwnershipViolationError);
    expect(() => assertWriteAllowed(trackerApiAllowList, { itemType: 'PROGRESS', op: 'update', attributes: ['live'] })).toThrow(OwnershipViolationError);
    expect(() => assertWriteAllowed(trackerApiAllowList, { itemType: 'PROFILE', op: 'update' })).toThrow(OwnershipViolationError);
    expect(() => assertWriteAllowed(trackerApiAllowList, { itemType: 'PLAN', op: 'put' })).toThrow(OwnershipViolationError);
  });

  it('tracker-tick writes only live map on TRACK#/PROGRESS and never writes RUN.state or PROFILE', () => {
    expect(() => assertWriteAllowed(trackerTickAllowList, { itemType: 'TRACK#', op: 'update', attributes: ['live'] })).not.toThrow();
    expect(() => assertWriteAllowed(trackerTickAllowList, { itemType: 'TRACK#', op: 'update', attributes: ['manual'] })).toThrow(OwnershipViolationError);
    expect(() => assertWriteAllowed(trackerTickAllowList, { itemType: 'RUN', op: 'update', attributes: ['state'] })).toThrow(OwnershipViolationError);
    expect(() => assertWriteAllowed(trackerTickAllowList, { itemType: 'RUN', op: 'update', attributes: ['manualRev'] })).toThrow(OwnershipViolationError);
    expect(() => assertWriteAllowed(trackerTickAllowList, { itemType: 'PROFILE', op: 'update' })).toThrow(OwnershipViolationError);
  });

  it('tracker-sweep has zero write permissions', () => {
    for (const itemType of ['RUN', 'WORK#RUN', 'SLOT', 'PROFILE', 'HEADER']) {
      expect(() => assertWriteAllowed(trackerSweepAllowList, { itemType, op: 'update' })).toThrow(OwnershipViolationError);
    }
  });
});

describe('EDGE #16: renewal credential boundaries (day 20 to strictly before day 44)', () => {
  it('succeeds at exact day 20 boundary and fails at exact day 44 boundary', async () => {
    const store = new InMemoryDocumentStore();
    const t0 = 1_766_000_000_000;
    const created = JSON.parse(
      (await handleCreateDevice({ store, auth: AUTH_CFG, sourceIp: '198.51.100.1', nowMs: t0 })).body,
    );

    const atDay20 = await handleRefreshDevice({
      store,
      auth: AUTH_CFG,
      nowMs: t0 + 20 * DAY_MS,
      rawBody: JSON.stringify({
        accessToken: created.accessToken,
        renewalCredential: created.renewalCredential,
        newRenewalCredential: 'secret-rotated-at-day-20-exact-boundary',
      }),
    });
    expect(atDay20.statusCode).toBe(200);

    const atDay44 = await handleRefreshDevice({
      store,
      auth: AUTH_CFG,
      nowMs: t0 + 44 * DAY_MS,
      rawBody: JSON.stringify({
        accessToken: created.accessToken,
        renewalCredential: 'secret-rotated-at-day-20-exact-boundary',
        newRenewalCredential: 'secret-should-fail-at-day-44-boundary',
      }),
    });
    expect(atDay44.statusCode).toBe(401);
  });
});

describe('EDGE #20: ItemWriter rejects nested Google-derived fields on write', () => {
  it('blocks nested polyline or rawDurationMs inside any written item', async () => {
    const store = new InMemoryDocumentStore();
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk('d1'), sk: SK.PROFILE },
        itemType: 'PROFILE',
        item: { deviceId: 'd1', status: 'active', tokenVersion: 1 },
      },
    ]);
    const writer = new ItemWriter(store, routeApiAllowList);
    await expect(
      writer.transactWrite('d1', [
        profileActiveCheck('d1'),
        {
          kind: 'put',
          key: { pk: 'TRIP#d1#t1', sk: SK.PLAN },
          itemType: 'PLAN',
          item: { tripId: 't1', meta: { encodedPolyline: 'abc' } },
        },
      ]),
    ).rejects.toThrow(/FORBIDDEN_PERSISTED_FIELD/);
  });
});

