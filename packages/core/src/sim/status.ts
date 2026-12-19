import type {
  Freshness,
  LegMode,
  LiveTrackMap,
  ManualTrackMap,
  Movement,
  ScheduleState,
} from '@winterwise/contracts';

// Spec 8.1 defaults (user-configurable ranges: T1 in 5..10, T2 in 15..20)
export const DEFAULT_T1_STALE_MIN = 7;
export const DEFAULT_T2_LOST_MIN = 17;

export const STATIONARY_THRESHOLDS: Readonly<Record<'bus' | 'train' | 'metro', readonly [number, number]>> = {
  bus: [10, 20],
  train: [5, 15],
  metro: [3, 10],
};

export interface StatusRuleInput {
  readonly freshness: Freshness;
  readonly movement: Movement;
  readonly schedule: ScheduleState;
  readonly mode: LegMode;
  readonly inScheduledDwell: boolean;
  readonly stationaryBeyondDwellMin: number;
  readonly stationaryThresholds?: readonly [number, number];
}

export interface StatusRuleResult {
  readonly rule: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
  readonly status: string;
  readonly action: string;
  readonly proposeFallback: boolean;
  readonly bumpDelay: boolean;
  readonly alert: boolean;
}

/**
 * Classifies live feed freshness against T1 (stale) and T2 (lost).
 * Rejects implausible future timestamps (spec 8.1).
 */
export function classifyFreshness(
  nowMs: number,
  lastConfirmedAtMs: number,
  t1Min = DEFAULT_T1_STALE_MIN,
  t2Min = DEFAULT_T2_LOST_MIN,
): Freshness {
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastConfirmedAtMs)) {
    throw new RangeError('Timestamps must be finite');
  }
  if (lastConfirmedAtMs > nowMs) {
    throw new RangeError(`Implausible future observation timestamp: ${lastConfirmedAtMs} > ${nowMs}`);
  }
  const ageMin = (nowMs - lastConfirmedAtMs) / 60_000;
  if (ageMin >= t2Min) return 'lost';
  if (ageMin >= t1Min) return 'stale';
  return 'fresh';
}

/**
 * Spec 8.1: Scheduled dwell is true strictly from arrival at a stop until its scheduled departure time.
 */
export function isInScheduledDwell(
  nowMs: number,
  arrivalAtStopMs: number | undefined,
  scheduledDepartureMs: number | undefined,
): boolean {
  if (arrivalAtStopMs === undefined || scheduledDepartureMs === undefined) return false;
  return nowMs >= arrivalAtStopMs && nowMs < scheduledDepartureMs;
}

/**
 * Spec 8.1: Stationary time is counted from max(stationaryStart, scheduledDeparture),
 * so dwell minutes never count as delay.
 */
export function computeStationaryBeyondDwellMin(
  nowMs: number,
  stationaryStartMs: number | undefined,
  scheduledDepartureMs?: number,
): number {
  if (stationaryStartMs === undefined) return 0;
  const effectiveStartMs =
    scheduledDepartureMs !== undefined ? Math.max(stationaryStartMs, scheduledDepartureMs) : stationaryStartMs;
  if (nowMs <= effectiveStartMs) return 0;
  return (nowMs - effectiveStartMs) / 60_000;
}

function getThresholds(mode: LegMode, override?: readonly [number, number]): readonly [number, number] {
  if (override) return override;
  if (mode === 'metro') return STATIONARY_THRESHOLDS.metro;
  if (mode === 'train') return STATIONARY_THRESHOLDS.train;
  return STATIONARY_THRESHOLDS.bus;
}

/**
 * Spec 8.1: 10-rule status table (first match wins).
 * Every one of the 27 (freshness x movement x schedule) combinations maps to exactly one rule.
 */
export function evaluateStatusRule(input: StatusRuleInput): StatusRuleResult {
  const { freshness, movement, schedule, mode, inScheduledDwell, stationaryBeyondDwellMin } = input;

  // Rule 1: Feed Lost (any movement, any schedule, INCLUDING Lost + Stationary + scheduled dwell)
  if (freshness === 'lost') {
    return {
      rule: 1,
      status: 'Tracking unavailable',
      action: 'Propose next best option. Lost is about the feed, not proof the vehicle stopped.',
      proposeFallback: true,
      bumpDelay: false,
      alert: true,
    };
  }

  // Rule 2: Feed Stale (any movement, any schedule)
  if (freshness === 'stale') {
    return {
      rule: 2,
      status: 'Data not live',
      action: 'Estimate held, uncertainty grows with age.',
      proposeFallback: false,
      bumpDelay: false,
      alert: false,
    };
  }

  // Fresh feed branches:
  if (movement === 'stationary') {
    // Rule 3: Fresh, Stationary, scheduled dwell
    if (inScheduledDwell) {
      return {
        rule: 3,
        status: 'Waiting at stop',
        action: 'No alert.',
        proposeFallback: false,
        bumpDelay: false,
        alert: false,
      };
    }

    const [s1, s2] = getThresholds(mode, input.stationaryThresholds);
    // Rule 4: Fresh, Stationary, no dwell, time < S1
    if (stationaryBeyondDwellMin < s1) {
      return {
        rule: 4,
        status: 'Live, momentarily stopped',
        action: 'No alert.',
        proposeFallback: false,
        bumpDelay: false,
        alert: false,
      };
    }
    // Rule 5: Fresh, Stationary, no dwell, S1 <= time < S2
    if (stationaryBeyondDwellMin < s2) {
      return {
        rule: 5,
        status: 'Not moving, possible delay',
        action: 'Stationary minutes feed the delay estimate.',
        proposeFallback: false,
        bumpDelay: true,
        alert: true,
      };
    }
    // Rule 6: Fresh, Stationary, no dwell, time >= S2
    return {
      rule: 6,
      status: 'Not moving',
      action: 'Propose fallback.',
      proposeFallback: true,
      bumpDelay: true,
      alert: true,
    };
  }

  if (movement === 'moving') {
    // Rule 7: Fresh, Moving, Delayed
    if (schedule === 'delayed') {
      return {
        rule: 7,
        status: 'Moving but delayed',
        action: 'Update arrival estimate.',
        proposeFallback: false,
        bumpDelay: false,
        alert: false,
      };
    }
    // Rule 8: Fresh, Moving, On time or Unknown
    return {
      rule: 8,
      status: schedule === 'on_time' ? 'On track' : 'On track (schedule unknown)',
      action: 'Continue tracking.',
      proposeFallback: false,
      bumpDelay: false,
      alert: false,
    };
  }

  // Movement unknown:
  // Rule 9: Fresh, Movement Unknown, Delayed
  if (schedule === 'delayed') {
    return {
      rule: 9,
      status: 'Delayed, position unknown',
      action: 'Update arrival estimate.',
      proposeFallback: false,
      bumpDelay: false,
      alert: false,
    };
  }
  // Rule 10: Fresh, Movement Unknown, On time or Unknown
  return {
    rule: 10,
    status: 'Live, position unknown',
    action: 'Continue tracking.',
    proposeFallback: false,
    bumpDelay: false,
    alert: false,
  };
}

export type EffectiveObservation =
  | { readonly kind: 'live'; readonly live: LiveTrackMap; readonly liveClockMs: number }
  | { readonly kind: 'manual'; readonly manual: ManualTrackMap; readonly liveClockMs: number | null }
  | { readonly kind: 'none'; readonly liveClockMs: null };

/**
 * Spec 8.1 precedence: newer live > newer manual > cached > scheduled.
 * Manual reports NEVER reset the live clock (`liveClockMs`).
 */
export function selectEffectiveObservation(
  live: LiveTrackMap | undefined,
  manual: ManualTrackMap | undefined,
): EffectiveObservation {
  if (!live && !manual) {
    return { kind: 'none', liveClockMs: null };
  }
  if (live && !manual) {
    const isRealLive = live.source === 'official_live' || live.source === 'app_live';
    return { kind: 'live', live, liveClockMs: isRealLive ? live.observedAtMs : live.observedAtMs };
  }
  if (!live && manual) {
    return { kind: 'manual', manual, liveClockMs: null };
  }

  const l = live as LiveTrackMap;
  const m = manual as ManualTrackMap;
  const liveIsPrimarySource = l.source === 'official_live' || l.source === 'app_live';

  // Fresh/real manual beats cached or scheduled when manual is newer or live is non-live cache/schedule
  if (!liveIsPrimarySource && m.eventTimeMs >= l.observedAtMs) {
    return { kind: 'manual', manual: m, liveClockMs: l.observedAtMs };
  }
  if (liveIsPrimarySource && l.observedAtMs >= m.eventTimeMs) {
    return { kind: 'live', live: l, liveClockMs: l.observedAtMs };
  }
  return { kind: 'manual', manual: m, liveClockMs: l.observedAtMs };
}
