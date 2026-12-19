import {
  MODEL_VERSION,
  type DatedDepartures,
  type JourneyOnTimeResult,
  type JourneyState,
  type LiveTrackMap,
  type ManualTrackMap,
  type ObservationSource,
  type ProbabilityBandLabel,
  type Transfer,
} from '@winterwise/contracts';
import { observedBusEtaTriangle, sampleRailDelayMin } from './delay';
import {
  assertValidTriangle,
  copulaZ,
  fogFactorG,
  gtfsBusTriangle,
  liveEtaBusTriangle,
  minutesToMs,
  railDelayTriangle,
  roadLegTriangle,
  triangularCdf,
  triangularInv,
  type Triangle,
} from './distributions';
import { boardTimetable, legDriveFactor, mergeTimetables } from './planner';
import { deriveStreamKey, drawStandardNormal, drawUniform, normalCdf } from './rng';
import { evaluateStatusRule, selectEffectiveObservation } from './status';

const DEFAULT_TRACKER_TRIALS = 2000;
const MINUTE_MS = 60_000;
const EPS = 1e-12;

interface LiveTrackExtended extends LiveTrackMap {
  scheduledDepartureMs?: number;
  boardingCutoffMs?: number;
  confirmedHoldUntilMs?: number;
  headwayMin?: number;
  vehicleKnown?: boolean;
}

export type KnownVehicleBoardingResult =
  | {
      readonly status: 'BOARDED';
      readonly departureMs: number;
      readonly misses: 0 | 1 | 2;
      readonly nextVehicleUnknown: false;
    }
  | {
      readonly status: 'LATE';
      readonly misses: number;
      readonly nextVehicleUnknown: true;
    };

/**
 * Spec 8.3 dated-vehicle boarding cutoff rule:
 * - Effective cutoff extended ONLY by a confirmed current hold.
 * - First miss -> +headway; second miss -> +2*headway;
 *   third miss or headway unknown -> LATE, flagged "next vehicle unknown".
 */
export function boardWithKnownVehicle(
  readyMs: number,
  boardingCutoffMs: number,
  confirmedHoldUntilMs: number | undefined,
  headwayMin: number | undefined,
  scheduledDepartureMs?: number,
): KnownVehicleBoardingResult {
  const effectiveCutoff =
    confirmedHoldUntilMs !== undefined && confirmedHoldUntilMs > boardingCutoffMs
      ? confirmedHoldUntilMs
      : boardingCutoffMs;
  const baseDeparture =
    scheduledDepartureMs !== undefined && scheduledDepartureMs > effectiveCutoff
      ? scheduledDepartureMs
      : effectiveCutoff;

  if (readyMs <= effectiveCutoff) {
    return {
      status: 'BOARDED',
      departureMs: baseDeparture,
      misses: 0,
      nextVehicleUnknown: false,
    };
  }

  if (headwayMin === undefined || !Number.isFinite(headwayMin) || headwayMin <= 0) {
    return {
      status: 'LATE',
      misses: 1,
      nextVehicleUnknown: true,
    };
  }

  const next1 = baseDeparture + minutesToMs(headwayMin);
  if (readyMs <= next1) {
    return {
      status: 'BOARDED',
      departureMs: next1,
      misses: 1,
      nextVehicleUnknown: false,
    };
  }

  const next2 = baseDeparture + minutesToMs(2 * headwayMin);
  if (readyMs <= next2) {
    return {
      status: 'BOARDED',
      departureMs: next2,
      misses: 2,
      nextVehicleUnknown: false,
    };
  }

  return {
    status: 'LATE',
    misses: 3,
    nextVehicleUnknown: true,
  };
}

/**
 * Spec 8.3 conditional remaining time for the current leg:
 *   u' = F(e) + u * (1 - F(e)); T = F^-1(u'); remaining = max(T - e, 0);
 *   if F(e) = 1 then remaining = 1 min.
 */
function conditionalRemainingMin(tri: Triangle, elapsedMin: number, u: number): number {
  if (elapsedMin <= 0) {
    return triangularInv(u, tri.low, tri.mode, tri.high);
  }
  const fe = triangularCdf(elapsedMin, tri.low, tri.mode, tri.high);
  if (fe >= 1) return 1;
  const uPrime = Math.min(1, Math.max(0, fe + u * (1 - fe)));
  const total = triangularInv(uPrime, tri.low, tri.mode, tri.high);
  return Math.max(total - elapsedMin, 0);
}

export interface DetailedJourneyResult extends JourneyOnTimeResult {
  readonly H: number;
  readonly U: number;
  readonly N: number;
  readonly meanSuccessArrivalMs?: number;
}

export function simulateJourneyDetailed(
  state: JourneyState,
  trials = DEFAULT_TRACKER_TRIALS,
): DetailedJourneyResult {
  if (!Number.isInteger(trials) || trials < 1) {
    throw new RangeError(`trials must be a positive integer, got ${trials}`);
  }
  if (!Number.isFinite(state.w) || state.w < 0 || state.w > 0.5) {
    throw new RangeError(`weather factor w must be in [0, 0.5], got ${state.w}`);
  }
  if (!Number.isFinite(state.campusBufferMin) || state.campusBufferMin < 0) {
    throw new RangeError(`campusBufferMin must be >= 0, got ${state.campusBufferMin}`);
  }
  for (const t of state.transfers) {
    assertValidTriangle(t.minMin, t.typMin, t.maxMin);
  }

  const cutoffMs = state.targetMs - minutesToMs(state.campusBufferMin);
  const legs = state.legs;

  if (state.currentLegIndex >= legs.length) {
    const ok = state.nowMs <= cutoffMs;
    return {
      p: ok ? 1 : 0,
      lowerBound: ok ? 1 : 0,
      H: ok ? trials : 0,
      U: 0,
      N: trials,
      meanSuccessArrivalMs: ok ? Math.round(state.nowMs) : undefined,
    };
  }

  const ttByLeg = new Map<string, DatedDepartures[]>();
  for (const tt of state.timetables) {
    const arr = ttByLeg.get(tt.legId);
    if (arr) arr.push(tt);
    else ttByLeg.set(tt.legId, [tt]);
  }
  const mergedTt = new Map<string, ReturnType<typeof mergeTimetables>>();
  for (const [legId, list] of ttByLeg) {
    mergedTt.set(legId, mergeTimetables(list));
  }

  const transferMap = new Map<string, Transfer>();
  for (const t of state.transfers) {
    transferMap.set(`${t.fromLegId}->${t.toLegId}`, t);
  }

  const commonKey = deriveStreamKey(MODEL_VERSION, state.seed, '_common', 'common');
  const legDurationKeys = new Map(
    legs.map((l) => [l.legId, deriveStreamKey(MODEL_VERSION, state.seed, l.legId, 'duration')]),
  );
  const legDelayKeys = new Map(
    legs.map((l) => [l.legId, deriveStreamKey(MODEL_VERSION, state.seed, l.legId, 'delay')]),
  );
  const legWaitKeys = new Map(
    legs.map((l) => [l.legId, deriveStreamKey(MODEL_VERSION, state.seed, l.legId, 'wait')]),
  );
  const transferKeys = new Map(
    state.transfers.map((t) => [
      `${t.fromLegId}->${t.toLegId}`,
      deriveStreamKey(MODEL_VERSION, state.seed, `${t.fromLegId}->${t.toLegId}`, 'transfer'),
    ]),
  );

  let H = 0;
  let U = 0;
  let sumSuccessArrivalMs = 0;
  const elapsed0 = Math.max(0, state.elapsedOnCurrentLegMin);

  for (let i = 0; i < trials; i++) {
    const zc = drawStandardNormal(commonKey, i);
    const fogG = fogFactorG(zc);
    let cursor = state.nowMs;
    let status: 'OK' | 'LATE' | 'UNKNOWN' = 'OK';

    for (let k = Math.max(0, state.currentLegIndex); k < legs.length; k++) {
      const leg = legs[k];
      const isCurrent = k === state.currentLegIndex;
      const e = isCurrent ? elapsed0 : 0;

      if (k > state.currentLegIndex) {
        const prev = legs[k - 1];
        const tr = transferMap.get(`${prev.legId}->${leg.legId}`);
        if (tr) {
          const tKey = transferKeys.get(`${prev.legId}->${leg.legId}`)!;
          const x =
            tr.minMin === tr.maxMin
              ? tr.minMin
              : triangularInv(drawUniform(tKey, i), tr.minMin, tr.typMin, tr.maxMin);
          cursor += minutesToMs(x);
        }
      }

      const track = state.trackByLegId[leg.legId] as
        | { live?: LiveTrackExtended; manual?: ManualTrackMap }
        | undefined;
      const eff = selectEffectiveObservation(track?.live, track?.manual);
      const timetable = mergedTt.get(leg.legId) ?? null;

      const alreadyBoarded =
        isCurrent &&
        (elapsed0 > 0 ||
          state.progress.live?.legId === leg.legId ||
          state.progress.manual?.legId === leg.legId);

      // Handle boarding for timetabled / known-vehicle legs when not yet boarded
      const boardIfNeeded = (): { ok: boolean; boardedDepMs?: number; boardedIdx?: number } => {
        if (alreadyBoarded) return { ok: true };
        const liveExt = track?.live;
        if (liveExt?.vehicleKnown && liveExt.boardingCutoffMs !== undefined) {
          const kb = boardWithKnownVehicle(
            cursor,
            liveExt.boardingCutoffMs,
            liveExt.confirmedHoldUntilMs,
            liveExt.headwayMin ?? leg.headwayMin,
            liveExt.scheduledDepartureMs,
          );
          if (kb.status === 'LATE') {
            status = 'LATE';
            return { ok: false };
          }
          return { ok: true, boardedDepMs: kb.departureMs };
        }
        if (timetable) {
          const b = boardTimetable(cursor, cutoffMs, timetable);
          if (b.status !== 'BOARDED') {
            status = b.status;
            return { ok: false };
          }
          return { ok: true, boardedDepMs: b.departureMs, boardedIdx: b.index };
        }
        return { ok: true };
      };

      if (leg.source === 'walk') {
        if (leg.scheduledDurationMin === undefined) {
          status = 'UNKNOWN';
          break;
        }
        const rem =
          e > 0
            ? e >= leg.scheduledDurationMin
              ? 1
              : leg.scheduledDurationMin - e
            : leg.scheduledDurationMin;
        cursor += minutesToMs(rem);
      } else if (leg.source === 'road_drive') {
        if (leg.ephemeralM === undefined || leg.ephemeralMaxM === undefined) {
          status = 'UNKNOWN';
          break;
        }
        const baseTri = roadLegTriangle(leg.ephemeralM, leg.ephemeralMaxM, legDriveFactor(leg));
        const scaledTri: Triangle = {
          low: baseTri.low * (1 + state.w),
          mode: baseTri.mode * (1 + state.w),
          high: baseTri.high * (1 + state.w),
        };
        const u =
          scaledTri.high === scaledTri.low
            ? 0.5
            : normalCdf(copulaZ(zc, drawStandardNormal(legDurationKeys.get(leg.legId)!, i)));
        cursor += minutesToMs(conditionalRemainingMin(scaledTri, e, u));
      } else if (leg.source === 'gtfs_bus') {
        const ageMin =
          eff.kind === 'live'
            ? Math.max(0, (state.nowMs - eff.live.observedAtMs) / MINUTE_MS)
            : eff.kind === 'manual'
              ? Math.max(0, (state.nowMs - eff.manual.eventTimeMs) / MINUTE_MS)
              : 0;

        // Observation on bus replaces the basis (8.2; NOT scaled by 1+w)
        if (eff.kind === 'live' && eff.live.liveEtaMin !== undefined) {
          const tri = observedBusEtaTriangle(eff.live.liveEtaMin, eff.live.source, eff.live.freshness, ageMin);
          const dur = triangularInv(drawUniform(legDurationKeys.get(leg.legId)!, i), tri.low, tri.mode, tri.high);
          cursor += minutesToMs(dur);
          continue;
        }
        if (eff.kind === 'manual' && eff.manual.reportedLateMin !== undefined && leg.scheduledDurationMin !== undefined) {
          const eta = Math.max(0, leg.scheduledDurationMin - e) + eff.manual.reportedLateMin;
          const tri = observedBusEtaTriangle(eta, 'manual', 'fresh', ageMin);
          const dur = triangularInv(drawUniform(legDurationKeys.get(leg.legId)!, i), tri.low, tri.mode, tri.high);
          cursor += minutesToMs(dur);
          continue;
        }

        const br = boardIfNeeded();
        if (!br.ok) break;
        const depAnchor = br.boardedDepMs ?? cursor;

        const schedMin =
          br.boardedIdx !== undefined && timetable?.arrivalsMs
            ? (timetable.arrivalsMs[br.boardedIdx] - timetable.departuresMs[br.boardedIdx]) / MINUTE_MS
            : leg.scheduledDurationMin;
        if (schedMin === undefined) {
          status = 'UNKNOWN';
          break;
        }
        const baseTri = gtfsBusTriangle(schedMin);
        const scaledTri: Triangle = {
          low: baseTri.low * (1 + state.w),
          mode: baseTri.mode * (1 + state.w),
          high: baseTri.high * (1 + state.w),
        };
        const u =
          scaledTri.high === scaledTri.low
            ? 0.5
            : normalCdf(copulaZ(zc, drawStandardNormal(legDurationKeys.get(leg.legId)!, i)));
        cursor = depAnchor + minutesToMs(conditionalRemainingMin(scaledTri, alreadyBoarded ? e : 0, u));
      } else if (leg.source === 'live_eta_bus') {
        const effEta = eff.kind === 'live' && eff.live.liveEtaMin !== undefined ? eff.live.liveEtaMin : leg.liveEtaMin;
        if (effEta === undefined) {
          status = 'UNKNOWN';
          break;
        }
        const ageMin =
          eff.kind === 'live'
            ? Math.max(0, (state.nowMs - eff.live.observedAtMs) / MINUTE_MS)
            : eff.kind === 'manual'
              ? Math.max(0, (state.nowMs - eff.manual.eventTimeMs) / MINUTE_MS)
              : 0;
        const tri =
          eff.kind === 'live'
            ? observedBusEtaTriangle(effEta, eff.live.source, eff.live.freshness, ageMin)
            : liveEtaBusTriangle(effEta);
        const dur = triangularInv(drawUniform(legDurationKeys.get(leg.legId)!, i), tri.low, tri.mode, tri.high);
        cursor += minutesToMs(dur);
      } else if (leg.source === 'metro' || leg.source === 'train') {
        if (leg.scheduledDurationMin === undefined) {
          status = 'UNKNOWN';
          break;
        }

        const br = boardIfNeeded();
        if (!br.ok) break;
        let depAnchor = br.boardedDepMs ?? cursor;

        if (!alreadyBoarded && !timetable && !track?.live?.vehicleKnown) {
          if (leg.headwayMin !== undefined && leg.operatingWindowMs) {
            const [ws, we] = leg.operatingWindowMs;
            if (cursor < ws || cursor > we) {
              status = 'UNKNOWN';
              break;
            }
            depAnchor = cursor + minutesToMs(drawUniform(legWaitKeys.get(leg.legId)!, i) * leg.headwayMin);
          } else if (leg.headwayMin !== undefined) {
            status = 'UNKNOWN';
            break;
          }
        }

        const remRunMin =
          alreadyBoarded && e > 0
            ? e >= leg.scheduledDurationMin
              ? 1
              : leg.scheduledDurationMin - e
            : leg.scheduledDurationMin;

        const delayTri = railDelayTriangle(leg.source, leg.delayTypMin, leg.delayMaxMin);
        const uDelay = drawUniform(legDelayKeys.get(leg.legId)!, i);
        const priorDelayMin =
          fogG * (delayTri.high === delayTri.low ? delayTri.low : triangularInv(uDelay, delayTri.low, delayTri.mode, delayTri.high));

        let delayMin = priorDelayMin;
        if (eff.kind === 'live') {
          const ageMin = Math.max(0, (state.nowMs - eff.live.observedAtMs) / MINUTE_MS);
          const statBeyondDwell = eff.live.inScheduledDwell ? 0 : (eff.live.stationaryMin ?? 0);
          const ruleRes = evaluateStatusRule({
            freshness: eff.live.freshness,
            movement: eff.live.movement,
            schedule: eff.live.schedule,
            mode: leg.mode,
            inScheduledDwell: Boolean(eff.live.inScheduledDwell),
            stationaryBeyondDwellMin: statBeyondDwell,
          });
          delayMin = sampleRailDelayMin({
            source: eff.live.source,
            reportedLateMin: eff.live.reportedLateMin ?? 0,
            stationaryBeyondDwellMin: statBeyondDwell,
            ageMin,
            statusRule: ruleRes.rule,
            uExp: uDelay,
            priorDrawMin: priorDelayMin,
          });
        } else if (eff.kind === 'manual') {
          const ageMin = Math.max(0, (state.nowMs - eff.manual.eventTimeMs) / MINUTE_MS);
          const statBeyondDwell = eff.manual.stationaryMin ?? 0;
          delayMin = sampleRailDelayMin({
            source: 'manual',
            reportedLateMin: eff.manual.reportedLateMin ?? 0,
            stationaryBeyondDwellMin: statBeyondDwell,
            ageMin,
            statusRule: statBeyondDwell > 0 ? 5 : 9,
            uExp: uDelay,
            priorDrawMin: priorDelayMin,
          });
        }

        cursor = depAnchor + minutesToMs(remRunMin + delayMin);
      } else if (leg.source === 'headway_only') {
        if (
          leg.headwayMin === undefined ||
          leg.scheduledDurationMin === undefined ||
          leg.operatingWindowMs === undefined
        ) {
          status = 'UNKNOWN';
          break;
        }
        if (!alreadyBoarded) {
          const [ws, we] = leg.operatingWindowMs;
          if (cursor < ws || cursor > we) {
            status = 'UNKNOWN';
            break;
          }
          cursor += minutesToMs(drawUniform(legWaitKeys.get(leg.legId)!, i) * leg.headwayMin);
        }
        const remRun =
          alreadyBoarded && e > 0
            ? e >= leg.scheduledDurationMin
              ? 1
              : leg.scheduledDurationMin - e
            : leg.scheduledDurationMin;
        cursor += minutesToMs(remRun);
      }
    }

    if (status === 'UNKNOWN') {
      U++;
    } else if (status === 'OK' && cursor <= cutoffMs) {
      H++;
      sumSuccessArrivalMs += cursor;
    }
  }

  const lowerBound = H / trials;
  const upperBound = (H + U) / trials;
  return {
    p: lowerBound,
    lowerBound,
    band: U > 0 ? [lowerBound, upperBound] : undefined,
    H,
    U,
    N: trials,
    meanSuccessArrivalMs: H > 0 ? Math.round(sumSuccessArrivalMs / H) : undefined,
  };
}

/**
 * Frozen contract signature (docs/CONTRACT.md section 2).
 * Uses trial indices 0..trials-1 of state.seed (default 2000 trials = prefix of planner's 5000).
 */
export function journeyOnTime(
  state: JourneyState,
  trials = DEFAULT_TRACKER_TRIALS,
): JourneyOnTimeResult {
  const res = simulateJourneyDetailed(state, trials);
  return res.band ? { p: res.p, lowerBound: res.lowerBound, band: res.band } : { p: res.p, lowerBound: res.lowerBound };
}

/**
 * Spec 8.3 labels, compared strictly UNROUNDED:
 *   < 60% -> 'At risk'
 *   60% to < 80% -> 'Tight'
 *   >= 80% -> 'On track'
 */
export function classifyBandLabel(pUnrounded: number): ProbabilityBandLabel {
  if (pUnrounded < 0.6) return 'At risk';
  if (pUnrounded < 0.8) return 'Tight';
  return 'On track';
}

export interface AlertLatchState {
  readonly riskLatched: boolean;
  readonly episode: number;
  readonly alertOrdinal: number;
  readonly lastAlertP?: number;
  readonly lastAlertAtMs?: number;
}

export interface AlertLatchTransition {
  readonly next: AlertLatchState;
  readonly emitAlert: boolean;
}

/**
 * Spec 8.3 alert latch state machine:
 * - Suppressed (bandOnly) estimate cannot start an episode or consume the first alert.
 * - Latch on first risk (< 60%).
 * - Re-alert only if still < 60% AND down at least 15 points from lastAlertP.
 * - Clear strictly above 70%.
 */
export function updateAlertLatch(
  prev: AlertLatchState,
  pUnrounded: number,
  suppressedBandOnly: boolean,
  nowMs: number,
): AlertLatchTransition {
  if (suppressedBandOnly) {
    return { next: prev, emitAlert: false };
  }

  if (!prev.riskLatched) {
    if (pUnrounded < 0.6) {
      return {
        emitAlert: true,
        next: {
          riskLatched: true,
          episode: prev.episode + 1,
          alertOrdinal: 1,
          lastAlertP: pUnrounded,
          lastAlertAtMs: nowMs,
        },
      };
    }
    return { next: prev, emitAlert: false };
  }

  // Already latched:
  if (pUnrounded > 0.7) {
    return {
      emitAlert: false,
      next: {
        riskLatched: false,
        episode: prev.episode,
        alertOrdinal: prev.alertOrdinal,
        lastAlertP: undefined,
        lastAlertAtMs: prev.lastAlertAtMs,
      },
    };
  }

  if (
    pUnrounded < 0.6 &&
    prev.lastAlertP !== undefined &&
    prev.lastAlertP - pUnrounded >= 0.15 - EPS
  ) {
    return {
      emitAlert: true,
      next: {
        riskLatched: true,
        episode: prev.episode,
        alertOrdinal: prev.alertOrdinal + 1,
        lastAlertP: pUnrounded,
        lastAlertAtMs: nowMs,
      },
    };
  }

  return { next: prev, emitAlert: false };
}

export type DominantSource = ObservationSource | 'schedule_only';

/**
 * Spec 8.3 display rule:
 * Band only when dominant source is schedule_only, assumed progress, stale manual report, or Lost feed.
 * Otherwise percentage rounded to nearest 5.
 */
export function formatJourneyDisplay(
  pUnrounded: number,
  dominantSource: DominantSource,
  assumedProgress: boolean,
  staleOrLost: boolean,
): { band: ProbabilityBandLabel; bandOnly: boolean; pRounded5: number | null } {
  const band = classifyBandLabel(pUnrounded);
  const bandOnly =
    dominantSource === 'schedule_only' ||
    dominantSource === 'cached' ||
    dominantSource === 'scheduled' ||
    assumedProgress ||
    staleOrLost;
  return {
    band,
    bandOnly,
    pRounded5: bandOnly ? null : Math.round(pUnrounded * 20) * 5,
  };
}

/**
 * Spec 8.5 push eligibility: only when dominant source is live feed or fresh manual report.
 */
export function canSendPushAlert(dominantSource: DominantSource, staleOrLost: boolean): boolean {
  if (staleOrLost) return false;
  return (
    dominantSource === 'official_live' ||
    dominantSource === 'app_live' ||
    dominantSource === 'manual'
  );
}
