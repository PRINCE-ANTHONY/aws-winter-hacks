import type { LegDef } from '@winterwise/contracts';
import { minutesToMs } from './distributions';

export interface AssumedProgressResult {
  readonly legIndex: number | null;
  readonly legId: string | null;
  readonly elapsedMin: number;
  readonly source: 'assumed' | 'unknown';
  readonly bandOnly: true;
  readonly allowPush: false;
  readonly progressUnknown: boolean;
  readonly needsCorrection: boolean;
  readonly suppressProbabilityAndSwitches: boolean;
  readonly reason?: string;
}

/**
 * Spec 8.4: Progress defaults to assumed from the plan timeline (shifted by observed delays).
 * Assumed progress always yields band-only output and no push alert.
 */
export function resolveAssumedProgress(
  nowMs: number,
  startDepartureMs: number,
  legs: readonly LegDef[],
  delayOffsetsMinByLegId: Readonly<Record<string, number>> = {},
): AssumedProgressResult {
  if (legs.length === 0) {
    return {
      legIndex: null,
      legId: null,
      elapsedMin: 0,
      source: 'unknown',
      bandOnly: true,
      allowPush: false,
      progressUnknown: true,
      needsCorrection: true,
      suppressProbabilityAndSwitches: true,
      reason: 'Progress unknown: plan timeline is missing.',
    };
  }

  let cursor = startDepartureMs;
  const windows: Array<{ legIndex: number; legId: string; startMs: number; endMs: number }> = [];

  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    const baseMin = leg.scheduledDurationMin ?? leg.liveEtaMin ?? leg.ephemeralM;
    if (baseMin === undefined || !Number.isFinite(baseMin) || baseMin < 0) {
      return {
        legIndex: null,
        legId: null,
        elapsedMin: 0,
        source: 'unknown',
        bandOnly: true,
        allowPush: false,
        progressUnknown: true,
        needsCorrection: true,
        suppressProbabilityAndSwitches: true,
        reason: 'Progress unknown: leg duration missing from plan timeline.',
      };
    }
    const shiftMin = delayOffsetsMinByLegId[leg.legId] ?? 0;
    const startMs = leg.scheduledStartMs !== undefined ? leg.scheduledStartMs + minutesToMs(shiftMin) : cursor;
    const endMs =
      leg.scheduledEndMs !== undefined
        ? leg.scheduledEndMs + minutesToMs(shiftMin)
        : startMs + minutesToMs(baseMin + Math.max(0, shiftMin));
    windows.push({ legIndex: i, legId: leg.legId, startMs, endMs });
    cursor = endMs;
  }

  // Check overlapping windows
  for (let i = 1; i < windows.length; i++) {
    if (windows[i].startMs < windows[i - 1].endMs) {
      return {
        legIndex: null,
        legId: null,
        elapsedMin: 0,
        source: 'assumed',
        bandOnly: true,
        allowPush: false,
        progressUnknown: false,
        needsCorrection: true,
        suppressProbabilityAndSwitches: true,
        reason: 'Timeline intervals overlap; confirm current leg.',
      };
    }
  }

  const matched = windows.find((w) => nowMs >= w.startMs && nowMs < w.endMs);
  if (!matched) {
    return {
      legIndex: null,
      legId: null,
      elapsedMin: 0,
      source: 'assumed',
      bandOnly: true,
      allowPush: false,
      progressUnknown: false,
      needsCorrection: true,
      suppressProbabilityAndSwitches: true,
      reason:
        nowMs < windows[0].startMs
          ? 'Before planned departure; confirm when you leave.'
          : 'Arrival time passed without confirmation; confirm progress.',
    };
  }

  return {
    legIndex: matched.legIndex,
    legId: matched.legId,
    elapsedMin: (nowMs - matched.startMs) / 60_000,
    source: 'assumed',
    bandOnly: true,
    allowPush: false,
    progressUnknown: false,
    needsCorrection: false,
    suppressProbabilityAndSwitches: false,
  };
}
