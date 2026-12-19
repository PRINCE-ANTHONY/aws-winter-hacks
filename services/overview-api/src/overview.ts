import { randomUUID } from 'node:crypto';
import {
  CreateAnnouncementRequestSchema,
  UpdateAnnouncementRequestSchema,
  UpdateSelectionRequestSchema,
  UpsertTerraceRequestSchema,
  type Announcement,
  type HourlyWeather,
  type LegDef,
  type Plan,
  type Terrace,
  type Trip,
  type WeatherSnapshot,
} from '@winterwise/contracts';
import {
  DAY_MS,
  DEVICE_QUOTA_LIMITS,
  HttpError,
  ItemWriter,
  SK,
  TransactionCancelledError,
  authenticateRequest,
  devicePk,
  enforceQuota,
  errorResponse,
  jsonResponse,
  parseJsonBody,
  profileActiveCheck,
  sha256Hex,
  tripPk,
  type ApiResponse,
  type AuthConfig,
  type DocumentStore,
  type TxAction,
} from '@winterwise/shared';
import { overviewApiAllowList } from './allowlist';

export interface OverviewHandlerCtx {
  store: DocumentStore;
  auth: AuthConfig;
  authHeader: string | undefined;
  nowMs?: number;
}

const NINETY_DAYS_SEC = Math.floor((90 * DAY_MS) / 1000);
const MUT_TTL_SEC = Math.floor((7 * DAY_MS) / 1000);

function digestOf(method: string, path: string, body: unknown): string {
  return sha256Hex(JSON.stringify([method, path, body]));
}

async function readMut(store: DocumentStore, deviceId: string, clientMutationId: string, digest: string) {
  const mut = await store.get({ pk: devicePk(deviceId), sk: SK.mut(clientMutationId) }, { consistentRead: true });
  if (!mut) return null;
  if (mut.digest !== digest) {
    throw new HttpError(409, 'CONFLICT', 'clientMutationId already used with different body');
  }
  return { id: String(mut.id), revision: Number(mut.revision) };
}

async function loadTripById(store: DocumentStore, deviceId: string, tripId: string): Promise<Trip | null> {
  const pk = tripPk(deviceId, tripId);
  const header = await store.get({ pk, sk: SK.HEADER }, { consistentRead: true });
  if (!header) return null;
  const legItems = await store.queryPrefix(pk, 'LEG#', { consistentRead: true });
  const legs = legItems
    .map((l) => {
      const { pk: _pk, sk: _sk, expireAt: _exp, ...rest } = l;
      return rest as unknown as LegDef;
    })
    .sort((a, b) => a.order - b.order);
  const { pk: _pk, sk: _sk, ...h } = header;
  return {
    ...(h as unknown as Omit<Trip, 'outboundLegs' | 'returnLegs' | 'legs'>),
    outboundLegs: legs.filter((l) => l.direction === 'outbound'),
    returnLegs: legs.filter((l) => l.direction === 'return'),
  };
}

/**
 * PUT /v1/device/selection (owner: overview-api; spec 5.1 & 11.3).
 */
export async function handleUpdateSelection(
  ctx: OverviewHandlerCtx & { rawBody: string | undefined },
): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    await enforceQuota(ctx.store, {
      scope: 'device',
      key: device.deviceId,
      quotaClass: 'api',
      limit: DEVICE_QUOTA_LIMITS.api,
      nowMs,
    });

    const body = parseJsonBody(ctx.rawBody, UpdateSelectionRequestSchema);
    const digest = digestOf('PUT', '/v1/device/selection', body);
    const replay = await readMut(ctx.store, device.deviceId, body.clientMutationId, digest);
    if (replay) {
      return jsonResponse(200, { replayed: true, id: replay.id, revision: replay.revision });
    }

    const profileKey = { pk: devicePk(device.deviceId), sk: SK.PROFILE };
    const profile = await ctx.store.get(profileKey, { consistentRead: true });
    if (!profile || profile.status !== 'active') throw new HttpError(401, 'UNAUTHORIZED', 'Device inactive');
    const currentRev = typeof profile.selectionRev === 'number' ? profile.selectionRev : 0;
    if (body.baseRev !== currentRev) {
      return jsonResponse(200, { applied: false, reason: 'stale', currentRev });
    }

    const nextRev = currentRev + 1;
    const expireAt = Math.floor(nowMs / 1000) + NINETY_DAYS_SEC;
    const writer = new ItemWriter(ctx.store, overviewApiAllowList);
    // Single-resource update directly checks PROFILE status='active' on the same key (no duplicate key).
    await writer.transactWrite(
      device.deviceId,
      [
        {
          kind: 'put',
          key: { pk: devicePk(device.deviceId), sk: SK.mut(body.clientMutationId) },
          itemType: 'MUT#',
          item: {
            clientMutationId: body.clientMutationId,
            digest,
            id: device.deviceId,
            revision: nextRev,
            expireAt: Math.floor(nowMs / 1000) + MUT_TTL_SEC,
          },
          condition: { notExists: true },
        },
        {
          kind: 'update',
          key: profileKey,
          itemType: 'PROFILE',
          set: {
            selectedTripId: body.selectedTripId,
            selectionRev: nextRev,
            expireAt,
          },
          condition: { equals: { status: 'active', tokenVersion: device.tokenVersion } },
        },
      ],
      { allowWithoutProfileCheck: true },
    );

    return jsonResponse(200, { applied: true, id: device.deviceId, revision: nextRev });
  } catch (err) {
    if (err instanceof TransactionCancelledError) {
      return errorResponse(new HttpError(409, 'CONFLICT', 'Selection update conflict'));
    }
    return errorResponse(err);
  }
}

/**
 * GET /v1/overview?tripId= (spec v3.7 §11.3).
 * Resolution order: explicit owned tripId -> tracked trip (TRACKSTATE) -> PROFILE.selectedTripId (validated; dangling = null).
 */
export async function handleGetOverview(
  ctx: OverviewHandlerCtx & { tripId?: string; weather?: WeatherSnapshot | null; hourlyWeather?: HourlyWeather[] },
): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    await enforceQuota(ctx.store, {
      scope: 'device',
      key: device.deviceId,
      quotaClass: 'poll',
      limit: DEVICE_QUOTA_LIMITS.poll,
      nowMs,
    });

    const devPk = devicePk(device.deviceId);
    const profile = await ctx.store.get({ pk: devPk, sk: SK.PROFILE }, { consistentRead: true });
    const rawSelectedId = typeof profile?.selectedTripId === 'string' ? profile.selectedTripId : null;
    const selectedPointer = rawSelectedId
      ? await ctx.store.get({ pk: devPk, sk: SK.tripPointer(rawSelectedId) }, { consistentRead: true })
      : null;
    // Dangling selectedTripId reads as null (never cleared on delete; validated on every read).
    const validatedSelectedTripId = selectedPointer ? rawSelectedId : null;

    const trackState = await ctx.store.get({ pk: devPk, sk: SK.TRACKSTATE }, { consistentRead: true });
    const trackedTripId = typeof trackState?.tripId === 'string' ? trackState.tripId : null;

    let resolvedTripId: string | null = null;
    if (ctx.tripId) {
      const ptr = await ctx.store.get({ pk: devPk, sk: SK.tripPointer(ctx.tripId) }, { consistentRead: true });
      if (ptr) resolvedTripId = ctx.tripId;
    } else if (trackedTripId) {
      resolvedTripId = trackedTripId;
    } else {
      resolvedTripId = validatedSelectedTripId;
    }

    const resolvedTrip = resolvedTripId ? await loadTripById(ctx.store, device.deviceId, resolvedTripId) : null;
    let plan: Plan | null = null;
    if (resolvedTripId) {
      const rawPlan = await ctx.store.get({ pk: tripPk(device.deviceId, resolvedTripId), sk: SK.PLAN }, { consistentRead: true });
      if (rawPlan) {
        const { pk: _pk, sk: _sk, expireAt: _exp, ...p } = rawPlan;
        plan = p as unknown as Plan;
      }
    }

    const annItems = await ctx.store.queryPrefix(devPk, 'ANN#', { consistentRead: true });
    const announcements: Announcement[] = annItems.map((it) => {
      const { pk: _pk, sk: _sk, expireAt: _exp, ...rest } = it;
      return rest as unknown as Announcement;
    });

    const terrItems = await ctx.store.queryPrefix(devPk, 'TERR#', { consistentRead: true });
    const terraces: Terrace[] = terrItems.map((it) => {
      const { pk: _pk, sk: _sk, expireAt: _exp, ...rest } = it;
      return rest as unknown as Terrace;
    });

    return jsonResponse(200, {
      selectedTripId: validatedSelectedTripId,
      resolvedTrip,
      plan,
      isTracked: resolvedTripId !== null && resolvedTripId === trackedTripId,
      weather: ctx.weather ?? null,
      ...(ctx.hourlyWeather !== undefined ? { hourlyWeather: ctx.hourlyWeather } : {}),
      announcements,
      terraces,
      serverTimeMs: nowMs,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

// --- Announcements CRUD (spec 11.3) ---

export async function handleListAnnouncements(ctx: OverviewHandlerCtx): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const rows = await ctx.store.queryPrefix(devicePk(device.deviceId), 'ANN#', { consistentRead: true });
    const items = rows.map((r) => {
      const { pk: _pk, sk: _sk, expireAt: _exp, ...rest } = r;
      return rest as unknown as Announcement;
    });
    return jsonResponse(200, { items });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleCreateAnnouncement(
  ctx: OverviewHandlerCtx & { rawBody: string | undefined; aiAvailable?: boolean },
): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    await enforceQuota(ctx.store, {
      scope: 'device',
      key: device.deviceId,
      quotaClass: 'api',
      limit: DEVICE_QUOTA_LIMITS.api,
      nowMs,
    });

    const body = parseJsonBody(ctx.rawBody, CreateAnnouncementRequestSchema);
    const digest = digestOf('POST', '/v1/announcements', body);
    const replay = await readMut(ctx.store, device.deviceId, body.clientMutationId, digest);
    if (replay) {
      return jsonResponse(200, { replayed: true, id: replay.id, revision: replay.revision });
    }

    const id = `ann-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const expireAt = Math.floor(nowMs / 1000) + NINETY_DAYS_SEC;
    // Spec 11.3: if AI is unavailable, save original and mark "unavailable" — NEVER "no conflict".
    const comparisonStatus = ctx.aiAvailable === false ? 'unavailable' : 'ok';

    const ann: Announcement = {
      id,
      originalText: body.originalText,
      source: body.source,
      ...(body.author !== undefined ? { author: body.author } : {}),
      ...(body.publishedAtMs !== undefined ? { publishedAtMs: body.publishedAtMs } : {}),
      receivedAtMs: nowMs,
      ...(body.deadlineMs !== undefined ? { deadlineMs: body.deadlineMs } : {}),
      importance: body.importance,
      ...(body.userNotes !== undefined ? { userNotes: body.userNotes } : {}),
      extractedFields: body.extractedFields ?? {},
      possibleConflictIds: [],
      comparisonStatus,
      verified: false,
      rev: 0,
    };

    const writer = new ItemWriter(ctx.store, overviewApiAllowList);
    await writer.transactWrite(device.deviceId, [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      {
        kind: 'put',
        key: { pk: devicePk(device.deviceId), sk: SK.mut(body.clientMutationId) },
        itemType: 'MUT#',
        item: {
          clientMutationId: body.clientMutationId,
          digest,
          id,
          revision: 0,
          expireAt: Math.floor(nowMs / 1000) + MUT_TTL_SEC,
        },
        condition: { notExists: true },
      },
      {
        kind: 'put',
        key: { pk: devicePk(device.deviceId), sk: SK.ann(id) },
        itemType: 'ANN#',
        item: { ...ann, expireAt },
        condition: { notExists: true },
      },
    ]);
    return jsonResponse(201, { applied: true, id, revision: 0 });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleUpdateAnnouncement(
  ctx: OverviewHandlerCtx & { id: string; rawBody: string | undefined },
): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const body = parseJsonBody(ctx.rawBody, UpdateAnnouncementRequestSchema);
    const digest = digestOf('PUT', `/v1/announcements/${ctx.id}`, body);
    const replay = await readMut(ctx.store, device.deviceId, body.clientMutationId, digest);
    if (replay) return jsonResponse(200, { replayed: true, id: replay.id, revision: replay.revision });

    const key = { pk: devicePk(device.deviceId), sk: SK.ann(ctx.id) };
    const existing = await ctx.store.get(key, { consistentRead: true });
    if (!existing) throw new HttpError(404, 'NOT_FOUND', 'Announcement not found');
    const currentRev = Number(existing.rev);
    if (body.baseRev !== currentRev) {
      return jsonResponse(200, { applied: false, reason: 'stale', currentRev });
    }
    const nextRev = currentRev + 1;
    const expireAt = Math.floor(nowMs / 1000) + NINETY_DAYS_SEC;

    const writer = new ItemWriter(ctx.store, overviewApiAllowList);
    await writer.transactWrite(device.deviceId, [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      {
        kind: 'put',
        key: { pk: devicePk(device.deviceId), sk: SK.mut(body.clientMutationId) },
        itemType: 'MUT#',
        item: { clientMutationId: body.clientMutationId, digest, id: ctx.id, revision: nextRev, expireAt: Math.floor(nowMs / 1000) + MUT_TTL_SEC },
        condition: { notExists: true },
      },
      {
        kind: 'update',
        key,
        itemType: 'ANN#',
        set: {
          rev: nextRev,
          expireAt,
          ...(body.userNotes !== undefined ? { userNotes: body.userNotes } : {}),
          ...(body.importance !== undefined ? { importance: body.importance } : {}),
          ...(body.deadlineMs !== undefined ? { deadlineMs: body.deadlineMs } : {}),
          ...(body.extractedFields !== undefined ? { extractedFields: body.extractedFields } : {}),
        },
        condition: { equals: { rev: currentRev } },
      },
    ]);
    return jsonResponse(200, { applied: true, id: ctx.id, revision: nextRev });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleDeleteAnnouncement(ctx: OverviewHandlerCtx & { id: string }): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const writer = new ItemWriter(ctx.store, overviewApiAllowList);
    await writer.transactWrite(device.deviceId, [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      { kind: 'delete', key: { pk: devicePk(device.deviceId), sk: SK.ann(ctx.id) }, itemType: 'ANN#' },
    ]);
    return jsonResponse(200, { deleted: true });
  } catch (err) {
    return errorResponse(err);
  }
}

// --- Terraces CRUD ---

export async function handleListTerraces(ctx: OverviewHandlerCtx): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const rows = await ctx.store.queryPrefix(devicePk(device.deviceId), 'TERR#', { consistentRead: true });
    const items = rows.map((r) => {
      const { pk: _pk, sk: _sk, expireAt: _exp, ...rest } = r;
      return rest as unknown as Terrace;
    });
    return jsonResponse(200, { items });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleUpsertTerrace(
  ctx: OverviewHandlerCtx & { rawBody: string | undefined },
): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const body = parseJsonBody(ctx.rawBody, UpsertTerraceRequestSchema);
    const digest = digestOf('PUT', '/v1/terrace', body);
    const replay = await readMut(ctx.store, device.deviceId, body.clientMutationId, digest);
    if (replay) return jsonResponse(200, { replayed: true, id: replay.id, revision: replay.revision });

    const key = { pk: devicePk(device.deviceId), sk: SK.terr(body.terrace.terraceId) };
    const existing = await ctx.store.get(key, { consistentRead: true });
    const currentRev = existing ? Number(existing.rev) : -1;
    if (existing && body.baseRev !== undefined && body.baseRev !== currentRev) {
      return jsonResponse(200, { applied: false, reason: 'stale', currentRev });
    }
    const nextRev = existing ? currentRev + 1 : 0;
    const expireAt = Math.floor(nowMs / 1000) + NINETY_DAYS_SEC;

    const actions: TxAction[] = [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      {
        kind: 'put',
        key: { pk: devicePk(device.deviceId), sk: SK.mut(body.clientMutationId) },
        itemType: 'MUT#',
        item: { clientMutationId: body.clientMutationId, digest, id: body.terrace.terraceId, revision: nextRev, expireAt: Math.floor(nowMs / 1000) + MUT_TTL_SEC },
        condition: { notExists: true },
      },
      {
        kind: 'put',
        key,
        itemType: 'TERR#',
        item: { ...body.terrace, rev: nextRev, updatedAtMs: nowMs, expireAt },
        ...(existing ? { condition: { equals: { rev: currentRev } } } : { condition: { notExists: true } }),
      },
    ];

    const writer = new ItemWriter(ctx.store, overviewApiAllowList);
    await writer.transactWrite(device.deviceId, actions);
    return jsonResponse(existing ? 200 : 201, { applied: true, id: body.terrace.terraceId, revision: nextRev });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleDeleteTerrace(ctx: OverviewHandlerCtx & { id: string }): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const writer = new ItemWriter(ctx.store, overviewApiAllowList);
    await writer.transactWrite(device.deviceId, [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      { kind: 'delete', key: { pk: devicePk(device.deviceId), sk: SK.terr(ctx.id) }, itemType: 'TERR#' },
    ]);
    return jsonResponse(200, { deleted: true });
  } catch (err) {
    return errorResponse(err);
  }
}

