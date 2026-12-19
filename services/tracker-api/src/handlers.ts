import {
  FogModeStatusResponseSchema,
  MODEL_VERSION,
  ReportLegDelayRequestSchema,
  StartFogModeRequestSchema,
  StartFogModeResponseSchema,
  StopFogModeResponseSchema,
  SubscribePushRequestSchema,
  SubscribePushResponseSchema,
  SwitchPlanRequestSchema,
  SwitchPlanResponseSchema,
  UndoSwitchResponseSchema,
  UpdateProgressRequestSchema,
  type LegDef,
  type LiveTrackMap,
  type ManualTrackMap,
  type RunState,
  type TrackItem,
} from '@winterwise/contracts';
import {
  classifyBandLabel,
  formatJourneyDisplay,
  selectEffectiveObservation,
} from '@winterwise/core';
import {
  DAY_MS,
  HttpError,
  ItemWriter,
  SK,
  TransactionCancelledError,
  authenticateRequest,
  devicePk,
  errorResponse,
  formatScheduleName,
  jsonResponse,
  parseJsonBody,
  profileActiveCheck,
  sha256Hex,
  shortOwnerHash,
  slotPk,
  tripPk,
  workPk,
  type ApiResponse,
  type StoredItem,
  type TxAction,
} from '@winterwise/shared';
import { trackerApiAllowList } from './allowlist';
import type { InternalTrackerEvent, ScheduleRecord, TrackerApiDeps } from './ports';

const MAX_RUN_BYTES = 300 * 1024;
const HORIZON_AFTER_TARGET_MS = 30 * 60_000;
const SLOT_IDS = [1, 2, 3, 4, 5] as const;
const MUT_TTL_MS = 7 * DAY_MS;
const DEVICE_ITEM_TTL_MS = 90 * DAY_MS;
const TRIP_EXPIRE_AFTER_TARGET_MS = 7 * DAY_MS;

const FORBIDDEN_FIELDS = new Set([
  'ephemeralM',
  'ephemeralMaxM',
  'polyline',
  'polylines',
  'encodedPolyline',
  'routeGeometry',
  'rawDurationMs',
  'rawDurationMin',
  'lowMin',
  'modeMin',
  'highMin',
]);

function stripForbiddenFields<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stripForbiddenFields) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_FIELDS.has(k)) continue;
    out[k] = stripForbiddenFields(v);
  }
  return out as T;
}

function nowOf(deps: TrackerApiDeps): number {
  return deps.nowMs ? deps.nowMs() : Date.now();
}

function mutationDigest(method: string, path: string, body: unknown, baseRev: number): string {
  return sha256Hex(JSON.stringify({ method, path, body, baseRev }));
}

function scheduleMatches(a: ScheduleRecord, b: ScheduleRecord): boolean {
  return (
    a.groupName === b.groupName &&
    a.name === b.name &&
    a.targetArn === b.targetArn &&
    a.input.deviceId === b.input.deviceId &&
    a.input.tripId === b.input.tripId &&
    a.input.generation === b.input.generation
  );
}

async function assertTripOwned(deps: TrackerApiDeps, deviceId: string, tripId: string): Promise<void> {
  const ptr = await deps.store.get(
    { pk: devicePk(deviceId), sk: SK.tripPointer(tripId) },
    { consistentRead: true },
  );
  if (!ptr) {
    throw new HttpError(410, 'GONE', 'Trip missing or expired');
  }
}

async function deleteTrackerItemsForEpoch(
  deps: TrackerApiDeps,
  writer: ItemWriter,
  deviceId: string,
  tripId: string,
  generation: number,
  epoch: number,
  opts?: { allowWithoutProfileCheck?: boolean; expectedTokenVersion?: number },
): Promise<void> {
  const pk = tripPk(deviceId, tripId);
  const trackPrefix = `TRACK#${String(generation).padStart(4, '0')}#${String(epoch).padStart(4, '0')}#`;
  const tracks = await deps.store.queryPrefix(pk, trackPrefix, { consistentRead: true });
  const actions: TxAction[] = [];
  if (!opts?.allowWithoutProfileCheck) {
    actions.push(profileActiveCheck(deviceId, opts?.expectedTokenVersion));
  }
  for (const t of tracks) {
    actions.push({ kind: 'delete', key: { pk: t.pk, sk: t.sk }, itemType: 'TRACK#' });
  }
  const progress = await deps.store.get({ pk, sk: SK.PROGRESS }, { consistentRead: true });
  if (progress) {
    actions.push({ kind: 'delete', key: { pk, sk: SK.PROGRESS }, itemType: 'PROGRESS' });
  }
  if (actions.some((a) => a.kind === 'delete')) {
    await writer.transactWrite(deviceId, actions, {
      allowWithoutProfileCheck: opts?.allowWithoutProfileCheck,
    });
  }
}

/**
 * POST /v1/fogmode/{id}/start (spec 9.3, no MUT marker; idempotent)
 * 7-item txn: PROFILE check, HEADER check, PLAN check, TRACKSTATE put, SLOT claim, RUN STARTING put, WORK#RUN put.
 */
export async function handleStartFogMode(
  deps: TrackerApiDeps,
  args: { authorization?: string; tripId: string; rawBody?: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    const body = parseJsonBody(args.rawBody, StartFogModeRequestSchema);
    await assertTripOwned(deps, auth.deviceId, args.tripId);

    const pk = tripPk(auth.deviceId, args.tripId);
    const header = await deps.store.get({ pk, sk: SK.HEADER }, { consistentRead: true });
    if (!header) {
      throw new HttpError(410, 'GONE', 'Trip missing or expired');
    }
    const plan = await deps.store.get({ pk, sk: SK.PLAN }, { consistentRead: true });
    if (!plan) {
      throw new HttpError(422, 'UNPROCESSABLE_ENTITY', 'Plan required before starting Fog Mode');
    }

    const existingRun = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
      | (StoredItem & Partial<RunState>)
      | null;
    if (existingRun && (existingRun.state === 'ACTIVE' || existingRun.state === 'STARTING')) {
      return jsonResponse(
        200,
        StartFogModeResponseSchema.parse({
          tripId: args.tripId,
          generation: existingRun.generation ?? 1,
          epoch: existingRun.epoch ?? 0,
          state: existingRun.state,
          slotId: existingRun.slotId,
        }),
      );
    }

    const legItems = await deps.store.queryPrefix(pk, 'LEG#', { consistentRead: true });
    const headerOutbound = Array.isArray(header.outboundLegs) ? (header.outboundLegs as LegDef[]) : [];
    const outboundLegsRaw =
      headerOutbound.length > 0
        ? headerOutbound
        : (legItems.filter((l) => l.direction === 'outbound') as unknown as LegDef[]);
    const outboundLegs = stripForbiddenFields(outboundLegsRaw);

    const generation = (existingRun?.generation ?? 0) + 1;
    const ownerHash10 = shortOwnerHash(deps.serverKey, auth.deviceId);
    const scheduleName = formatScheduleName(ownerHash10, args.tripId, generation);
    const targetMs = Number(header.targetMs);
    const horizonMs = targetMs + HORIZON_AFTER_TARGET_MS;
    const expireAt = targetMs + TRIP_EXPIRE_AFTER_TARGET_MS;

    const runPayload: Record<string, unknown> = {
      owner: auth.deviceId,
      tripId: args.tripId,
      state: 'STARTING',
      generation,
      epoch: 0,
      manualRev: 0,
      structuralRev: Number(header.structuralRev ?? 0),
      seed: String(plan.seed ?? `${args.tripId}-${generation}`),
      w: Number(plan.w ?? 0),
      chosenDepartureMs: Number(plan.chosenDepartureMs ?? now),
      targetMs,
      horizonMs,
      campusBufferMin: Number(header.campusBufferMin ?? 0),
      marginMin: Number(header.marginMin ?? 0),
      label: String(plan.qualityLabel ?? 'schedule_only'),
      modelVersion: String(plan.modelVersion ?? MODEL_VERSION),
      outboundLegs,
      transfers: stripForbiddenFields(Array.isArray(header.transfers) ? header.transfers : []),
      timetables: stripForbiddenFields(Array.isArray(plan.timetables) ? plan.timetables : []),
      scheduleName,
      createdAtMs: now,
      updatedAtMs: now,
      expireAt,
    };

    const runBytes = Buffer.byteLength(JSON.stringify(runPayload), 'utf8');
    if (runBytes > MAX_RUN_BYTES) {
      throw new HttpError(422, 'UNPROCESSABLE_ENTITY', 'trip too large to track');
    }

    const writer = new ItemWriter(deps.store, trackerApiAllowList);
    let claimedSlot: number | null = null;
    const workSk = SK.work(auth.deviceId, args.tripId, generation, `start-${generation}`);

    for (const slotId of SLOT_IDS) {
      const slotKey = { pk: slotPk(slotId), sk: 'STATE' };
      const slotRow = await deps.store.get(slotKey, { consistentRead: true });
      if (slotRow && slotRow.state !== 'free') continue;

      const actions: TxAction[] = [
        // 1. PROFILE active + tokenVersion
        profileActiveCheck(auth.deviceId, auth.tokenVersion),
        // 2. HEADER structuralRev and inputRevision as read
        {
          kind: 'conditionCheck',
          key: { pk, sk: SK.HEADER },
          itemType: 'HEADER',
          condition: {
            exists: true,
            equals: {
              structuralRev: Number(header.structuralRev ?? 0),
              inputRevision: Number(header.inputRevision ?? 0),
            },
          },
        },
        // 3. PLAN planRevision equals requested value
        {
          kind: 'conditionCheck',
          key: { pk, sk: SK.PLAN },
          itemType: 'PLAN',
          condition: {
            exists: true,
            equals: {
              planRevision: body.expectedPlanRevision,
              inputRevision: body.expectedInputRevision,
            },
          },
        },
        // 4. Put TRACKSTATE under DEVICE#deviceId (spec 6.2: not exists; one active tracked trip per device)
        {
          kind: 'put',
          key: { pk: devicePk(auth.deviceId), sk: SK.TRACKSTATE },
          itemType: 'TRACKSTATE',
          item: { tripId: args.tripId, generation, owner: auth.deviceId, startedAtMs: now, expireAt },
          condition: { notExists: true },
        },
        // 5. Claim one free SLOT (condition: free or not exists)
        {
          kind: 'update',
          key: slotKey,
          itemType: 'SLOT',
          set: {
            state: 'claimed',
            owner: auth.deviceId,
            tripId: args.tripId,
            generation,
            updatedAtMs: now,
          },
          condition: slotRow ? { equals: { state: 'free' } } : { notExists: true },
        },
        // 6. Put RUN in STARTING with slotId
        {
          kind: 'put',
          key: { pk, sk: SK.RUN },
          itemType: 'RUN',
          item: { ...runPayload, slotId },
        },
        // 7. Put WORK#RUN
        {
          kind: 'put',
          key: { pk: workPk('RUN'), sk: workSk },
          itemType: 'WORK#RUN',
          item: {
            kind: 'start',
            owner: auth.deviceId,
            tripId: args.tripId,
            generation,
            scheduleName,
            slotId,
            createdAtMs: now,
            expireAt,
          },
        },
      ];

      try {
        await writer.transactWrite(auth.deviceId, actions);
        claimedSlot = slotId;
        break;
      } catch (err) {
        if (err instanceof TransactionCancelledError) {
          const slotOnly = err.reasons.every((r) => r.itemType === 'SLOT');
          if (slotOnly) continue;
          const headerOrPlan = err.reasons.some((r) => r.itemType === 'HEADER' || r.itemType === 'PLAN');
          if (headerOrPlan) {
            throw new HttpError(409, 'CONFLICT', 'Trip or plan changed while starting tracking');
          }
          const trackExists = err.reasons.some((r) => r.itemType === 'TRACKSTATE');
          if (trackExists) {
            throw new HttpError(409, 'CONFLICT', 'Tracking already active for this trip');
          }
          throw new HttpError(401, 'UNAUTHORIZED', 'Profile no longer active');
        }
        throw err;
      }
    }

    if (claimedSlot === null) {
      throw new HttpError(429, 'RATE_LIMITED', 'All demo tracking slots are currently in use');
    }

    // Create 1-minute schedule in winterwise-trips (full opaque deviceId in target input)
    const scheduleRecord: ScheduleRecord = {
      name: scheduleName,
      groupName: deps.tripScheduleGroup,
      targetArn: deps.tickTargetArn,
      input: { deviceId: auth.deviceId, tripId: args.tripId, generation },
      endDateMs: horizonMs,
      maximumRetryAttempts: 0,
      flexibleTimeWindowMode: 'OFF',
    };

    const schedRes = await deps.scheduler.create(scheduleRecord);
    if (!schedRes.created) {
      const existing = await deps.scheduler.get(deps.tripScheduleGroup, scheduleName);
      if (!existing || !scheduleMatches(existing, scheduleRecord)) {
        throw new HttpError(500, 'INTERNAL_ERROR', 'Existing schedule ownership mismatch');
      }
    }

    // Promote STARTING -> ACTIVE conditionally; if stop/erase won the race, delete the schedule.
    try {
      await writer.transactWrite(auth.deviceId, [
        profileActiveCheck(auth.deviceId, auth.tokenVersion),
        {
          kind: 'update',
          key: { pk, sk: SK.RUN },
          itemType: 'RUN',
          set: { state: 'ACTIVE', updatedAtMs: nowOf(deps) },
          condition: { equals: { state: 'STARTING', generation } },
        },
        {
          kind: 'delete',
          key: { pk: workPk('RUN'), sk: workSk },
          itemType: 'WORK#RUN',
        },
      ]);
    } catch (err) {
      if (err instanceof TransactionCancelledError) {
        await deps.scheduler.delete(deps.tripScheduleGroup, scheduleName);
        return jsonResponse(
          200,
          StartFogModeResponseSchema.parse({
            tripId: args.tripId,
            generation,
            epoch: 0,
            state: 'STOPPED',
            slotId: claimedSlot,
          }),
        );
      }
      throw err;
    }

    return jsonResponse(
      200,
      StartFogModeResponseSchema.parse({
        tripId: args.tripId,
        generation,
        epoch: 0,
        state: 'ACTIVE',
        slotId: claimedSlot,
      }),
    );
  } catch (err) {
    return errorResponse(err);
  }
}

async function stopRunCore(
  deps: TrackerApiDeps,
  args: {
    deviceId: string;
    tripId: string;
    generation?: number;
    reason?: string;
    allowWithoutProfileCheck?: boolean;
    expectedTokenVersion?: number;
  },
): Promise<{ stopped: boolean; reason?: string }> {
  const now = nowOf(deps);
  const pk = tripPk(args.deviceId, args.tripId);
  const run = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
    | (StoredItem & Partial<RunState>)
    | null;
  if (!run) return { stopped: false, reason: 'no_run' };
  if (args.generation !== undefined && run.generation !== args.generation) {
    return { stopped: false, reason: 'generation_mismatch' };
  }

  const writer = new ItemWriter(deps.store, trackerApiAllowList);
  const gen = run.generation ?? 0;
  const scheduleName = run.scheduleName;
  const slotId = run.slotId;

  // Step 1: Mark STOPPING and invalidate generation first (spec 9.3)
  if (run.state !== 'STOPPED') {
    const step1: TxAction[] = [];
    if (!args.allowWithoutProfileCheck) {
      step1.push(profileActiveCheck(args.deviceId, args.expectedTokenVersion));
    }
    step1.push({
      kind: 'update',
      key: { pk, sk: SK.RUN },
      itemType: 'RUN',
      set: {
        state: 'STOPPING',
        ...(args.reason ? { stopReason: args.reason } : {}),
        updatedAtMs: now,
      },
      condition: { equals: { generation: gen } },
    });
    try {
      await writer.transactWrite(args.deviceId, step1, {
        allowWithoutProfileCheck: args.allowWithoutProfileCheck,
      });
    } catch (err) {
      if (!(err instanceof TransactionCancelledError)) throw err;
    }
  }

  // Step 2: Delete schedule (missing schedule counts as deleted)
  if (scheduleName) {
    await deps.scheduler.delete(deps.tripScheduleGroup, scheduleName);
  }

  // Step 3: Release ONLY the slot owned by this generation, delete TRACKSTATE & WORK#SEND, mark STOPPED
  const sendPrefix = `${args.deviceId}#${args.tripId}#${String(gen).padStart(4, '0')}#`;
  const sendRows = await deps.store.queryPrefix(workPk('SEND'), sendPrefix, { consistentRead: true });
  const runRows = await deps.store.queryPrefix(workPk('RUN'), sendPrefix, { consistentRead: true });
  const trackState = await deps.store.get(
    { pk: devicePk(args.deviceId), sk: SK.TRACKSTATE },
    { consistentRead: true },
  );

  const step3: TxAction[] = [];
  if (!args.allowWithoutProfileCheck) {
    step3.push(profileActiveCheck(args.deviceId, args.expectedTokenVersion));
  }
  step3.push({
    kind: 'update',
    key: { pk, sk: SK.RUN },
    itemType: 'RUN',
    set: {
      state: 'STOPPED',
      ...(args.reason ? { stopReason: args.reason } : {}),
      updatedAtMs: nowOf(deps),
    },
    condition: { equals: { generation: gen } },
  });
  if (trackState && trackState.tripId === args.tripId && trackState.generation === gen) {
    step3.push({
      kind: 'delete',
      key: { pk: devicePk(args.deviceId), sk: SK.TRACKSTATE },
      itemType: 'TRACKSTATE',
      condition: { equals: { tripId: args.tripId, generation: gen } },
    });
  }
  for (const row of sendRows) {
    step3.push({ kind: 'delete', key: { pk: row.pk, sk: row.sk }, itemType: 'WORK#SEND' });
  }
  for (const row of runRows) {
    step3.push({ kind: 'delete', key: { pk: row.pk, sk: row.sk }, itemType: 'WORK#RUN' });
  }
  if (slotId !== undefined) {
    const slotKey = { pk: slotPk(slotId), sk: 'STATE' };
    const slotRow = await deps.store.get(slotKey, { consistentRead: true });
    if (
      slotRow &&
      slotRow.owner === args.deviceId &&
      slotRow.tripId === args.tripId &&
      slotRow.generation === gen
    ) {
      step3.push({
        kind: 'update',
        key: slotKey,
        itemType: 'SLOT',
        set: { state: 'free', owner: null, tripId: null, generation: null, updatedAtMs: nowOf(deps) },
        condition: { equals: { owner: args.deviceId, tripId: args.tripId, generation: gen } },
      });
    }
  }

  try {
    await writer.transactWrite(args.deviceId, step3, {
      allowWithoutProfileCheck: args.allowWithoutProfileCheck,
    });
  } catch (err) {
    if (!(err instanceof TransactionCancelledError)) throw err;
  }

  return { stopped: true, reason: args.reason };
}

export async function handleStopFogMode(
  deps: TrackerApiDeps,
  args: { authorization?: string; tripId: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    await assertTripOwned(deps, auth.deviceId, args.tripId);
    const res = await stopRunCore(deps, {
      deviceId: auth.deviceId,
      tripId: args.tripId,
      reason: 'user_stopped',
      expectedTokenVersion: auth.tokenVersion,
    });
    return jsonResponse(
      200,
      StopFogModeResponseSchema.parse({
        tripId: args.tripId,
        stopped: res.stopped,
        reason: res.reason,
      }),
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleSwitchFogMode(
  deps: TrackerApiDeps,
  args: { authorization?: string; tripId: string; rawBody?: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    const body = parseJsonBody(args.rawBody, SwitchPlanRequestSchema);
    await assertTripOwned(deps, auth.deviceId, args.tripId);

    const pk = tripPk(auth.deviceId, args.tripId);
    const run = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
      | (StoredItem & Partial<RunState>)
      | null;
    if (!run || run.state !== 'ACTIVE') {
      throw new HttpError(409, 'CONFLICT', 'No active tracking run to switch');
    }

    const gen = run.generation ?? 0;
    const prevEpoch = run.epoch ?? 0;
    const nextEpoch = prevEpoch + 1;
    const writer = new ItemWriter(deps.store, trackerApiAllowList);

    const planSwitch = {
      tripId: args.tripId,
      generation: gen,
      epoch: nextEpoch,
      previousEpoch: prevEpoch,
      stopIds: body.stopIds,
      ...(body.timetableRef ? { timetableRef: body.timetableRef } : {}),
      ...(body.fallbackId ? { fallbackId: body.fallbackId } : {}),
      createdAtMs: now,
    };

    await writer.transactWrite(auth.deviceId, [
      profileActiveCheck(auth.deviceId, auth.tokenVersion),
      {
        kind: 'put',
        key: { pk, sk: SK.PLANSWITCH },
        itemType: 'PLANSWITCH',
        item: planSwitch,
      },
      {
        kind: 'update',
        key: { pk, sk: SK.RUN },
        itemType: 'RUN',
        set: { epoch: nextEpoch, updatedAtMs: now },
        condition: { equals: { state: 'ACTIVE', generation: gen, epoch: prevEpoch } },
      },
    ]);

    await deleteTrackerItemsForEpoch(deps, writer, auth.deviceId, args.tripId, gen, prevEpoch, {
      expectedTokenVersion: auth.tokenVersion,
    });

    return jsonResponse(
      200,
      SwitchPlanResponseSchema.parse({
        planSwitch,
        epoch: nextEpoch,
      }),
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleUndoFogMode(
  deps: TrackerApiDeps,
  args: { authorization?: string; tripId: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    await assertTripOwned(deps, auth.deviceId, args.tripId);

    const pk = tripPk(auth.deviceId, args.tripId);
    const run = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
      | (StoredItem & Partial<RunState>)
      | null;
    if (!run || run.state !== 'ACTIVE') {
      throw new HttpError(409, 'CONFLICT', 'No active tracking run to undo');
    }

    const gen = run.generation ?? 0;
    const prevEpoch = run.epoch ?? 0;
    const nextEpoch = prevEpoch + 1;
    const writer = new ItemWriter(deps.store, trackerApiAllowList);

    await writer.transactWrite(auth.deviceId, [
      profileActiveCheck(auth.deviceId, auth.tokenVersion),
      {
        kind: 'delete',
        key: { pk, sk: SK.PLANSWITCH },
        itemType: 'PLANSWITCH',
      },
      {
        kind: 'update',
        key: { pk, sk: SK.RUN },
        itemType: 'RUN',
        set: { epoch: nextEpoch, updatedAtMs: now },
        condition: { equals: { state: 'ACTIVE', generation: gen, epoch: prevEpoch } },
      },
    ]);

    await deleteTrackerItemsForEpoch(deps, writer, auth.deviceId, args.tripId, gen, prevEpoch, {
      expectedTokenVersion: auth.tokenVersion,
    });

    return jsonResponse(
      200,
      UndoSwitchResponseSchema.parse({
        tripId: args.tripId,
        epoch: nextEpoch,
      }),
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleGetFogModeStatus(
  deps: TrackerApiDeps,
  args: { authorization?: string; tripId: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    await assertTripOwned(deps, auth.deviceId, args.tripId);

    const pk = tripPk(auth.deviceId, args.tripId);
    const run = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
      | (StoredItem & Partial<RunState>)
      | null;

    if (!run) {
      return jsonResponse(
        200,
        FogModeStatusResponseSchema.parse({
          tripId: args.tripId,
          active: false,
          state: null,
          generation: null,
          epoch: null,
          band: null,
          pRounded5: null,
          bandOnly: true,
          sourceLabel: 'Not tracking',
          dataAgeMin: null,
          heartbeatAtMs: null,
          stopReason: null,
          progress: null,
          tracks: [],
          alternatives: [],
          alternativesStatus: 'no_matches',
        }),
      );
    }

    const gen = run.generation ?? 0;
    const epoch = run.epoch ?? 0;
    const progressItem = await deps.store.get({ pk, sk: SK.PROGRESS }, { consistentRead: true });
    const trackPrefix = `TRACK#${String(gen).padStart(4, '0')}#${String(epoch).padStart(4, '0')}#`;
    const trackRows = await deps.store.queryPrefix(pk, trackPrefix, { consistentRead: true });

    const tracks: TrackItem[] = trackRows.map((row) => ({
      tripId: args.tripId,
      generation: gen,
      epoch,
      legId: String(row.legId ?? row.sk.slice(trackPrefix.length)),
      ...(row.live ? { live: row.live as LiveTrackMap } : {}),
      ...(row.manual ? { manual: row.manual as ManualTrackMap } : {}),
    }));

    let dominantSource: 'official_live' | 'app_live' | 'manual' | 'cached' | 'scheduled' | 'schedule_only' =
      'schedule_only';
    let latestTs: number | null = null;
    let staleOrLost = false;
    for (const t of tracks) {
      const eff = selectEffectiveObservation(t.live, t.manual);
      if (eff.kind === 'live') {
        dominantSource = eff.live.source;
        if (latestTs === null || eff.live.observedAtMs > latestTs) latestTs = eff.live.observedAtMs;
        if (eff.live.freshness === 'stale' || eff.live.freshness === 'lost') staleOrLost = true;
      } else if (eff.kind === 'manual') {
        if (dominantSource === 'schedule_only') dominantSource = 'manual';
        if (latestTs === null || eff.manual.eventTimeMs > latestTs) latestTs = eff.manual.eventTimeMs;
      }
    }

    const assumedProgress = !progressItem?.live && !progressItem?.manual;
    const lastP = typeof run.lastAlertP === 'number' ? run.lastAlertP : null;
    const display =
      lastP !== null
        ? formatJourneyDisplay(lastP, dominantSource, assumedProgress, staleOrLost)
        : { band: null, bandOnly: true, pRounded5: null };

    return jsonResponse(
      200,
      FogModeStatusResponseSchema.parse({
        tripId: args.tripId,
        active: run.state === 'ACTIVE' || run.state === 'STARTING',
        state: run.state ?? null,
        generation: gen,
        epoch,
        band: lastP !== null ? classifyBandLabel(lastP) : null,
        pRounded5: display.pRounded5,
        bandOnly: display.bandOnly,
        sourceLabel: dominantSource,
        dataAgeMin: latestTs !== null ? Math.max(0, (now - latestTs) / 60_000) : null,
        heartbeatAtMs: typeof run.heartbeatAtMs === 'number' ? run.heartbeatAtMs : null,
        stopReason: typeof run.stopReason === 'string' ? run.stopReason : null,
        progress: progressItem
          ? {
              tripId: args.tripId,
              generation: gen,
              epoch,
              ...(progressItem.live ? { live: progressItem.live as never } : {}),
              ...(progressItem.manual ? { manual: progressItem.manual as never } : {}),
            }
          : null,
        tracks,
        alternatives: [],
        alternativesStatus: 'no_matches',
      }),
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleUpdateProgress(
  deps: TrackerApiDeps,
  args: { authorization?: string; tripId: string; rawBody?: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    const body = parseJsonBody(args.rawBody, UpdateProgressRequestSchema);
    await assertTripOwned(deps, auth.deviceId, args.tripId);

    const path = `/v1/trips/${args.tripId}/progress`;
    const digest = mutationDigest('PUT', path, body, body.baseRev);
    const mutKey = { pk: devicePk(auth.deviceId), sk: SK.mut(body.clientMutationId) };
    const existingMut = await deps.store.get(mutKey, { consistentRead: true });
    if (existingMut) {
      if (existingMut.digest !== digest) {
        throw new HttpError(409, 'CONFLICT', 'clientMutationId reused with different request content');
      }
      return jsonResponse(200, { replayed: true, id: args.tripId, revision: Number(existingMut.revision) });
    }

    const pk = tripPk(auth.deviceId, args.tripId);
    const run = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
      | (StoredItem & Partial<RunState>)
      | null;
    if (!run || (run.state !== 'ACTIVE' && run.state !== 'STARTING')) {
      throw new HttpError(409, 'CONFLICT', 'No active tracking run for progress update');
    }

    const currentRev = Number(run.manualRev ?? 0);
    if (body.baseRev !== currentRev) {
      return jsonResponse(200, { applied: false, reason: 'stale', currentRev });
    }
    const nextRev = currentRev + 1;
    const writer = new ItemWriter(deps.store, trackerApiAllowList);

    try {
      await writer.transactWrite(auth.deviceId, [
        profileActiveCheck(auth.deviceId, auth.tokenVersion),
        {
          kind: 'put',
          key: mutKey,
          itemType: 'MUT#',
          item: { digest, revision: nextRev, method: 'PUT', path, baseRev: body.baseRev, expireAt: now + MUT_TTL_MS },
          condition: { notExists: true },
        },
        {
          kind: 'update',
          key: { pk, sk: SK.PROGRESS },
          itemType: 'PROGRESS',
          set: {},
          setNested: {
            manual: {
              legId: body.legId,
              eventTimeMs: body.eventTimeMs,
              ...(body.elapsedMin !== undefined ? { elapsedMin: body.elapsedMin } : {}),
              source: body.source,
            },
          },
        },
        {
          kind: 'update',
          key: { pk, sk: SK.RUN },
          itemType: 'RUN',
          set: { manualRev: nextRev, updatedAtMs: now },
          condition: { equals: { manualRev: currentRev } },
        },
      ]);
    } catch (err) {
      if (err instanceof TransactionCancelledError) {
        const latest = await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true });
        return jsonResponse(200, {
          applied: false,
          reason: 'stale',
          currentRev: Number(latest?.manualRev ?? currentRev),
        });
      }
      throw err;
    }

    return jsonResponse(200, { applied: true, id: args.tripId, revision: nextRev });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleReportLegDelay(
  deps: TrackerApiDeps,
  args: { authorization?: string; tripId: string; legId: string; rawBody?: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    const body = parseJsonBody(args.rawBody, ReportLegDelayRequestSchema);
    await assertTripOwned(deps, auth.deviceId, args.tripId);

    const path = `/v1/trips/${args.tripId}/legs/${args.legId}/report`;
    const digest = mutationDigest('POST', path, body, body.baseRev);
    const mutKey = { pk: devicePk(auth.deviceId), sk: SK.mut(body.clientMutationId) };
    const existingMut = await deps.store.get(mutKey, { consistentRead: true });
    if (existingMut) {
      if (existingMut.digest !== digest) {
        throw new HttpError(409, 'CONFLICT', 'clientMutationId reused with different request content');
      }
      return jsonResponse(200, { replayed: true, id: args.legId, revision: Number(existingMut.revision) });
    }

    const pk = tripPk(auth.deviceId, args.tripId);
    const run = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
      | (StoredItem & Partial<RunState>)
      | null;
    if (!run || (run.state !== 'ACTIVE' && run.state !== 'STARTING')) {
      throw new HttpError(409, 'CONFLICT', 'No active tracking run for delay report');
    }

    const currentRev = Number(run.manualRev ?? 0);
    if (body.baseRev !== currentRev) {
      return jsonResponse(200, { applied: false, reason: 'stale', currentRev });
    }
    const nextRev = currentRev + 1;
    const gen = Number(run.generation ?? 0);
    const epoch = Number(run.epoch ?? 0);
    const writer = new ItemWriter(deps.store, trackerApiAllowList);

    try {
      await writer.transactWrite(auth.deviceId, [
        profileActiveCheck(auth.deviceId, auth.tokenVersion),
        {
          kind: 'put',
          key: mutKey,
          itemType: 'MUT#',
          item: { digest, revision: nextRev, method: 'POST', path, baseRev: body.baseRev, expireAt: now + MUT_TTL_MS },
          condition: { notExists: true },
        },
        {
          kind: 'update',
          key: { pk, sk: SK.track(gen, epoch, args.legId) },
          itemType: 'TRACK#',
          set: {},
          setNested: {
            manual: {
              eventTimeMs: body.eventTimeMs,
              ...(body.reportedLateMin !== undefined ? { reportedLateMin: body.reportedLateMin } : {}),
              ...(body.stationaryMin !== undefined ? { stationaryMin: body.stationaryMin } : {}),
              ...(body.note !== undefined ? { note: body.note } : {}),
              source: 'manual',
            },
          },
        },
        {
          kind: 'update',
          key: { pk, sk: SK.RUN },
          itemType: 'RUN',
          set: { manualRev: nextRev, updatedAtMs: now },
          condition: { equals: { manualRev: currentRev } },
        },
      ]);
    } catch (err) {
      if (err instanceof TransactionCancelledError) {
        const latest = await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true });
        return jsonResponse(200, {
          applied: false,
          reason: 'stale',
          currentRev: Number(latest?.manualRev ?? currentRev),
        });
      }
      throw err;
    }

    return jsonResponse(200, { applied: true, id: args.legId, revision: nextRev });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleSubscribePush(
  deps: TrackerApiDeps,
  args: { authorization?: string; rawBody?: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    const body = parseJsonBody(args.rawBody, SubscribePushRequestSchema);
    const id = sha256Hex(body.endpoint).slice(0, 32);
    const writer = new ItemWriter(deps.store, trackerApiAllowList);

    await writer.transactWrite(auth.deviceId, [
      profileActiveCheck(auth.deviceId, auth.tokenVersion),
      {
        kind: 'put',
        key: { pk: devicePk(auth.deviceId), sk: SK.push(id) },
        itemType: 'PUSH#',
        item: {
          id,
          endpoint: body.endpoint,
          keys: body.keys,
          updatedAtMs: now,
          expireAt: now + DEVICE_ITEM_TTL_MS,
        },
      },
    ]);

    return jsonResponse(200, SubscribePushResponseSchema.parse({ id, subscribed: true }));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleDeletePushSubscription(
  deps: TrackerApiDeps,
  args: { authorization?: string; id: string },
): Promise<ApiResponse> {
  try {
    const now = nowOf(deps);
    const auth = await authenticateRequest(deps.store, deps.auth, args.authorization, now);
    const writer = new ItemWriter(deps.store, trackerApiAllowList);

    await writer.transactWrite(auth.deviceId, [
      profileActiveCheck(auth.deviceId, auth.tokenVersion),
      {
        kind: 'delete',
        key: { pk: devicePk(auth.deviceId), sk: SK.push(args.id) },
        itemType: 'PUSH#',
      },
    ]);

    return jsonResponse(200, { deleted: true });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Spec 5.2 internal IAM invoke operations (NEVER HTTP fields, NEVER device token).
 */
export async function handleInternalOp(
  deps: TrackerApiDeps,
  event: InternalTrackerEvent,
): Promise<{ ok: boolean; action?: string; detail?: string }> {
  if (!event || event.internal !== true) {
    throw new Error('FORBIDDEN: internal invoke event required');
  }

  switch (event.op) {
    case 'stop':
    case 'endTrip': {
      const res = await stopRunCore(deps, {
        deviceId: event.deviceId,
        tripId: event.tripId,
        generation: event.generation,
        reason: event.reason,
        allowWithoutProfileCheck: true,
      });
      return { ok: true, action: event.op, detail: res.reason };
    }

    case 'recreate': {
      const pk = tripPk(event.deviceId, event.tripId);
      const run = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
        | (StoredItem & Partial<RunState>)
        | null;
      if (!run || run.owner !== event.deviceId || run.state !== 'ACTIVE' || run.generation !== event.generation) {
        return { ok: true, action: 'recreate_skipped', detail: 'run_not_active' };
      }
      const scheduleName = run.scheduleName ?? formatScheduleName(shortOwnerHash(deps.serverKey, event.deviceId), event.tripId, event.generation);
      const targetMs = Number(run.targetMs);
      const record: ScheduleRecord = {
        name: scheduleName,
        groupName: deps.tripScheduleGroup,
        targetArn: deps.tickTargetArn,
        input: { deviceId: event.deviceId, tripId: event.tripId, generation: event.generation },
        endDateMs: targetMs + HORIZON_AFTER_TARGET_MS,
        maximumRetryAttempts: 0,
        flexibleTimeWindowMode: 'OFF',
      };
      const existing = await deps.scheduler.get(deps.tripScheduleGroup, scheduleName);
      if (existing && scheduleMatches(existing, record)) {
        return { ok: true, action: 'recreate_noop', detail: 'already_exists' };
      }
      if (existing) {
        await deps.scheduler.delete(deps.tripScheduleGroup, scheduleName);
      }
      await deps.scheduler.create(record);
      return { ok: true, action: 'recreate_created', detail: scheduleName };
    }

    case 'reconcile': {
      // Spec 5.2 & 9.3: re-read RUN, schedule, and SLOT; never trust the sweep's view; idempotent.
      if (event.action === 'stop_orphan' && event.scheduleName) {
        const sched = await deps.scheduler.get(deps.tripScheduleGroup, event.scheduleName);
        if (!sched) return { ok: true, action: 'stop_orphan_noop' };
        const run = await deps.store.get(
          { pk: tripPk(sched.input.deviceId, sched.input.tripId), sk: SK.RUN },
          { consistentRead: true },
        );
        const activeMatch =
          run &&
          run.owner === sched.input.deviceId &&
          run.generation === sched.input.generation &&
          (run.state === 'ACTIVE' || run.state === 'STARTING');
        if (!activeMatch) {
          await deps.scheduler.delete(deps.tripScheduleGroup, event.scheduleName);
          return { ok: true, action: 'stop_orphan_deleted', detail: event.scheduleName };
        }
        return { ok: true, action: 'stop_orphan_kept', detail: event.scheduleName };
      }

      if (event.action === 'recreate_schedule' && event.deviceId && event.tripId && event.generation !== undefined) {
        return handleInternalOp(deps, {
          internal: true,
          op: 'recreate',
          deviceId: event.deviceId,
          tripId: event.tripId,
          generation: event.generation,
        });
      }

      if (event.action === 'fail_run' && event.deviceId && event.tripId && event.generation !== undefined) {
        const pk = tripPk(event.deviceId, event.tripId);
        const run = await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true });
        if (!run || run.generation !== event.generation) return { ok: true, action: 'fail_run_noop' };
        if (run.state === 'STOPPED' || run.state === 'FAILED') return { ok: true, action: 'fail_run_noop' };
        const writer = new ItemWriter(deps.store, trackerApiAllowList);
        const slotId = typeof run.slotId === 'number' ? run.slotId : undefined;
        const actions: TxAction[] = [
          {
            kind: 'update',
            key: { pk, sk: SK.RUN },
            itemType: 'RUN',
            set: { state: 'FAILED', stopReason: 'reconciled_failed', updatedAtMs: nowOf(deps) },
            condition: { equals: { generation: event.generation } },
          },
        ];
        if (slotId !== undefined) {
          const slotRow = await deps.store.get({ pk: slotPk(slotId), sk: 'STATE' }, { consistentRead: true });
          if (
            slotRow &&
            slotRow.owner === event.deviceId &&
            slotRow.tripId === event.tripId &&
            slotRow.generation === event.generation
          ) {
            actions.push({
              kind: 'update',
              key: { pk: slotPk(slotId), sk: 'STATE' },
              itemType: 'SLOT',
              set: { state: 'free', owner: null, tripId: null, generation: null, updatedAtMs: nowOf(deps) },
              condition: { equals: { owner: event.deviceId, tripId: event.tripId, generation: event.generation } },
            });
          }
        }
        await writer.transactWrite(event.deviceId, actions, { allowWithoutProfileCheck: true });
        return { ok: true, action: 'fail_run_done' };
      }

      if (event.action === 'repair_slot' && event.slotId !== undefined) {
        const slotKey = { pk: slotPk(event.slotId), sk: 'STATE' };
        const slotRow = await deps.store.get(slotKey, { consistentRead: true });
        if (!slotRow || slotRow.state === 'free') return { ok: true, action: 'repair_slot_noop' };
        const owner = String(slotRow.owner ?? '');
        const tripId = String(slotRow.tripId ?? '');
        const gen = Number(slotRow.generation ?? -1);
        const run = owner && tripId ? await deps.store.get({ pk: tripPk(owner, tripId), sk: SK.RUN }, { consistentRead: true }) : null;
        const stillOwned =
          run && run.generation === gen && (run.state === 'ACTIVE' || run.state === 'STARTING');
        if (!stillOwned) {
          const writer = new ItemWriter(deps.store, trackerApiAllowList);
          await writer.transactWrite(
            owner || 'system',
            [
              {
                kind: 'update',
                key: slotKey,
                itemType: 'SLOT',
                set: { state: 'free', owner: null, tripId: null, generation: null, updatedAtMs: nowOf(deps) },
              },
            ],
            { allowWithoutProfileCheck: true },
          );
          return { ok: true, action: 'repair_slot_freed', detail: String(event.slotId) };
        }
        return { ok: true, action: 'repair_slot_kept', detail: String(event.slotId) };
      }

      return { ok: true, action: 'reconcile_noop' };
    }

    case 'eraseTrip': {
      await stopRunCore(deps, {
        deviceId: event.deviceId,
        tripId: event.tripId,
        reason: 'erased',
        allowWithoutProfileCheck: true,
      });
      const pk = tripPk(event.deviceId, event.tripId);
      const prefixes: Array<{ prefix: string; itemType: string }> = [
        { prefix: 'RUN', itemType: 'RUN' },
        { prefix: 'PLANSWITCH', itemType: 'PLANSWITCH' },
        { prefix: 'PROGRESS', itemType: 'PROGRESS' },
        { prefix: 'TRACK#', itemType: 'TRACK#' },
        { prefix: 'SNAP#', itemType: 'SNAP#' },
        { prefix: 'NOTIF#', itemType: 'NOTIF#' },
      ];
      const writer = new ItemWriter(deps.store, trackerApiAllowList);
      const actions: TxAction[] = [];
      for (const { prefix, itemType } of prefixes) {
        const rows = await deps.store.queryPrefix(pk, prefix, { consistentRead: true });
        for (const r of rows) {
          if (prefix === 'RUN' && r.sk !== SK.RUN) continue;
          if (prefix === 'PLANSWITCH' && r.sk !== SK.PLANSWITCH) continue;
          if (prefix === 'PROGRESS' && r.sk !== SK.PROGRESS) continue;
          actions.push({ kind: 'delete', key: { pk: r.pk, sk: r.sk }, itemType });
        }
      }
      if (actions.length > 0) {
        for (let i = 0; i < actions.length; i += 25) {
          await writer.transactWrite(event.deviceId, actions.slice(i, i + 25), {
            allowWithoutProfileCheck: true,
          });
        }
      }
      return { ok: true, action: 'eraseTrip' };
    }

    case 'eraseDevice': {
      const devPk = devicePk(event.deviceId);
      const pointers = await deps.store.queryPrefix(devPk, 'TRIP#', { consistentRead: true });
      for (const ptr of pointers) {
        const tripId = ptr.sk.slice('TRIP#'.length);
        await handleInternalOp(deps, {
          internal: true,
          op: 'eraseTrip',
          deviceId: event.deviceId,
          tripId,
        });
      }
      // Also erase any PUSH# subscriptions for this device
      const pushes = await deps.store.queryPrefix(devPk, 'PUSH#', { consistentRead: true });
      if (pushes.length > 0) {
        const writer = new ItemWriter(deps.store, trackerApiAllowList);
        await writer.transactWrite(
          event.deviceId,
          pushes.map((p) => ({ kind: 'delete', key: { pk: p.pk, sk: p.sk }, itemType: 'PUSH#' })),
          { allowWithoutProfileCheck: true },
        );
      }
      // Defensively remove DEVICE#id/TRACKSTATE if still present (e.g. pointer deleted before retry)
      const lingeringTrackState = await deps.store.get({ pk: devPk, sk: SK.TRACKSTATE }, { consistentRead: true });
      if (lingeringTrackState) {
        const tsWriter = new ItemWriter(deps.store, trackerApiAllowList);
        await tsWriter.transactWrite(
          event.deviceId,
          [{ kind: 'delete', key: { pk: devPk, sk: SK.TRACKSTATE }, itemType: 'TRACKSTATE' }],
          { allowWithoutProfileCheck: true },
        );
      }
      // Defensively free any SLOT#1..5 still referencing this device (e.g. if pointer deleted before retry)
      const slotWriter = new ItemWriter(deps.store, trackerApiAllowList);
      for (const slotId of SLOT_IDS) {
        const slotKey = { pk: slotPk(slotId), sk: 'STATE' };
        const slotRow = await deps.store.get(slotKey, { consistentRead: true });
        if (slotRow && slotRow.owner === event.deviceId) {
          await slotWriter.transactWrite(
            event.deviceId,
            [
              {
                kind: 'update',
                key: slotKey,
                itemType: 'SLOT',
                set: { state: 'free', owner: null, tripId: null, generation: null, updatedAtMs: nowOf(deps) },
                condition: { equals: { owner: event.deviceId } },
              },
            ],
            { allowWithoutProfileCheck: true },
          );
        }
      }
      return { ok: true, action: 'eraseDevice' };
    }
  }
}
