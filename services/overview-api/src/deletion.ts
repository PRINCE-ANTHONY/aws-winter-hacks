import { DeleteDeviceRequestSchema } from '@winterwise/contracts';
import {
  DAY_MS,
  HttpError,
  IP_QUOTA_LIMITS,
  ItemWriter,
  SK,
  TransactionCancelledError,
  authenticateRequest,
  devicePk,
  enforceQuota,
  errorResponse,
  hashIp,
  jsonResponse,
  parseJsonBody,
  receiptPk,
  type ApiResponse,
  type AuthConfig,
  type DocumentStore,
  type TxAction,
} from '@winterwise/shared';
import { overviewApiAllowList } from './allowlist';

export const RECEIPT_DELETING_TTL_SEC = Math.floor((7 * DAY_MS) / 1000);
export const RECEIPT_COMPLETE_TTL_SEC = Math.floor(DAY_MS / 1000); // 24 h after complete (spec 11.4)
export const STALLED_CLEANUP_RETRY_MS = 5 * 60_000;
const CLEANUP_BATCH_SIZE = 25;

export const HONEST_DELETION_NOTICE =
  'Deletion removes active WinterWise records. If cleanup is interrupted and never polled, remaining items expire via TTL (up to 90 days plus 48 hours) and S3 lifecycle rules; TTL is retention, not verified erasure. Chrome Web Speech audio and enabled Bedrock invocation logs are outside app erasure.';

export interface DeletionHooks {
  invokeTrackerEraseDevice?: (deviceId: string) => Promise<void>;
  invokeRouteEraseDevice?: (deviceId: string) => Promise<void>;
  deleteTranscribeJobs?: (jobNames: string[]) => Promise<void>;
  deleteVoicePrefixObjects?: (deviceId: string) => Promise<void>;
}

/**
 * DELETE /v1/device body { receiptId } (spec v3.7 §11.4).
 * Atomically inserts RECEIPT#receiptId and locks PROFILE (status=deleting, tokenVersion+1, deleteStep=1).
 * Handles duplicate/race calls with the same receiptId cleanly by answering 202.
 */
export async function handleDeleteDevice(ctx: {
  store: DocumentStore;
  auth: AuthConfig;
  authHeader: string | undefined;
  rawBody: string | undefined;
  nowMs?: number;
}): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const body = parseJsonBody(ctx.rawBody, DeleteDeviceRequestSchema);

    const rKey = { pk: receiptPk(body.receiptId), sk: SK.RECEIPT_STATUS };
    const pKey = { pk: devicePk(device.deviceId), sk: SK.PROFILE };
    const writer = new ItemWriter(ctx.store, overviewApiAllowList);

    try {
      await writer.transactWrite(
        device.deviceId,
        [
          {
            kind: 'put',
            key: rKey,
            itemType: 'RECEIPT#',
            item: {
              receiptId: body.receiptId,
              deviceId: device.deviceId,
              status: 'deleting',
              step: 1,
              updatedAtMs: nowMs,
              expireAt: Math.floor(nowMs / 1000) + RECEIPT_DELETING_TTL_SEC,
            },
            condition: { notExists: true },
          },
          {
            kind: 'update',
            key: pKey,
            itemType: 'PROFILE',
            set: {
              status: 'deleting',
              tokenVersion: device.tokenVersion + 1,
              deleteStep: 1,
            },
            condition: { equals: { status: 'active', tokenVersion: device.tokenVersion } },
          },
        ],
        { allowWithoutProfileCheck: true }, // the Update itself checks PROFILE status='active' on the same key
      );
    } catch (err) {
      if (err instanceof TransactionCancelledError) {
        // Race with same receiptId: if RECEIPT belongs to this device, return 202 (spec 11.4 step 1).
        const existingReceipt = await ctx.store.get(rKey, { consistentRead: true });
        if (existingReceipt && existingReceipt.deviceId === device.deviceId) {
          return jsonResponse(202, {
            receiptId: body.receiptId,
            status: existingReceipt.status === 'complete' ? 'complete' : 'deleting',
          });
        }
        throw new HttpError(409, 'CONFLICT', 'Device deletion already in progress');
      }
      throw err;
    }

    return jsonResponse(202, {
      receiptId: body.receiptId,
      status: 'deleting',
    });
  } catch (err) {
    return errorResponse(err);
  }
}

async function setReceiptProgress(
  store: DocumentStore,
  deviceId: string,
  receiptId: string,
  step: number,
  nowMs: number,
  complete = false,
): Promise<void> {
  const writer = new ItemWriter(store, overviewApiAllowList);
  await writer.transactWrite(
    deviceId,
    [
      {
        kind: 'update',
        key: { pk: receiptPk(receiptId), sk: SK.RECEIPT_STATUS },
        itemType: 'RECEIPT#',
        set: {
          status: complete ? 'complete' : 'deleting',
          step,
          updatedAtMs: nowMs,
          expireAt: Math.floor(nowMs / 1000) + (complete ? RECEIPT_COMPLETE_TTL_SEC : RECEIPT_DELETING_TTL_SEC),
        },
      },
    ],
    { allowWithoutProfileCheck: true }, // deletion runs after PROFILE is marked deleting / removed
  );
}

/**
 * Ordered, idempotent, resumable cleanup steps 3..8 (spec v3.7 §11.4).
 * Never uses device tokens. Deletes PROFILE last and sets RECEIPT status='complete' (+24h TTL).
 */
export async function runDeviceCleanup(
  store: DocumentStore,
  receiptId: string,
  hooks: DeletionHooks = {},
  nowMs = Date.now(),
): Promise<{ status: 'complete'; step: number }> {
  const rKey = { pk: receiptPk(receiptId), sk: SK.RECEIPT_STATUS };
  const receipt = await store.get(rKey, { consistentRead: true });
  if (!receipt) {
    throw new HttpError(404, 'NOT_FOUND', 'Deletion receipt not found');
  }
  if (receipt.status === 'complete') {
    return { status: 'complete', step: 8 };
  }
  const deviceId = String(receipt.deviceId);
  const devPk = devicePk(deviceId);
  const writer = new ItemWriter(store, overviewApiAllowList);

  // Step 3: internal IAM erase calls to tracker-api and route-api.
  if (hooks.invokeTrackerEraseDevice) await hooks.invokeTrackerEraseDevice(deviceId);
  if (hooks.invokeRouteEraseDevice) await hooks.invokeRouteEraseDevice(deviceId);
  await setReceiptProgress(store, deviceId, receiptId, 3, nowMs);

  // Step 4: read JOB# items, then delete named Transcribe jobs.
  const jobs = await store.queryPrefix(devPk, 'JOB#', { consistentRead: true });
  const jobNames = jobs
    .map((j) => (typeof j.transcribeJobName === 'string' ? j.transcribeJobName : null))
    .filter((x): x is string => x !== null);
  if (jobNames.length > 0 && hooks.deleteTranscribeJobs) {
    await hooks.deleteTranscribeJobs(jobNames);
  }
  await setReceiptProgress(store, deviceId, receiptId, 4, nowMs);

  // Step 5: delete voice prefix objects.
  if (hooks.deleteVoicePrefixObjects) {
    await hooks.deleteVoicePrefixObjects(deviceId);
  }
  await setReceiptProgress(store, deviceId, receiptId, 5, nowMs);

  // Step 6: delete overview-owned items in paginated batches (<= 25 per tx).
  for (const prefix of ['TERR#', 'ANN#', 'DRAFT#', 'JOB#', 'MUT#']) {
    let items = await store.queryPrefix(devPk, prefix, { consistentRead: true });
    while (items.length > 0) {
      const batch = items.slice(0, CLEANUP_BATCH_SIZE);
      const itemType = prefix;
      const actions: TxAction[] = batch.map((it) => ({
        kind: 'delete',
        key: { pk: devPk, sk: it.sk },
        itemType,
      }));
      await writer.transactWrite(deviceId, actions, { allowWithoutProfileCheck: true });
      items = items.slice(batch.length);
    }
  }
  await setReceiptProgress(store, deviceId, receiptId, 6, nowMs);

  // Step 7: delete PROFILE last.
  await writer.transactWrite(
    deviceId,
    [{ kind: 'delete', key: { pk: devPk, sk: SK.PROFILE }, itemType: 'PROFILE' }],
    { allowWithoutProfileCheck: true },
  );

  // Step 8: mark RECEIPT complete (expires 24 h later).
  await setReceiptProgress(store, deviceId, receiptId, 8, nowMs, true);
  return { status: 'complete', step: 8 };
}

/**
 * GET /v1/deletions/{receiptId} (public exception; authorized by 128-bit receiptId capability, spec 11.1 & 11.4).
 * 404 means DELETE transaction never ran -> client resends DELETE.
 * If stalled >= 5 minutes in deleting state, re-runs idempotent cleanup.
 */
export async function handleGetDeletionStatus(ctx: {
  store: DocumentStore;
  auth: AuthConfig;
  receiptId: string;
  sourceIp: string;
  nowMs?: number;
  hooks?: DeletionHooks;
  autoResumeStalled?: boolean;
}): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const ipHash = hashIp(ctx.auth.secret, ctx.sourceIp);
    await enforceQuota(ctx.store, {
      scope: 'ip',
      key: ipHash,
      quotaClass: 'deletion_poll',
      limit: IP_QUOTA_LIMITS.deletion_poll,
      nowMs,
    });

    const receipt = await ctx.store.get({ pk: receiptPk(ctx.receiptId), sk: SK.RECEIPT_STATUS }, { consistentRead: true });
    if (!receipt) {
      throw new HttpError(404, 'NOT_FOUND', 'Deletion receipt not found; DELETE may not have committed');
    }

    const updatedAtMs = Number(receipt.updatedAtMs);
    if (
      receipt.status === 'deleting' &&
      ctx.autoResumeStalled !== false &&
      nowMs - updatedAtMs >= STALLED_CLEANUP_RETRY_MS
    ) {
      await runDeviceCleanup(ctx.store, ctx.receiptId, ctx.hooks, nowMs);
      const refreshed = await ctx.store.get({ pk: receiptPk(ctx.receiptId), sk: SK.RECEIPT_STATUS }, { consistentRead: true });
      return jsonResponse(200, {
        receiptId: ctx.receiptId,
        status: refreshed?.status === 'complete' ? 'complete' : 'deleting',
        step: Number(refreshed?.step ?? 8),
        updatedAtMs: Number(refreshed?.updatedAtMs ?? nowMs),
        honestNotice: HONEST_DELETION_NOTICE,
      });
    }

    const profileExists =
      (await ctx.store.get({ pk: devicePk(String(receipt.deviceId)), sk: SK.PROFILE }, { consistentRead: true })) !== null;
    const status = receipt.status === 'complete' || !profileExists ? 'complete' : 'deleting';

    return jsonResponse(200, {
      receiptId: ctx.receiptId,
      status,
      step: Number(receipt.step),
      updatedAtMs,
      honestNotice: HONEST_DELETION_NOTICE,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

