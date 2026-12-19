import {
  CreateTripRequestSchema,
  DuplicateTripRequestSchema,
  ReplaceLegsRequestSchema,
  UpdateTripRequestSchema,
  type LegDef,
  type Transfer,
  type Trip,
} from '@winterwise/contracts';
import {
  DAY_MS,
  DEVICE_QUOTA_LIMITS,
  HttpError,
  ItemWriter,
  SK,
  TRIP_MAX_BODY_BYTES,
  TransactionCancelledError,
  authenticateRequest,
  deriveTripId,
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
  type StoredItem,
  type TxAction,
} from '@winterwise/shared';
import { routeApiAllowList } from './allowlist';

export interface RouteHandlerCtx {
  store: DocumentStore;
  auth: AuthConfig;
  authHeader: string | undefined;
  nowMs?: number;
}

const MUT_TTL_SEC = Math.floor((7 * DAY_MS) / 1000);
const TRIP_EXPIRE_OFFSET_SEC = Math.floor((7 * DAY_MS) / 1000);

function tzOffsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  const h = get('hour') === 24 ? 0 : get('hour');
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), h, get('minute'), get('second'));
  return Math.round((asUtc - utcMs) / 60_000);
}

/**
 * Spec v3.7 §7.1: v1 rejects dates with a timezone offset transition (DST change) on the selected day.
 */
export function hasDstTransitionOnLocalDate(targetMs: number, timeZone: string): boolean {
  // Validate IANA timezone string first.
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(targetMs));
  } catch {
    throw new HttpError(422, 'UNPROCESSABLE_ENTITY', `Invalid IANA timezone: ${timeZone}`);
  }
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(targetMs));
  const baseUtc = Date.parse(`${dateStr}T00:00:00Z`);
  // Sample hourly across [base - 14h, base + 38h] covering the entire local calendar date in any zone.
  const offsets = new Set<number>();
  for (let h = -14; h <= 38; h++) {
    const sampleMs = baseUtc + h * 3_600_000;
    const sampleDate = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(sampleMs));
    if (sampleDate === dateStr) {
      offsets.add(tzOffsetMinutes(sampleMs, timeZone));
    }
  }
  return offsets.size > 1;
}

function assertValidTimeZoneForDate(targetMs: number, timeZone: string): void {
  if (hasDstTransitionOnLocalDate(targetMs, timeZone)) {
    throw new HttpError(422, 'UNPROCESSABLE_ENTITY', `Timezone ${timeZone} has a DST transition on the selected day (unsupported in v1)`);
  }
}

function assertLegLimits(outboundLegs: readonly LegDef[], returnLegs: readonly LegDef[]): void {
  if (outboundLegs.length > 12 || returnLegs.length > 12) {
    throw new HttpError(422, 'UNPROCESSABLE_ENTITY', 'Max 12 legs per direction (24 per trip)');
  }
  const outRoad = outboundLegs.filter((l) => l.source === 'road_drive').length;
  const retRoad = returnLegs.filter((l) => l.source === 'road_drive').length;
  if (outRoad > 6 || retRoad > 6) {
    throw new HttpError(422, 'UNPROCESSABLE_ENTITY', 'Max 6 road legs per planned direction');
  }
  const seenIds = new Set<string>();
  for (const leg of [...outboundLegs, ...returnLegs]) {
    if (seenIds.has(leg.legId)) {
      throw new HttpError(422, 'UNPROCESSABLE_ENTITY', `Duplicate legId: ${leg.legId}`);
    }
    seenIds.add(leg.legId);
    // Defense in depth: never persist ephemeral Google bounds on leg definitions.
    if (leg.ephemeralM !== undefined || leg.ephemeralMaxM !== undefined) {
      throw new HttpError(422, 'UNPROCESSABLE_ENTITY', 'Ephemeral road bounds may not be persisted in leg definitions');
    }
  }
}

function stripLegForStorage(leg: LegDef): Record<string, unknown> {
  const { ephemeralM: _m, ephemeralMaxM: _M, ...clean } = leg;
  return clean;
}

function canonicalDigest(method: string, path: string, body: unknown, baseRev: number | null): string {
  const sortObj = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortObj);
    if (v && typeof v === 'object') {
      return Object.keys(v as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          const val = (v as Record<string, unknown>)[k];
          if (val !== undefined) acc[k] = sortObj(val);
          return acc;
        }, {});
    }
    return v;
  };
  return sha256Hex(JSON.stringify([method, path, baseRev, sortObj(body)]));
}

function tripExpireAtSec(targetMs: number): number {
  return Math.floor(targetMs / 1000) + TRIP_EXPIRE_OFFSET_SEC;
}

function isOutboundStructuralChange(prev: readonly LegDef[], next: readonly LegDef[]): boolean {
  if (prev.length !== next.length) return true;
  const sig = (l: LegDef) =>
    JSON.stringify([l.legId, l.order, l.mode, l.source, l.fromPlaceId ?? null, l.toPlaceId ?? null, l.fromStopId ?? null, l.toStopId ?? null]);
  for (let i = 0; i < prev.length; i++) {
    if (sig(prev[i]) !== sig(next[i])) return true;
  }
  return false;
}

async function assembleTrip(store: DocumentStore, deviceId: string, tripId: string): Promise<Trip | null> {
  const pk = tripPk(deviceId, tripId);
  const header = await store.get({ pk, sk: SK.HEADER }, { consistentRead: true });
  if (!header) return null;
  const legItems = await store.queryPrefix(pk, 'LEG#', { consistentRead: true });
  const legs = legItems
    .map((item) => {
      const { pk: _pk, sk: _sk, expireAt: _exp, ...rest } = item;
      return rest as unknown as LegDef;
    })
    .sort((a, b) => a.order - b.order);
  const outboundLegs = legs.filter((l) => l.direction === 'outbound');
  const returnLegs = legs.filter((l) => l.direction === 'return');
  const { pk: _pk, sk: _sk, ...h } = header;
  return {
    ...(h as unknown as Omit<Trip, 'outboundLegs' | 'returnLegs' | 'legs'>),
    outboundLegs,
    returnLegs,
  };
}

function buildMutAction(deviceId: string, clientMutationId: string, digest: string, id: string, revision: number, nowMs: number): TxAction {
  return {
    kind: 'put',
    key: { pk: devicePk(deviceId), sk: SK.mut(clientMutationId) },
    itemType: 'MUT#',
    item: {
      clientMutationId,
      digest,
      id,
      revision,
      expireAt: Math.floor(nowMs / 1000) + MUT_TTL_SEC,
    },
    condition: { notExists: true },
  };
}

async function checkMutReplay(
  store: DocumentStore,
  deviceId: string,
  clientMutationId: string,
  digest: string,
): Promise<{ id: string; revision: number } | null> {
  const existing = await store.get({ pk: devicePk(deviceId), sk: SK.mut(clientMutationId) }, { consistentRead: true });
  if (!existing) return null;
  if (existing.digest !== digest) {
    throw new HttpError(409, 'CONFLICT', 'clientMutationId already used with a different request payload');
  }
  return {
    id: String(existing.id),
    revision: Number(existing.revision),
  };
}

// --- Handlers ---

export async function handleListTrips(ctx: RouteHandlerCtx): Promise<ApiResponse> {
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

    const pointers = await ctx.store.queryPrefix(devicePk(device.deviceId), 'TRIP#', { consistentRead: true });
    const items: Trip[] = [];
    for (const p of pointers) {
      const tripId = String(p.tripId);
      const assembled = await assembleTrip(ctx.store, device.deviceId, tripId);
      if (assembled) items.push(assembled);
    }
    return jsonResponse(200, { items });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleGetTrip(ctx: RouteHandlerCtx & { tripId: string }): Promise<ApiResponse> {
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

    const trip = await assembleTrip(ctx.store, device.deviceId, ctx.tripId);
    if (!trip) {
      throw new HttpError(404, 'NOT_FOUND', 'Trip not found');
    }
    return jsonResponse(200, trip);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleCreateTrip(ctx: RouteHandlerCtx & { rawBody: string | undefined }): Promise<ApiResponse> {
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

    const body = parseJsonBody(ctx.rawBody, CreateTripRequestSchema, TRIP_MAX_BODY_BYTES);
    assertValidTimeZoneForDate(body.targetMs, body.timeZone);
    assertLegLimits(body.outboundLegs, body.returnLegs);
    if (body.expectedReturnMs !== undefined && body.expectedReturnMs < body.targetMs) {
      throw new HttpError(422, 'UNPROCESSABLE_ENTITY', 'expectedReturnMs cannot be before targetMs');
    }

    const digest = canonicalDigest('POST', '/v1/trips', body, null);
    const replay = await checkMutReplay(ctx.store, device.deviceId, body.clientMutationId, digest);
    if (replay) {
      const existing = await assembleTrip(ctx.store, device.deviceId, replay.id);
      if (!existing) throw new HttpError(410, 'GONE', 'Trip no longer exists');
      return jsonResponse(200, { trip: existing, replayed: true });
    }

    const tripId = deriveTripId(ctx.auth.secret, device.deviceId, body.clientMutationId);
    const expireAt = tripExpireAtSec(body.targetMs);
    const headerItem: Record<string, unknown> = {
      owner: device.deviceId,
      tripId,
      name: body.name,
      timeZone: body.timeZone,
      targetMs: body.targetMs,
      campusBufferMin: body.campusBufferMin,
      marginMin: body.marginMin,
      ...(body.usualCommuteMin !== undefined ? { usualCommuteMin: body.usualCommuteMin } : {}),
      ...(body.expectedReturnMs !== undefined ? { expectedReturnMs: body.expectedReturnMs } : {}),
      ...(body.terraceId !== undefined ? { terraceId: body.terraceId } : {}),
      transfers: body.transfers,
      rev: 0,
      inputRevision: 0,
      structuralRev: 0,
      planRevision: 0,
      createdAtMs: nowMs,
      expireAt,
    };

    const pk = tripPk(device.deviceId, tripId);
    const actions: TxAction[] = [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      buildMutAction(device.deviceId, body.clientMutationId, digest, tripId, 0, nowMs),
      {
        kind: 'put',
        key: { pk: devicePk(device.deviceId), sk: SK.tripPointer(tripId) },
        itemType: 'TRIP#',
        item: { tripId, name: body.name, targetMs: body.targetMs, expireAt },
        condition: { notExists: true },
      },
      {
        kind: 'put',
        key: { pk, sk: SK.HEADER },
        itemType: 'HEADER',
        item: headerItem,
        condition: { notExists: true },
      },
      ...[...body.outboundLegs, ...body.returnLegs].map(
        (leg): TxAction => ({
          kind: 'put',
          key: { pk, sk: SK.leg(leg.legId) },
          itemType: 'LEG#',
          item: { ...stripLegForStorage(leg), expireAt },
          condition: { notExists: true },
        }),
      ),
    ];

    const writer = new ItemWriter(ctx.store, routeApiAllowList);
    await writer.transactWrite(device.deviceId, actions);

    const trip = await assembleTrip(ctx.store, device.deviceId, tripId);
    return jsonResponse(201, { trip });
  } catch (err) {
    if (err instanceof TransactionCancelledError) {
      return errorResponse(new HttpError(409, 'CONFLICT', 'Trip creation conflict'));
    }
    return errorResponse(err);
  }
}

export async function handleUpdateTrip(
  ctx: RouteHandlerCtx & { tripId: string; rawBody: string | undefined },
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

    const body = parseJsonBody(ctx.rawBody, UpdateTripRequestSchema, TRIP_MAX_BODY_BYTES);
    const digest = canonicalDigest('PUT', `/v1/trips/${ctx.tripId}`, body, body.baseRev);

    // Spec v3.7 §6.4 check order: authenticate -> authorize -> replay (MUT#) -> baseRev.
    const replay = await checkMutReplay(ctx.store, device.deviceId, body.clientMutationId, digest);
    if (replay) {
      return jsonResponse(200, { replayed: true, id: replay.id, revision: replay.revision });
    }

    const pk = tripPk(device.deviceId, ctx.tripId);
    const header = await ctx.store.get({ pk, sk: SK.HEADER }, { consistentRead: true });
    if (!header) {
      throw new HttpError(410, 'GONE', 'Trip missing or expired');
    }

    const currentRev = Number(header.rev);
    if (body.baseRev !== currentRev) {
      return jsonResponse(200, { applied: false, reason: 'stale', currentRev });
    }

    const nextTargetMs = body.targetMs ?? Number(header.targetMs);
    const nextTz = body.timeZone ?? String(header.timeZone);
    assertValidTimeZoneForDate(nextTargetMs, nextTz);

    const nextReturnMs = body.expectedReturnMs === null ? undefined : (body.expectedReturnMs ?? (header.expectedReturnMs as number | undefined));
    if (nextReturnMs !== undefined && nextReturnMs < nextTargetMs) {
      throw new HttpError(422, 'UNPROCESSABLE_ENTITY', 'expectedReturnMs cannot be before targetMs');
    }

    const planInputEdited =
      body.targetMs !== undefined ||
      body.timeZone !== undefined ||
      body.campusBufferMin !== undefined ||
      body.marginMin !== undefined ||
      body.expectedReturnMs !== undefined ||
      body.transfers !== undefined;

    const nextRev = currentRev + 1;
    const nextInputRev = Number(header.inputRevision) + (planInputEdited ? 1 : 0);
    const nextPlanRev = Number(header.planRevision) + (planInputEdited ? 1 : 0);
    const expireAt = tripExpireAtSec(nextTargetMs);

    const setFields: Record<string, unknown> = {
      rev: nextRev,
      inputRevision: nextInputRev,
      planRevision: nextPlanRev,
      expireAt,
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.timeZone !== undefined ? { timeZone: body.timeZone } : {}),
      ...(body.targetMs !== undefined ? { targetMs: body.targetMs } : {}),
      ...(body.campusBufferMin !== undefined ? { campusBufferMin: body.campusBufferMin } : {}),
      ...(body.marginMin !== undefined ? { marginMin: body.marginMin } : {}),
      ...(body.usualCommuteMin !== undefined ? { usualCommuteMin: body.usualCommuteMin } : {}),
      ...(body.expectedReturnMs !== undefined ? { expectedReturnMs: nextReturnMs } : {}),
      ...(body.terraceId !== undefined ? { terraceId: body.terraceId === null ? undefined : body.terraceId } : {}),
      ...(body.transfers !== undefined ? { transfers: body.transfers } : {}),
    };

    const actions: TxAction[] = [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      buildMutAction(device.deviceId, body.clientMutationId, digest, ctx.tripId, nextRev, nowMs),
      {
        kind: 'update',
        key: { pk, sk: SK.HEADER },
        itemType: 'HEADER',
        set: setFields,
        condition: { equals: { rev: currentRev } },
      },
      {
        kind: 'update',
        key: { pk: devicePk(device.deviceId), sk: SK.tripPointer(ctx.tripId) },
        itemType: 'TRIP#',
        set: {
          name: body.name ?? header.name,
          targetMs: nextTargetMs,
          expireAt,
        },
      },
    ];

    if (planInputEdited) {
      actions.push({
        kind: 'delete',
        key: { pk, sk: SK.PLAN },
        itemType: 'PLAN',
      });
    }

    const writer = new ItemWriter(ctx.store, routeApiAllowList);
    await writer.transactWrite(device.deviceId, actions);
    return jsonResponse(200, { applied: true, id: ctx.tripId, revision: nextRev });
  } catch (err) {
    if (err instanceof TransactionCancelledError) {
      return errorResponse(new HttpError(409, 'CONFLICT', 'Concurrent trip update conflict'));
    }
    return errorResponse(err);
  }
}

export async function handleReplaceLegs(
  ctx: RouteHandlerCtx & { tripId: string; rawBody: string | undefined },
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

    const body = parseJsonBody(ctx.rawBody, ReplaceLegsRequestSchema, TRIP_MAX_BODY_BYTES);
    assertLegLimits(body.outboundLegs, body.returnLegs);

    const digest = canonicalDigest('PUT', `/v1/trips/${ctx.tripId}/legs`, body, body.baseRev);
    const replay = await checkMutReplay(ctx.store, device.deviceId, body.clientMutationId, digest);
    if (replay) {
      return jsonResponse(200, { replayed: true, id: replay.id, revision: replay.revision });
    }

    const pk = tripPk(device.deviceId, ctx.tripId);
    const header = await ctx.store.get({ pk, sk: SK.HEADER }, { consistentRead: true });
    if (!header) {
      throw new HttpError(410, 'GONE', 'Trip missing or expired');
    }

    const currentRev = Number(header.rev);
    if (body.baseRev !== currentRev) {
      return jsonResponse(200, { applied: false, reason: 'stale', currentRev });
    }

    const existingLegItems = await ctx.store.queryPrefix(pk, 'LEG#', { consistentRead: true });
    const existingLegs: LegDef[] = existingLegItems.map((it) => {
      const { pk: _pk, sk: _sk, expireAt: _exp, ...rest } = it;
      return rest as unknown as LegDef;
    });
    const prevOut = existingLegs.filter((l) => l.direction === 'outbound').sort((a, b) => a.order - b.order);
    const nextOut = [...body.outboundLegs].sort((a, b) => a.order - b.order);
    const outboundStructural = isOutboundStructuralChange(prevOut, nextOut);

    const nextRev = currentRev + 1;
    const nextInputRev = Number(header.inputRevision) + 1;
    const nextStructuralRev = Number(header.structuralRev) + (outboundStructural ? 1 : 0);
    const nextPlanRev = Number(header.planRevision) + 1;
    const expireAt = Number(header.expireAt);

    // Coalesce retained leg ids into one update; NEVER put and delete the same key (spec 6.3).
    const existingById = new Map(existingLegs.map((l) => [l.legId, l]));
    const nextAll = [...body.outboundLegs, ...body.returnLegs];
    const nextIds = new Set(nextAll.map((l) => l.legId));

    const actions: TxAction[] = [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      buildMutAction(device.deviceId, body.clientMutationId, digest, ctx.tripId, nextRev, nowMs),
      {
        kind: 'update',
        key: { pk, sk: SK.HEADER },
        itemType: 'HEADER',
        set: {
          rev: nextRev,
          inputRevision: nextInputRev,
          structuralRev: nextStructuralRev,
          planRevision: nextPlanRev,
          transfers: body.transfers as Transfer[],
        },
        condition: { equals: { rev: currentRev } },
      },
      {
        kind: 'update',
        key: { pk: devicePk(device.deviceId), sk: SK.tripPointer(ctx.tripId) },
        itemType: 'TRIP#',
        set: { expireAt },
      },
      {
        kind: 'delete',
        key: { pk, sk: SK.PLAN },
        itemType: 'PLAN',
      },
    ];

    if (outboundStructural) {
      actions.push({
        kind: 'conditionCheck',
        key: { pk: devicePk(device.deviceId), sk: SK.TRACKSTATE },
        itemType: 'TRACKSTATE',
        condition: { notExists: true },
      });
    }

    for (const oldLeg of existingLegs) {
      if (!nextIds.has(oldLeg.legId)) {
        actions.push({
          kind: 'delete',
          key: { pk, sk: SK.leg(oldLeg.legId) },
          itemType: 'LEG#',
        });
      }
    }

    for (const leg of nextAll) {
      const cleaned = stripLegForStorage(leg);
      if (existingById.has(leg.legId)) {
        actions.push({
          kind: 'update',
          key: { pk, sk: SK.leg(leg.legId) },
          itemType: 'LEG#',
          set: { ...cleaned, expireAt },
        });
      } else {
        actions.push({
          kind: 'put',
          key: { pk, sk: SK.leg(leg.legId) },
          itemType: 'LEG#',
          item: { ...cleaned, expireAt },
          condition: { notExists: true },
        });
      }
    }

    const writer = new ItemWriter(ctx.store, routeApiAllowList);
    await writer.transactWrite(device.deviceId, actions);
    return jsonResponse(200, { applied: true, id: ctx.tripId, revision: nextRev });
  } catch (err) {
    if (err instanceof TransactionCancelledError) {
      const hitTrackState = err.reasons.some((r) => r.itemType === 'TRACKSTATE');
      if (hitTrackState) {
        return errorResponse(new HttpError(422, 'UNPROCESSABLE_ENTITY', 'Stop tracking before making structural edits to outbound legs'));
      }
      return errorResponse(new HttpError(409, 'CONFLICT', 'Concurrent leg replace conflict'));
    }
    return errorResponse(err);
  }
}

export async function handleDuplicateTrip(
  ctx: RouteHandlerCtx & { tripId: string; rawBody: string | undefined },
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

    const body = parseJsonBody(ctx.rawBody, DuplicateTripRequestSchema);
    const source = await assembleTrip(ctx.store, device.deviceId, ctx.tripId);
    if (!source) {
      throw new HttpError(410, 'GONE', 'Source trip missing or expired');
    }
    assertValidTimeZoneForDate(body.newTargetMs, source.timeZone);

    const mutSeed = body.clientMutationId ?? `dup-${ctx.tripId}-${body.newTargetMs}`;
    const newTripId = deriveTripId(ctx.auth.secret, device.deviceId, mutSeed);
    const pk = tripPk(device.deviceId, newTripId);
    const expireAt = tripExpireAtSec(body.newTargetMs);

    const existingDup = await assembleTrip(ctx.store, device.deviceId, newTripId);
    if (existingDup) {
      return jsonResponse(200, { trip: existingDup, replayed: true });
    }

    const actions: TxAction[] = [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      {
        kind: 'put',
        key: { pk: devicePk(device.deviceId), sk: SK.tripPointer(newTripId) },
        itemType: 'TRIP#',
        item: { tripId: newTripId, name: source.name, targetMs: body.newTargetMs, expireAt },
        condition: { notExists: true },
      },
      {
        kind: 'put',
        key: { pk, sk: SK.HEADER },
        itemType: 'HEADER',
        item: {
          owner: device.deviceId,
          tripId: newTripId,
          name: source.name,
          timeZone: source.timeZone,
          targetMs: body.newTargetMs,
          campusBufferMin: source.campusBufferMin,
          marginMin: source.marginMin,
          ...(source.usualCommuteMin !== undefined ? { usualCommuteMin: source.usualCommuteMin } : {}),
          ...(source.terraceId !== undefined ? { terraceId: source.terraceId } : {}),
          transfers: source.transfers,
          rev: 0,
          inputRevision: 0,
          structuralRev: 0,
          planRevision: 0,
          createdAtMs: nowMs,
          expireAt,
        },
        condition: { notExists: true },
      },
      ...[...source.outboundLegs, ...source.returnLegs].map(
        (leg): TxAction => ({
          kind: 'put',
          key: { pk, sk: SK.leg(leg.legId) },
          itemType: 'LEG#',
          item: { ...stripLegForStorage(leg), expireAt },
          condition: { notExists: true },
        }),
      ),
    ];

    const writer = new ItemWriter(ctx.store, routeApiAllowList);
    await writer.transactWrite(device.deviceId, actions);
    const created = await assembleTrip(ctx.store, device.deviceId, newTripId);
    return jsonResponse(201, { trip: created });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleDeleteTrip(
  ctx: RouteHandlerCtx & {
    tripId: string;
    invokeTrackerEraseTrip: (deviceId: string, tripId: string) => Promise<void>;
  },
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

    const pk = tripPk(device.deviceId, ctx.tripId);
    const header = await ctx.store.get({ pk, sk: SK.HEADER }, { consistentRead: true });
    if (!header) {
      return jsonResponse(200, { deleted: true });
    }

    // Spec v3.7 §5.2: invoke tracker-api eraseTrip via internal IAM invoke first,
    // then delete route-owned items and pointer. Never touches PROFILE.
    await ctx.invokeTrackerEraseTrip(device.deviceId, ctx.tripId);

    const legs: StoredItem[] = await ctx.store.queryPrefix(pk, 'LEG#', { consistentRead: true });
    const actions: TxAction[] = [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      { kind: 'delete', key: { pk, sk: SK.HEADER }, itemType: 'HEADER' },
      { kind: 'delete', key: { pk, sk: SK.PLAN }, itemType: 'PLAN' },
      { kind: 'delete', key: { pk: devicePk(device.deviceId), sk: SK.tripPointer(ctx.tripId) }, itemType: 'TRIP#' },
      ...legs.map((l): TxAction => ({ kind: 'delete', key: { pk, sk: l.sk }, itemType: 'LEG#' })),
    ];

    const writer = new ItemWriter(ctx.store, routeApiAllowList);
    await writer.transactWrite(device.deviceId, actions);
    return jsonResponse(200, { deleted: true });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Internal IAM operation (spec v3.7 §5.2 & §11.4): erases all route-owned items for a device.
 * Never uses device tokens (works after PROFILE is marked deleting / tokenVersion incremented).
 * Never touches PROFILE.
 */
export async function eraseDeviceTrips(store: DocumentStore, deviceId: string): Promise<{ deletedTrips: number }> {
  const devPk = devicePk(deviceId);
  const pointers = await store.queryPrefix(devPk, 'TRIP#', { consistentRead: true });
  let deletedTrips = 0;

  for (const ptr of pointers) {
    const tripId = String(ptr.tripId);
    const pk = tripPk(deviceId, tripId);
    const legs = await store.queryPrefix(pk, 'LEG#', { consistentRead: true });
    const actions: TxAction[] = [
      { kind: 'delete', key: { pk, sk: SK.HEADER }, itemType: 'HEADER' },
      { kind: 'delete', key: { pk, sk: SK.PLAN }, itemType: 'PLAN' },
      { kind: 'delete', key: { pk: devPk, sk: SK.tripPointer(tripId) }, itemType: 'TRIP#' },
      ...legs.map((l): TxAction => ({ kind: 'delete', key: { pk, sk: l.sk }, itemType: 'LEG#' })),
    ];
    // Batch under DynamoDB 100-item tx limit (max 27 items per trip).
    const writer = new ItemWriter(store, routeApiAllowList);
    await writer.transactWrite(deviceId, actions, { allowWithoutProfileCheck: true });
    deletedTrips++;
  }

  return { deletedTrips };
}

