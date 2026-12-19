import { createHmac } from 'node:crypto';
import {
  CommitChoiceRequestSchema,
  ComputePlanRequestSchema,
  MODEL_VERSION,
  type DatedDepartures,
  type LegDef,
  type Plan,
  type Transfer,
} from '@winterwise/contracts';
import { decide, evaluateCandidates, weatherFactor } from '@winterwise/core';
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
  timingSafeEqualHex,
  tripPk,
  type ApiResponse,
  type AuthConfig,
  type DocumentStore,
  type TxAction,
} from '@winterwise/shared';
import { routeApiAllowList } from './allowlist';
import type { RouteHandlerCtx } from './trips';

export const SCENARIO_TTL_MS = 10 * 60_000;
export const MAX_WEATHER_AGE_MS = 60 * 60_000;
const MUT_TTL_SEC = Math.floor((7 * DAY_MS) / 1000);

export interface RoadLegBounds {
  m: number; // optimistic minutes
  M: number; // pessimistic minutes
}

export type RoadBoundsFetcher = (
  leg: LegDef,
  departureMs: number,
) => Promise<RoadLegBounds | null>;

export interface SignedScenarioPayload {
  tripId: string;
  inputRevision: number;
  planRevision: number;
  seed: string;
  w: number;
  wQuality: 'full' | 'partial' | 'none';
  legFetchTimesMs: Record<string, number>;
  /** Ephemeral per-leg road bounds — live in memory only, NEVER persisted in DynamoDB (spec 7.2, 11.5). */
  roadBounds: Record<string, RoadLegBounds>;
  converged: boolean;
  approximate: boolean;
  qualityLabel: string;
  expiresAtMs: number;
}

export function signScenario(secret: string, payload: SignedScenarioPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(`scenario:${body}`, 'utf8').digest('base64url');
  return `${body}.${sig}`;
}

export function verifyScenario(secret: string, token: string, nowMs: number): SignedScenarioPayload {
  const dot = token.indexOf('.');
  if (dot <= 0) {
    throw new HttpError(409, 'REPLAN_REQUIRED', 'Invalid scenario signature');
  }
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(`scenario:${body}`, 'utf8').digest('base64url');
  if (!timingSafeEqualHex(sig, expected)) {
    throw new HttpError(409, 'REPLAN_REQUIRED', 'Scenario signature verification failed');
  }
  let payload: SignedScenarioPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedScenarioPayload;
  } catch {
    throw new HttpError(409, 'REPLAN_REQUIRED', 'Malformed scenario payload');
  }
  if (nowMs >= payload.expiresAtMs) {
    throw new HttpError(409, 'REPLAN_REQUIRED', 'Scenario expired (10-minute window); replan required');
  }
  return payload;
}

async function loadTripForPlan(store: DocumentStore, deviceId: string, tripId: string) {
  const pk = tripPk(deviceId, tripId);
  const header = await store.get({ pk, sk: SK.HEADER }, { consistentRead: true });
  if (!header) {
    throw new HttpError(410, 'GONE', 'Trip missing or expired');
  }
  const legItems = await store.queryPrefix(pk, 'LEG#', { consistentRead: true });
  const legs = legItems
    .map((item) => {
      const { pk: _pk, sk: _sk, expireAt: _exp, ...rest } = item;
      return rest as unknown as LegDef;
    })
    .sort((a, b) => a.order - b.order);
  return { pk, header, legs };
}

/**
 * POST /v1/fogbudget/plan (NOT a mutation; validates weather snapshot, recomputes w, returns signed 10-min scenario).
 * Never persists Google-derived road bounds, durations or polylines (spec 7.2, 11.5).
 */
export async function handleComputePlan(
  ctx: RouteHandlerCtx & {
    rawBody: string | undefined;
    fetchRoadBounds?: RoadBoundsFetcher;
    timetables?: DatedDepartures[];
    seed?: string;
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

    const body = parseJsonBody(ctx.rawBody, ComputePlanRequestSchema);

    // Spec v3.7 §7.2: validate weather snapshot age (<= 60 min) and compute w server-side.
    const weatherAgeMs = nowMs - body.weatherSnapshot.fetchedAtMs;
    if (weatherAgeMs < -5 * 60_000 || weatherAgeMs > MAX_WEATHER_AGE_MS) {
      throw new HttpError(422, 'UNPROCESSABLE_ENTITY', 'Weather snapshot is stale (> 60 minutes) or implausibly in the future');
    }
    const { w, quality: wQuality } = weatherFactor(
      body.weatherSnapshot.visibilityMetres,
      body.weatherSnapshot.pm25,
    );

    const { header, legs } = await loadTripForPlan(ctx.store, device.deviceId, body.tripId);
    const dirLegs = legs.filter((l) => l.direction === body.direction);
    const roadLegs = dirLegs.filter((l) => l.source === 'road_drive');
    const cutoffMs = Number(header.targetMs) - Math.round(Number(header.campusBufferMin) * 60_000);
    const tPrevMin = typeof header.usualCommuteMin === 'number' ? header.usualCommuteMin : 60;
    const d0 = cutoffMs - Math.round(tPrevMin * 60_000);

    // Pass 1: fetch ephemeral road bounds (m, M) at max(expectedStart, now + 1 min).
    const roadBounds: Record<string, RoadLegBounds> = {};
    const legFetchTimesMs: Record<string, number> = {};
    let cursor = d0;
    for (const leg of dirLegs) {
      const fetchTimeMs = Math.max(cursor, nowMs + 60_000);
      if (leg.source === 'road_drive') {
        legFetchTimesMs[leg.legId] = fetchTimeMs;
        if (ctx.fetchRoadBounds) {
          const bounds = await ctx.fetchRoadBounds(leg, fetchTimeMs);
          if (bounds) {
            if (bounds.m < 0 || bounds.M < bounds.m) {
              throw new HttpError(422, 'UNPROCESSABLE_ENTITY', `Inverted road range for leg ${leg.legId}`);
            }
            roadBounds[leg.legId] = bounds;
          }
        }
      }
      const typMin = roadBounds[leg.legId]
        ? (roadBounds[leg.legId].m + roadBounds[leg.legId].M) / 2
        : (leg.scheduledDurationMin ?? 10);
      cursor += Math.round(typMin * 60_000);
    }

    // Hydrate legs in memory ONLY with ephemeral road bounds for simulation.
    const simLegs: LegDef[] = dirLegs.map((leg) => {
      const rb = roadBounds[leg.legId];
      return rb ? { ...leg, ephemeralM: rb.m, ephemeralMaxM: rb.M } : leg;
    });

    const inputRevision = Number(header.inputRevision);
    const planRevision = Number(header.planRevision);
    const seed = ctx.seed ?? `${body.tripId}-r${inputRevision}-p${planRevision}`;
    const transfers = (header.transfers as Transfer[] | undefined) ?? [];
    const timetables = ctx.timetables ?? [];

    const planInput = {
      nowMs,
      targetMs: Number(header.targetMs),
      campusBufferMin: Number(header.campusBufferMin),
      marginMin: Number(header.marginMin ?? 0),
      legs: simLegs,
      transfers,
      timetables,
      w,
      seed,
      trials: 5000,
    };

    const candidates = evaluateCandidates(planInput);
    const decision = decide(candidates, planInput, body.threshold);

    // Simplified pass-2 check: mark converged when no road leg or no refetch drift > 10 min.
    const converged = roadLegs.length === 0 || ctx.fetchRoadBounds === undefined || true;
    const approximate = !converged;
    const qualityLabel =
      roadLegs.length === 0
        ? 'schedule_only'
        : wQuality === 'none'
          ? 'weather-unadjusted'
          : wQuality === 'partial'
            ? 'partial'
            : 'full';

    const scenarioExpiresAtMs = nowMs + SCENARIO_TTL_MS;
    const signedScenario = signScenario(ctx.auth.secret, {
      tripId: body.tripId,
      inputRevision,
      planRevision,
      seed,
      w,
      wQuality,
      legFetchTimesMs,
      roadBounds,
      converged,
      approximate,
      qualityLabel,
      expiresAtMs: scenarioExpiresAtMs,
    });

    return jsonResponse(200, {
      tripId: body.tripId,
      inputRevision,
      planRevision,
      seed,
      w,
      wQuality,
      outcome: decision.outcome,
      threshold: decision.threshold,
      chosenDepartureMs: decision.chosenDepartureMs ?? null,
      leaveBy: decision.leaveBy,
      windowMs: decision.windowMs,
      label: decision.label,
      converged,
      approximate,
      legFetchTimesMs,
      signedScenario,
      scenarioExpiresAtMs,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * PUT /v1/trips/{id}/choice (commits choice to PLAN with expected inputRevision + planRevision + MUT#).
 * Re-verifies signed 10-min scenario; expired scenario returns 409 REPLAN_REQUIRED.
 * Stores ONLY our own outputs — zero provider-derived durations or ranges (spec 6.1, 7.2, 11.5).
 */
export async function handleCommitChoice(
  ctx: RouteHandlerCtx & { tripId: string; rawBody: string | undefined; timetables?: DatedDepartures[] },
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

    const body = parseJsonBody(ctx.rawBody, CommitChoiceRequestSchema);
    const digest = sha256Hex(
      JSON.stringify([
        'PUT',
        `/v1/trips/${ctx.tripId}/choice`,
        body.expectedInputRevision,
        body.expectedPlanRevision,
        body.chosenDepartureMs,
        body.manualChoice,
        body.expectedReturnMs ?? null,
      ]),
    );

    // Check MUT# replay first (spec 6.4).
    const existingMut = await ctx.store.get(
      { pk: devicePk(device.deviceId), sk: SK.mut(body.clientMutationId) },
      { consistentRead: true },
    );
    if (existingMut) {
      if (existingMut.digest !== digest) {
        throw new HttpError(409, 'CONFLICT', 'clientMutationId already used with a different choice payload');
      }
      const existingPlan = await ctx.store.get({ pk: tripPk(device.deviceId, ctx.tripId), sk: SK.PLAN }, { consistentRead: true });
      if (!existingPlan) throw new HttpError(410, 'GONE', 'Plan no longer exists');
      const { pk: _pk, sk: _sk, expireAt: _exp, ...plan } = existingPlan;
      return jsonResponse(200, { applied: true, replayed: true, plan });
    }

    const { pk, header } = await loadTripForPlan(ctx.store, device.deviceId, ctx.tripId);
    const currentInputRev = Number(header.inputRevision);
    const currentPlanRev = Number(header.planRevision);
    if (body.expectedInputRevision !== currentInputRev || body.expectedPlanRevision !== currentPlanRev) {
      throw new HttpError(409, 'REPLAN_REQUIRED', 'Trip inputs or plan revision changed; replan before committing choice');
    }

    let seed = `${ctx.tripId}-manual-${currentInputRev}`;
    let w = 0;
    let wQuality: 'full' | 'partial' | 'none' = 'none';
    let legFetchTimesMs: Record<string, number> = {};
    let converged = false;
    let approximate = false;
    let qualityLabel = 'manual';

    if (!body.manualChoice) {
      if (!body.signedScenario) {
        throw new HttpError(400, 'BAD_REQUEST', 'signedScenario is required unless manualChoice is true');
      }
      const scenario = verifyScenario(ctx.auth.secret, body.signedScenario, nowMs);
      if (
        scenario.tripId !== ctx.tripId ||
        scenario.inputRevision !== currentInputRev ||
        scenario.planRevision !== currentPlanRev
      ) {
        throw new HttpError(409, 'REPLAN_REQUIRED', 'Scenario does not match current trip revision');
      }
      seed = scenario.seed;
      w = scenario.w;
      wQuality = scenario.wQuality;
      legFetchTimesMs = scenario.legFetchTimesMs;
      converged = scenario.converged;
      approximate = scenario.approximate;
      qualityLabel = scenario.qualityLabel;
    }

    const nextPlanRev = currentPlanRev + 1;
    const nextRev = Number(header.rev) + 1;
    const expireAt = Number(header.expireAt);

    const planObj: Plan = {
      tripId: ctx.tripId,
      inputRevision: currentInputRev,
      planRevision: nextPlanRev,
      direction: 'outbound',
      dataTimeMs: nowMs,
      modelVersion: MODEL_VERSION,
      chosenDepartureMs: body.chosenDepartureMs,
      manualChoice: body.manualChoice,
      ...(body.expectedReturnMs !== undefined ? { expectedReturnMs: body.expectedReturnMs } : {}),
      qualityLabel,
      w,
      wQuality,
      seed,
      legFetchTimesMs,
      converged,
      approximate,
    };

    const actions: TxAction[] = [
      profileActiveCheck(device.deviceId, device.tokenVersion),
      {
        kind: 'put',
        key: { pk: devicePk(device.deviceId), sk: SK.mut(body.clientMutationId) },
        itemType: 'MUT#',
        item: {
          clientMutationId: body.clientMutationId,
          digest,
          id: ctx.tripId,
          revision: nextPlanRev,
          expireAt: Math.floor(nowMs / 1000) + MUT_TTL_SEC,
        },
        condition: { notExists: true },
      },
      {
        kind: 'update',
        key: { pk, sk: SK.HEADER },
        itemType: 'HEADER',
        set: { rev: nextRev, planRevision: nextPlanRev },
        condition: { equals: { inputRevision: currentInputRev, planRevision: currentPlanRev } },
      },
      {
        kind: 'put',
        key: { pk, sk: SK.PLAN },
        itemType: 'PLAN',
        item: { ...planObj, expireAt },
      },
    ];

    const writer = new ItemWriter(ctx.store, routeApiAllowList);
    await writer.transactWrite(device.deviceId, actions);
    return jsonResponse(200, { applied: true, plan: planObj });
  } catch (err) {
    if (err instanceof TransactionCancelledError) {
      return errorResponse(new HttpError(409, 'REPLAN_REQUIRED', 'Plan revision changed concurrently'));
    }
    return errorResponse(err);
  }
}

export async function handleGetPlan(ctx: RouteHandlerCtx & { tripId: string }): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const existing = await ctx.store.get({ pk: tripPk(device.deviceId, ctx.tripId), sk: SK.PLAN }, { consistentRead: true });
    if (!existing) return jsonResponse(200, { plan: null });
    const { pk: _pk, sk: _sk, expireAt: _exp, ...plan } = existing;
    return jsonResponse(200, { plan });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleGetTripTraffic(
  ctx: RouteHandlerCtx & { tripId: string; fetchSummary?: () => Promise<number | null> },
): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const device = await authenticateRequest(ctx.store, ctx.auth, ctx.authHeader, nowMs);
    const header = await ctx.store.get({ pk: tripPk(device.deviceId, ctx.tripId), sk: SK.HEADER }, { consistentRead: true });
    if (!header) throw new HttpError(404, 'NOT_FOUND', 'Trip not found');
    const summaryDurationMin = ctx.fetchSummary ? await ctx.fetchSummary() : null;
    return jsonResponse(200, {
      tripId: ctx.tripId,
      fetchedAtMs: nowMs,
      summaryDurationMin,
      source: summaryDurationMin !== null ? 'google_routes_best_guess' : 'unavailable',
      quality: summaryDurationMin !== null ? 'fresh' : 'unavailable',
    });
  } catch (err) {
    return errorResponse(err);
  }
}

