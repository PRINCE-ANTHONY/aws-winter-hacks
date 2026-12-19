import { describe, expect, it } from 'vitest';
import {
  CreateDeviceResponseSchema,
  DeleteDeviceResponseSchema,
  DeletionStatusResponseSchema,
} from '@winterwise/contracts';
import {
  DAY_MS,
  InMemoryDocumentStore,
  SK,
  authenticateRequest,
  devicePk,
  receiptPk,
} from '@winterwise/shared';
import { handleCreateDevice } from '../src/device';
import {
  STALLED_CLEANUP_RETRY_MS,
  handleDeleteDevice,
  handleGetDeletionStatus,
  runDeviceCleanup,
} from '../src/deletion';
import { MAX_ANNOUNCEMENTS_REFRESH, MAX_TERRACES_REFRESH, refreshOverviewRetention } from '../src/retention';

const AUTH_CFG = {
  secret: 'deletion-test-hmac-secret-32-bytes-minimum',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

const NOW = Date.parse('2026-12-20T09:00:00+05:30');

describe('overview-api deletion flow & retention (spec 11.2 & 11.4, EDGE #17)', () => {
  it('returns 404 before DELETE ran, locks device on DELETE, polls without token after revocation, and finishes multi-page cleanup', async () => {
    const store = new InMemoryDocumentStore();
    const created = CreateDeviceResponseSchema.parse(
      JSON.parse((await handleCreateDevice({ store, auth: AUTH_CFG, sourceIp: '198.51.100.10', nowMs: NOW })).body),
    );
    const authHeader = `Bearer ${created.accessToken}`;
    const receiptId = '0123456789abcdef0123456789abcdef';

    // Lost-response check: 404 before DELETE committed -> client resends DELETE
    const before = await handleGetDeletionStatus({
      store,
      auth: AUTH_CFG,
      receiptId,
      sourceIp: '198.51.100.10',
      nowMs: NOW,
    });
    expect(before.statusCode).toBe(404);

    // Seed > 25 announcements + a JOB# item to exercise multi-page cleanup & Transcribe job deletion
    await store.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk(created.deviceId), sk: SK.job('u1') },
        itemType: 'JOB#',
        item: { transcribeJobName: 'ww-transcribe-u1' },
      },
      ...Array.from({ length: 30 }, (_, i) => ({
        kind: 'put' as const,
        key: { pk: devicePk(created.deviceId), sk: SK.ann(`a${i}`) },
        itemType: 'ANN#',
        item: { id: `a${i}` },
      })),
    ]);

    const delRes = await handleDeleteDevice({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      rawBody: JSON.stringify({ receiptId }),
    });
    expect(delRes.statusCode).toBe(202);
    expect(DeleteDeviceResponseSchema.parse(JSON.parse(delRes.body)).status).toBe('deleting');

    // Old token is immediately dead (tokenVersion bumped, status=deleting)
    await expect(authenticateRequest(store, AUTH_CFG, authHeader, NOW + 1000)).rejects.toThrow(/deleting/i);

    // Poll WITHOUT token works right after revocation!
    const deletingPoll = DeletionStatusResponseSchema.parse(
      JSON.parse(
        (
          await handleGetDeletionStatus({
            store,
            auth: AUTH_CFG,
            receiptId,
            sourceIp: '198.51.100.10',
            nowMs: NOW + 1000,
          })
        ).body,
      ),
    );
    expect(deletingPoll.status).toBe('deleting');
    expect(deletingPoll.honestNotice.toLowerCase()).toContain('not verified erasure');

    // Simulate stalled cleanup (> 5 min with no progress) -> auto-resumes idempotent cleanup!
    const deletedJobs: string[] = [];
    let trackerErased = false;
    let routeErased = false;
    let voiceErased = false;

    const resumed = DeletionStatusResponseSchema.parse(
      JSON.parse(
        (
          await handleGetDeletionStatus({
            store,
            auth: AUTH_CFG,
            receiptId,
            sourceIp: '198.51.100.10',
            nowMs: NOW + STALLED_CLEANUP_RETRY_MS + 1000,
            hooks: {
              invokeTrackerEraseDevice: async () => {
                trackerErased = true;
              },
              invokeRouteEraseDevice: async () => {
                routeErased = true;
              },
              deleteTranscribeJobs: async (names) => {
                deletedJobs.push(...names);
              },
              deleteVoicePrefixObjects: async () => {
                voiceErased = true;
              },
            },
          })
        ).body,
      ),
    );
    expect(resumed.status).toBe('complete');
    expect(resumed.step).toBe(8);
    expect(trackerErased && routeErased && voiceErased).toBe(true);
    expect(deletedJobs).toEqual(['ww-transcribe-u1']);

    // PROFILE and all ANN# items gone; RECEIPT# outlives device partition (24 h TTL)
    expect(await store.get({ pk: devicePk(created.deviceId), sk: SK.PROFILE })).toBeNull();
    expect(await store.queryPrefix(devicePk(created.deviceId), 'ANN#')).toHaveLength(0);
    expect(await store.get({ pk: receiptPk(receiptId), sk: SK.RECEIPT_STATUS })).not.toBeNull();

    // Idempotent re-run succeeds safely
    await expect(runDeviceCleanup(store, receiptId, {}, NOW + 600_000)).resolves.toEqual({ status: 'complete', step: 8 });
  });

  it('enforces 7-day throttle and caps (20 terraces, 200 notices) on retention refresh (spec 11.2)', async () => {
    const store = new InMemoryDocumentStore();
    const created = CreateDeviceResponseSchema.parse(
      JSON.parse((await handleCreateDevice({ store, auth: AUTH_CFG, sourceIp: '198.51.100.11', nowMs: NOW })).body),
    );
    for (let i = 0; i < 25; i++) {
      await store.transactWrite([
        {
          kind: 'put',
          key: { pk: devicePk(created.deviceId), sk: SK.terr(`t${i}`) },
          itemType: 'TERR#',
          item: { terraceId: `t${i}`, expireAt: 100 },
        },
      ]);
    }
    const r1 = await refreshOverviewRetention(store, created.deviceId, NOW);
    expect(r1.refreshed).toBe(true);
    expect(r1.count).toBe(1 + MAX_TERRACES_REFRESH);
    expect(MAX_ANNOUNCEMENTS_REFRESH).toBe(200);

    // Within 7 days -> skipped
    const r2 = await refreshOverviewRetention(store, created.deviceId, NOW + DAY_MS);
    expect(r2.refreshed).toBe(false);
  });
});

