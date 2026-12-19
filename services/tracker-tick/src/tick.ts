import { randomUUID } from 'node:crypto';
import type {
  DatedDepartures,
  LegDef,
  LiveTrackMap,
  ManualTrackMap,
  NotificationDestinationState,
  RunState,
  Transfer,
} from '@winterwise/contracts';
import {
  canSendPushAlert,
  classifyBandLabel,
  formatJourneyDisplay,
  selectEffectiveObservation,
  simulateJourneyDetailed,
  updateAlertLatch,
  type DominantSource,
} from '@winterwise/core';
import {
  DAY_MS,
  ItemWriter,
  SK,
  TransactionCancelledError,
  computeAlertId,
  devicePk,
  profileActiveCheck,
  tripPk,
  workPk,
  type StoredItem,
  type TxAction,
} from '@winterwise/shared';
import { trackerTickAllowList } from './allowlist';
import type { RoutesEstimate, TrackerTickDeps, TrackerTickEvent, TrackerTickResult } from './ports';

const MINUTE_MS = 60_000;
const STALE_EVENT_MAX_AGE_MS = 120_000;
const LEASE_TTL_MS = 50_000;
const DELIVERY_LEASE_MS = 30_000;
const ALERT_TTL_MS = 10 * MINUTE_MS;
const SNAP_TTL_MS = DAY_MS;
const DEFAULT_ROUTES_CACHE_MAX_AGE_MS = 5 * MINUTE_MS;
const DEFAULT_TICK_BUDGET_MS = 40_000;
const RECOMPUTE_SAFETY_MARGIN_MS = 8_000;
const MAX_DELIVERY_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 30_000;
const TRACKER_TRIALS = 2000;
const STOP_GUARD_REASON = 'tracking stopped: trip changed or deleted';

function isMaintenanceEvent(event: TrackerTickEvent): event is { kind: 'maintenance' } {
  return 'kind' in event && event.kind === 'maintenance';
}

function nowOf(deps: TrackerTickDeps): number {
  return deps.nowMs ? deps.nowMs() : Date.now();
}

function newWorkerId(deps: TrackerTickDeps): string {
  return deps.workerId ? deps.workerId() : `tick-${randomUUID()}`;
}

function parseScheduledTimeMs(
  event: Exclude<TrackerTickEvent, { kind: 'maintenance' }>,
  invokeNowMs: number,
): number {
  if (typeof event.scheduledTimeMs === 'number' && Number.isFinite(event.scheduledTimeMs)) {
    return event.scheduledTimeMs;
  }
  const iso = event['aws.scheduler.scheduled-time'];
  if (typeof iso === 'string') {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return parsed;
  }
  // Fallback per spec 9.1: invoke time rounded down to the minute
  return Math.floor(invokeNowMs / MINUTE_MS) * MINUTE_MS;
}

function isTerminalDest(d: NotificationDestinationState): boolean {
  return (
    d.status === 'SENT' ||
    d.status === 'EXPIRED' ||
    d.status === 'CANCELLED' ||
    (d.status === 'FAILED' && d.attempts >= MAX_DELIVERY_ATTEMPTS)
  );
}

function isClaimableDest(d: NotificationDestinationState, nowMs: number): boolean {
  if (d.status === 'PENDING') return true;
  if (d.status === 'FAILED' && d.attempts < MAX_DELIVERY_ATTEMPTS) {
    const backoffMs = BASE_BACKOFF_MS * Math.pow(2, Math.max(0, d.attempts - 1));
    return nowMs - d.updatedAtMs >= backoffMs;
  }
  if (d.status === 'SENDING' && (d.leaseExpiresAtMs ?? 0) <= nowMs) {
    return true;
  }
  return false;
}

/**
 * Per-destination delivery with atomic lease (`deliveryRev` optimistic guard) so two drainers
 * never send the same destination concurrently (spec 9.2).
 */
async function drainNotification(
  deps: TrackerTickDeps,
  writer: ItemWriter,
  deviceId: string,
  tripId: string,
  alertId: string,
  workSendSk: string | null,
): Promise<number> {
  const pk = tripPk(deviceId, tripId);
  const notifKey = { pk, sk: SK.notif(alertId) };
  let sent = 0;

  for (let pass = 0; pass < 10; pass++) {
    const now = nowOf(deps);
    const notif = await deps.store.get(notifKey, { consistentRead: true });
    if (!notif) break;

    const dests = { ...((notif.destinations ?? {}) as Record<string, NotificationDestinationState>) };
    const destKeys = Object.keys(dests);
    if (destKeys.length === 0) break;

    const claimableKey = destKeys.find((k) => isClaimableDest(dests[k], now));
    if (!claimableKey) {
      // Check if every destination is terminal -> delete WORK#SEND row conditionally
      if (workSendSk && destKeys.every((k) => isTerminalDest(dests[k]))) {
        try {
          await writer.transactWrite(
            deviceId,
            [
              {
                kind: 'delete',
                key: { pk: workPk('SEND'), sk: workSendSk },
                itemType: 'WORK#SEND',
                condition: { exists: true },
              },
            ],
            { allowWithoutProfileCheck: true },
          );
        } catch (err) {
          if (!(err instanceof TransactionCancelledError)) throw err;
        }
      }
      break;
    }

    const owner = newWorkerId(deps);
    const currentDeliveryRev = Number(notif.deliveryRev ?? 0);
    const prevState = dests[claimableKey];

    // Atomic claim: SENDING with owner + 30s expiry
    const claimedState: NotificationDestinationState = {
      ...prevState,
      status: 'SENDING',
      owner,
      leaseExpiresAtMs: now + DELIVERY_LEASE_MS,
      updatedAtMs: now,
    };

    try {
      await writer.transactWrite(
        deviceId,
        [
          {
            kind: 'update',
            key: notifKey,
            itemType: 'NOTIF#',
            set: { deliveryRev: currentDeliveryRev + 1 },
            setNested: { destinations: { [claimableKey]: claimedState } },
            condition: { equals: { deliveryRev: currentDeliveryRev } },
          },
        ],
        { allowWithoutProfileCheck: true },
      );
    } catch (err) {
      if (err instanceof TransactionCancelledError) {
        // Another drainer won the claim race; re-read loop
        continue;
      }
      throw err;
    }

    // Recheck RUN still ACTIVE with same generation & epoch; check 10-min alert expiry
    const run = await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true });
    const runStillValid =
      run &&
      run.state === 'ACTIVE' &&
      run.generation === notif.generation &&
      run.epoch === notif.epoch;
    const isExpired = now >= Number(notif.expiresAtMs);

    let nextState: NotificationDestinationState;
    let removePushId: string | null = null;

    if (!runStillValid) {
      nextState = {
        ...claimedState,
        status: 'CANCELLED',
        owner: undefined,
        leaseExpiresAtMs: undefined,
        lastError: 'run_not_active',
        updatedAtMs: nowOf(deps),
      };
    } else if (isExpired) {
      nextState = {
        ...claimedState,
        status: 'EXPIRED',
        owner: undefined,
        leaseExpiresAtMs: undefined,
        updatedAtMs: nowOf(deps),
      };
    } else if (claimableKey === 'sns') {
      const outcome = await deps.delivery.publishSns({
        alertId,
        band: String(notif.band ?? 'At risk'),
        tripId,
      });
      if (outcome.status === 'sent') {
        sent++;
        nextState = {
          ...claimedState,
          status: 'SENT',
          owner: undefined,
          leaseExpiresAtMs: undefined,
          updatedAtMs: nowOf(deps),
        };
      } else {
        nextState = {
          ...claimedState,
          status: 'FAILED',
          attempts: prevState.attempts + 1,
          owner: undefined,
          leaseExpiresAtMs: undefined,
          lastError: outcome.status === 'failed' ? outcome.error : String(outcome.statusCode),
          updatedAtMs: nowOf(deps),
        };
      }
    } else {
      const pushId = claimableKey.startsWith('push:') ? claimableKey.slice(5) : claimableKey;
      const sub = await deps.store.get(
        { pk: devicePk(deviceId), sk: SK.push(pushId) },
        { consistentRead: true },
      );
      if (!sub) {
        nextState = {
          ...claimedState,
          status: 'CANCELLED',
          owner: undefined,
          leaseExpiresAtMs: undefined,
          lastError: 'subscription_missing',
          updatedAtMs: nowOf(deps),
        };
      } else {
        const outcome = await deps.delivery.sendWebPush({
          subscriptionId: pushId,
          endpoint: String(sub.endpoint),
          keys: sub.keys as { p256dh: string; auth: string },
          alertId,
          band: String(notif.band ?? 'At risk'),
          tripId,
        });
        if (outcome.status === 'sent') {
          sent++;
          nextState = {
            ...claimedState,
            status: 'SENT',
            owner: undefined,
            leaseExpiresAtMs: undefined,
            updatedAtMs: nowOf(deps),
          };
        } else if (outcome.status === 'gone') {
          removePushId = pushId;
          nextState = {
            ...claimedState,
            status: 'CANCELLED',
            owner: undefined,
            leaseExpiresAtMs: undefined,
            lastError: `push_${outcome.statusCode}`,
            updatedAtMs: nowOf(deps),
          };
        } else {
          nextState = {
            ...claimedState,
            status: 'FAILED',
            attempts: prevState.attempts + 1,
            owner: undefined,
            leaseExpiresAtMs: undefined,
            lastError: outcome.error,
            updatedAtMs: nowOf(deps),
          };
        }
      }
    }

    const finalizeActions: TxAction[] = [
      {
        kind: 'update',
        key: notifKey,
        itemType: 'NOTIF#',
        set: { deliveryRev: currentDeliveryRev + 2 },
        setNested: { destinations: { [claimableKey]: nextState } },
        condition: { equals: { deliveryRev: currentDeliveryRev + 1 } },
      },
    ];
    if (removePushId) {
      finalizeActions.push({
        kind: 'delete',
        key: { pk: devicePk(deviceId), sk: SK.push(removePushId) },
        itemType: 'PUSH#',
      });
    }
    try {
      await writer.transactWrite(deviceId, finalizeActions, { allowWithoutProfileCheck: true });
    } catch (err) {
      if (!(err instanceof TransactionCancelledError)) throw err;
    }
  }

  // Final check to delete WORK#SEND if every destination is now terminal
  if (workSendSk) {
    const finalNotif = await deps.store.get(notifKey, { consistentRead: true });
    if (finalNotif) {
      const dests = (finalNotif.destinations ?? {}) as Record<string, NotificationDestinationState>;
      const keys = Object.keys(dests);
      if (keys.length > 0 && keys.every((k) => isTerminalDest(dests[k]))) {
        try {
          await writer.transactWrite(
            deviceId,
            [
              {
                kind: 'delete',
                key: { pk: workPk('SEND'), sk: workSendSk },
                itemType: 'WORK#SEND',
                condition: { exists: true },
              },
            ],
            { allowWithoutProfileCheck: true },
          );
        } catch (err) {
          if (!(err instanceof TransactionCancelledError)) throw err;
        }
      }
    }
  }

  return sent;
}

async function drainPendingForTrip(
  deps: TrackerTickDeps,
  writer: ItemWriter,
  deviceId: string,
  tripId: string,
): Promise<number> {
  const pk = tripPk(deviceId, tripId);
  const notifs = await deps.store.queryPrefix(pk, 'NOTIF#', { consistentRead: true });
  let total = 0;
  for (const n of notifs) {
    const alertId = String(n.alertId ?? n.sk.slice('NOTIF#'.length));
    const gen = Number(n.generation ?? 0);
    const workSk = SK.work(deviceId, tripId, gen, alertId);
    total += await drainNotification(deps, writer, deviceId, tripId, alertId, workSk);
  }
  return total;
}

async function drainAllMaintenance(deps: TrackerTickDeps, writer: ItemWriter): Promise<number> {
  const rows = await deps.store.queryPrefix(workPk('SEND'), '', { consistentRead: true });
  let total = 0;
  for (const row of rows) {
    const deviceId = String(row.owner ?? '');
    const tripId = String(row.tripId ?? '');
    const alertId = String(row.alertId ?? row.job ?? '');
    if (!deviceId || !tripId || !alertId) continue;
    total += await drainNotification(deps, writer, deviceId, tripId, alertId, row.sk);
  }
  return total;
}

async function fetchRoadLegWithMemoryCache(
  deps: TrackerTickDeps,
  cache: Map<string, RoutesEstimate>,
  cacheKey: string,
  legId: string,
  requestTimeMs: number,
  nowMs: number,
  maxAgeMs: number,
): Promise<RoutesEstimate | null> {
  const cached = cache.get(cacheKey);
  if (cached && nowMs - cached.fetchedAtMs <= maxAgeMs) {
    return cached;
  }
  // Missing or stale in memory (including cold container!) -> fetch at most once per leg per tick
  const fresh = await deps.routes.fetchRoadLeg(legId, requestTimeMs);
  if (fresh) {
    cache.set(cacheKey, fresh);
  }
  return fresh;
}

/**
 * Spec 9.1 & 9.2 tracker-tick handler.
 * Branches on input shape:
 *   - { kind: 'maintenance' } -> drain deliveries only
 *   - { deviceId, tripId, generation, ... } -> recover -> claim -> compute -> 19-item commit -> deliver
 */
export async function handleTrackerTick(
  deps: TrackerTickDeps,
  event: TrackerTickEvent,
): Promise<TrackerTickResult> {
  const writer = new ItemWriter(deps.store, trackerTickAllowList);

  if (isMaintenanceEvent(event)) {
    const deliveredCount = await drainAllMaintenance(deps, writer);
    return { mode: 'maintenance', outcome: 'drained', deliveredCount };
  }

  const startMs = nowOf(deps);
  const scheduledTimeMs = parseScheduledTimeMs(event, startMs);
  if (startMs - scheduledTimeMs > STALE_EVENT_MAX_AGE_MS) {
    return { mode: 'tick', outcome: 'ignored_stale_event', deliveredCount: 0 };
  }

  // Phase 1: Recover unfinished deliveries first (spec 9.1)
  let deliveredCount = await drainPendingForTrip(deps, writer, event.deviceId, event.tripId);

  const pk = tripPk(event.deviceId, event.tripId);
  const initialRun = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
    | (StoredItem & Partial<RunState>)
    | null;
  if (
    !initialRun ||
    initialRun.owner !== event.deviceId ||
    initialRun.state !== 'ACTIVE' ||
    initialRun.generation !== event.generation
  ) {
    return { mode: 'tick', outcome: 'skipped_not_active', deliveredCount };
  }

  // Ignore duplicate/old watermark before claiming lease
  if (
    typeof initialRun.lastCommittedScheduledTimeMs === 'number' &&
    scheduledTimeMs <= initialRun.lastCommittedScheduledTimeMs
  ) {
    return { mode: 'tick', outcome: 'skipped_watermark', deliveredCount };
  }

  // Phase 2: Conditional lease claim on RUN (unique owner, 50s expiry)
  const leaseOwner = newWorkerId(deps);
  if (
    typeof initialRun.leaseOwner === 'string' &&
    initialRun.leaseOwner !== leaseOwner &&
    typeof initialRun.leaseExpiresAtMs === 'number' &&
    initialRun.leaseExpiresAtMs > startMs
  ) {
    return { mode: 'tick', outcome: 'skipped_lease_busy', deliveredCount };
  }

  const leaseCondition: {
    equals: Record<string, unknown>;
    lt?: Record<string, number>;
  } = {
    equals: {
      owner: event.deviceId,
      state: 'ACTIVE',
      generation: event.generation,
      ...(initialRun.leaseOwner !== undefined ? { leaseOwner: initialRun.leaseOwner } : {}),
    },
  };
  if (typeof initialRun.leaseOwner === 'string' && typeof initialRun.leaseExpiresAtMs === 'number') {
    leaseCondition.lt = { leaseExpiresAtMs: startMs + 1 };
  }

  try {
    await writer.transactWrite(event.deviceId, [
      profileActiveCheck(event.deviceId),
      {
        kind: 'update',
        key: { pk, sk: SK.RUN },
        itemType: 'RUN',
        set: {
          leaseOwner,
          leaseExpiresAtMs: startMs + LEASE_TTL_MS,
        },
        condition: leaseCondition,
      },
    ]);
  } catch (err) {
    if (err instanceof TransactionCancelledError) {
      return { mode: 'tick', outcome: 'skipped_lease_busy', deliveredCount };
    }
    throw err;
  }

  const routesCache = deps.routesMemoryCache ?? new Map<string, RoutesEstimate>();
  const maxAgeMs = deps.routesCacheMaxAgeMs ?? DEFAULT_ROUTES_CACHE_MAX_AGE_MS;
  const budgetMs = deps.tickBudgetMs ?? DEFAULT_TICK_BUDGET_MS;
  const fetchedThisTick = new Set<string>();
  const fetchedEstimates = new Map<string, RoutesEstimate | null>();

  for (let attempt = 0; attempt < 2; attempt++) {
    const now = nowOf(deps);
    const run = (await deps.store.get({ pk, sk: SK.RUN }, { consistentRead: true })) as
      | (StoredItem & Partial<RunState> & { horizonMs?: number })
      | null;
    const profile = await deps.store.get(
      { pk: devicePk(event.deviceId), sk: SK.PROFILE },
      { consistentRead: true },
    );
    if (!run || run.state !== 'ACTIVE' || run.generation !== event.generation) {
      return { mode: 'tick', outcome: 'skipped_not_active', deliveredCount };
    }

    const tokenVersionAtClaim = Number(profile?.tokenVersion ?? -1);
    const epoch = Number(run.epoch ?? 0);
    const manualRevAtClaim = Number(run.manualRev ?? 0);
    const horizonMs = Number(run.horizonMs ?? Number(run.targetMs) + 30 * MINUTE_MS);

    // Trip end rule (spec 6.5): now >= target + 30 min -> invoke endTrip
    if (now >= horizonMs) {
      await deps.trackerApi.endTrip({
        deviceId: event.deviceId,
        tripId: event.tripId,
        generation: event.generation,
        reason: 'horizon_reached',
      });
      return { mode: 'tick', outcome: 'ended_trip', deliveredCount };
    }

    const trackPrefix = `TRACK#${String(event.generation).padStart(4, '0')}#${String(epoch).padStart(4, '0')}#`;
    const trackRows = await deps.store.queryPrefix(pk, trackPrefix, { consistentRead: true });
    const progressItem = await deps.store.get({ pk, sk: SK.PROGRESS }, { consistentRead: true });

    const trackByLegId: Record<string, { live?: LiveTrackMap; manual?: ManualTrackMap }> = {};
    for (const row of trackRows) {
      const legId = String(row.legId ?? row.sk.slice(trackPrefix.length));
      trackByLegId[legId] = {
        ...(row.live ? { live: row.live as LiveTrackMap } : {}),
        ...(row.manual ? { manual: row.manual as ManualTrackMap } : {}),
      };
    }

    const outboundLegs = ((run.outboundLegs ?? []) as LegDef[]).slice(0, 12);
    const simLegs: LegDef[] = [];
    const updatedLiveTracks: Array<{ legId: string; live: LiveTrackMap }> = [];
    let dominantSource: DominantSource = 'schedule_only';
    let staleOrLost = false;
    let missingRoadData = false;

    for (const leg of outboundLegs) {
      const liveStatus = await deps.liveFeed.fetchLegStatus(leg.legId, now);
      if (liveStatus) {
        trackByLegId[leg.legId] = {
          ...(trackByLegId[leg.legId] ?? {}),
          live: liveStatus,
        };
        updatedLiveTracks.push({ legId: leg.legId, live: liveStatus });
      }

      const t = trackByLegId[leg.legId];
      const eff = selectEffectiveObservation(t?.live, t?.manual);
      if (eff.kind === 'live') {
        dominantSource = eff.live.source;
        if (eff.live.freshness === 'stale' || eff.live.freshness === 'lost') staleOrLost = true;
      } else if (eff.kind === 'manual' && dominantSource === 'schedule_only') {
        dominantSource = 'manual';
      }

      if (leg.source === 'road_drive') {
        const expectedStartMs = Math.max(leg.scheduledStartMs ?? now, now + MINUTE_MS);
        const cacheKey = `${event.deviceId}:${event.tripId}:${leg.legId}`;
        let est: RoutesEstimate | null;
        if (fetchedThisTick.has(leg.legId)) {
          est = fetchedEstimates.get(leg.legId) ?? null;
        } else {
          fetchedThisTick.add(leg.legId);
          est = await fetchRoadLegWithMemoryCache(
            deps,
            routesCache,
            cacheKey,
            leg.legId,
            expectedStartMs,
            now,
            maxAgeMs,
          );
          fetchedEstimates.set(leg.legId, est);
        }
        if (est) {
          simLegs.push({ ...leg, ephemeralM: est.mMin, ephemeralMaxM: est.maxMin });
        } else {
          missingRoadData = true;
          simLegs.push(leg);
        }
      } else {
        simLegs.push(leg);
      }
    }

    const simRes = simulateJourneyDetailed(
      {
        nowMs: now,
        targetMs: Number(run.targetMs),
        campusBufferMin: Number(run.campusBufferMin ?? 0),
        seed: String(run.seed),
        w: Number(run.w ?? 0),
        legs: simLegs,
        transfers: (run.transfers ?? []) as Transfer[],
        timetables: (run.timetables ?? []) as DatedDepartures[],
        currentLegIndex: 0,
        elapsedOnCurrentLegMin: 0,
        progress: {
          tripId: event.tripId,
          generation: event.generation,
          epoch,
          ...(progressItem?.live ? { live: progressItem.live as never } : {}),
          ...(progressItem?.manual ? { manual: progressItem.manual as never } : {}),
        },
        trackByLegId,
      },
      TRACKER_TRIALS,
    );

    const assumedProgress = !progressItem?.live && !progressItem?.manual;
    const display = formatJourneyDisplay(
      simRes.p,
      dominantSource,
      assumedProgress,
      staleOrLost || missingRoadData,
    );
    const latch = updateAlertLatch(
      {
        riskLatched: Boolean(run.riskLatched),
        episode: Number(run.episode ?? 0),
        alertOrdinal: Number(run.alertOrdinal ?? 0),
        lastAlertP: typeof run.lastAlertP === 'number' ? run.lastAlertP : undefined,
        lastAlertAtMs: typeof run.lastAlertAtMs === 'number' ? run.lastAlertAtMs : undefined,
      },
      simRes.p,
      display.bandOnly,
      now,
    );

    const slot = Math.floor(scheduledTimeMs / MINUTE_MS);
    const runCond: {
      equals: Record<string, unknown>;
      gt: Record<string, number>;
      lt?: Record<string, number>;
    } = {
      equals: {
        state: 'ACTIVE',
        generation: event.generation,
        epoch,
        leaseOwner,
        manualRev: manualRevAtClaim,
      },
      gt: {
        leaseExpiresAtMs: now,
      },
    };
    if (typeof run.lastCommittedScheduledTimeMs === 'number') {
      runCond.lt = { lastCommittedScheduledTimeMs: scheduledTimeMs };
    }

    // Build 19-item worst-case commit transaction (spec 9.2)
    const tx: TxAction[] = [
      // 1. Update RUN (release lease, watermark, heartbeat, failStreak=0, alert latch state)
      {
        kind: 'update',
        key: { pk, sk: SK.RUN },
        itemType: 'RUN',
        set: {
          leaseOwner: null,
          leaseExpiresAtMs: null,
          lastCommittedScheduledTimeMs: scheduledTimeMs,
          heartbeatAtMs: now,
          failStreak: 0,
          riskLatched: latch.next.riskLatched,
          episode: latch.next.episode,
          alertOrdinal: latch.next.alertOrdinal,
          lastAlertP: latch.next.lastAlertP ?? null,
          lastAlertAtMs: latch.next.lastAlertAtMs ?? null,
        },
        condition: runCond,
      },
      // 2. ConditionCheck PROFILE active + tokenVersion
      profileActiveCheck(event.deviceId, tokenVersionAtClaim),
      // 3. ConditionCheck HEADER exists + structuralRev
      {
        kind: 'conditionCheck',
        key: { pk, sk: SK.HEADER },
        itemType: 'HEADER',
        condition: {
          exists: true,
          equals: { structuralRev: Number(run.structuralRev ?? 0) },
        },
      },
      // 4. Put SNAP#gen#epoch#slot (TTL 24 h)
      {
        kind: 'put',
        key: { pk, sk: SK.snap(event.generation, epoch, slot) },
        itemType: 'SNAP#',
        item: {
          tripId: event.tripId,
          generation: event.generation,
          epoch,
          slot,
          p: simRes.p,
          lowerBound: simRes.lowerBound,
          band: display.band,
          bandOnly: display.bandOnly,
          createdAtMs: now,
          expireAt: now + SNAP_TTL_MS,
        },
      },
    ];

    // 5 & 6. New alert -> Put NOTIF#alertId + Put WORK#SEND
    let newAlertId: string | undefined;
    let newWorkSendSk: string | undefined;
    if (latch.emitAlert && canSendPushAlert(dominantSource, staleOrLost || missingRoadData)) {
      newAlertId = computeAlertId(
        deps.serverKey,
        event.deviceId,
        event.tripId,
        event.generation,
        epoch,
        latch.next.episode,
        latch.next.alertOrdinal,
      );
      newWorkSendSk = SK.work(event.deviceId, event.tripId, event.generation, newAlertId);

      const pushSubs = await deps.store.queryPrefix(devicePk(event.deviceId), 'PUSH#', {
        consistentRead: true,
      });
      const destinations: Record<string, NotificationDestinationState> = {
        sns: { status: 'PENDING', attempts: 0, updatedAtMs: now },
      };
      for (const sub of pushSubs) {
        const subId = String(sub.id ?? sub.sk.slice('PUSH#'.length));
        destinations[`push:${subId}`] = { status: 'PENDING', attempts: 0, updatedAtMs: now };
      }

      tx.push(
        {
          kind: 'put',
          key: { pk, sk: SK.notif(newAlertId) },
          itemType: 'NOTIF#',
          item: {
            alertId: newAlertId,
            tripId: event.tripId,
            generation: event.generation,
            epoch,
            episode: latch.next.episode,
            alertOrdinal: latch.next.alertOrdinal,
            createdAtMs: now,
            expiresAtMs: now + ALERT_TTL_MS,
            band: classifyBandLabel(simRes.p),
            destinations,
            deliveryRev: 0,
            expireAt: now + SNAP_TTL_MS,
          },
          condition: { notExists: true },
        },
        {
          kind: 'put',
          key: { pk: workPk('SEND'), sk: newWorkSendSk },
          itemType: 'WORK#SEND',
          item: {
            owner: event.deviceId,
            tripId: event.tripId,
            generation: event.generation,
            alertId: newAlertId,
            job: newAlertId,
            createdAtMs: now,
            expireAt: now + SNAP_TTL_MS,
          },
          condition: { notExists: true },
        },
      );
    }

    // 7. Update TRACK# per changed leg (max 12; `live` map ONLY!)
    for (const u of updatedLiveTracks.slice(0, 12)) {
      tx.push({
        kind: 'update',
        key: { pk, sk: SK.track(event.generation, epoch, u.legId) },
        itemType: 'TRACK#',
        set: {},
        setNested: { live: u.live as unknown as Record<string, unknown> },
      });
    }

    // 8. Update PROGRESS `live` map ONLY
    if (outboundLegs.length > 0 && updatedLiveTracks.length > 0) {
      tx.push({
        kind: 'update',
        key: { pk, sk: SK.PROGRESS },
        itemType: 'PROGRESS',
        set: {},
        setNested: {
          live: {
            legId: updatedLiveTracks[0].legId,
            startedAtMs: updatedLiveTracks[0].live.observedAtMs,
            observedAtMs: now,
            source: updatedLiveTracks[0].live.source,
          },
        },
      });
    }

    try {
      await writer.transactWrite(event.deviceId, tx);

      // Phase 5: Deliver outside transaction (spec 9.2)
      if (newAlertId && newWorkSendSk) {
        deliveredCount += await drainNotification(
          deps,
          writer,
          event.deviceId,
          event.tripId,
          newAlertId,
          newWorkSendSk,
        );
      }

      return {
        mode: 'tick',
        outcome: attempt === 0 ? 'committed' : 'recomputed_and_committed',
        deliveredCount,
        alertId: newAlertId,
        p: simRes.p,
        bandOnly: display.bandOnly,
      };
    } catch (err) {
      if (!(err instanceof TransactionCancelledError)) throw err;

      const reasons = err.reasons;
      const profileOrHeaderFailed = reasons.some(
        (r) => r.itemType === 'PROFILE' || r.itemType === 'HEADER',
      );
      if (profileOrHeaderFailed) {
        const nextFailStreak = Number(run.failStreak ?? 0) + 1;
        try {
          await writer.transactWrite(
            event.deviceId,
            [
              {
                kind: 'update',
                key: { pk, sk: SK.RUN },
                itemType: 'RUN',
                set: {
                  failStreak: nextFailStreak,
                  leaseOwner: null,
                  leaseExpiresAtMs: null,
                },
                condition: { equals: { leaseOwner } },
              },
            ],
            { allowWithoutProfileCheck: true },
          );
        } catch {
          // lease lost; another tick owns it
        }
        if (nextFailStreak >= 2) {
          await deps.trackerApi.stop({
            deviceId: event.deviceId,
            tripId: event.tripId,
            generation: event.generation,
            reason: STOP_GUARD_REASON,
          });
        }
        return {
          mode: 'tick',
          outcome: 'stopped_guard_failure',
          deliveredCount,
          failStreak: nextFailStreak,
        };
      }

      const watermarkOrLeaseFailed = reasons.some(
        (r) =>
          r.itemType === 'RUN' &&
          (r.code.includes('lastCommittedScheduledTimeMs') ||
            r.code.includes('leaseOwner') ||
            r.code.includes('leaseExpiresAtMs') ||
            r.code.includes('state') ||
            r.code.includes('generation')),
      );
      if (watermarkOrLeaseFailed) {
        return { mode: 'tick', outcome: 'skipped_watermark', deliveredCount };
      }

      const manualOrEpochChanged = reasons.some(
        (r) =>
          r.itemType === 'RUN' &&
          (r.code.includes('manualRev') || r.code.includes('epoch')),
      );
      if (manualOrEpochChanged && attempt === 0) {
        const elapsedMs = nowOf(deps) - startMs;
        if (elapsedMs + RECOMPUTE_SAFETY_MARGIN_MS <= budgetMs) {
          continue; // re-read, recompute once, retry once (keeping lease)
        }
      }

      return { mode: 'tick', outcome: 'guard_retry_exhausted', deliveredCount };
    }
  }

  return { mode: 'tick', outcome: 'guard_retry_exhausted', deliveredCount };
}
