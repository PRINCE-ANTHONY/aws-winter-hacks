import type {
  ApiClient,
  CandidateResult,
  CommitChoiceResponse,
  DatedDepartures,
  ModuleProps,
  Plan,
  PlanInput,
  PlanResult,
  Trip,
  WeatherSnapshot,
} from '@winterwise/contracts';
import { decide, evaluateCandidates, weatherFactor } from '@winterwise/core';
import {
  formatClockTime,
  formatPercentRounded5,
  LOCAL_ESTIMATE_LABEL,
  MIN_TOUCH_TARGET_PX,
  renderSafeSectionHtml,
  type ModuleViewDescriptor,
} from '../shared';

export const TRAFFIC_MODEL_DRIFT_WARN_MS = 30 * 60_000;

export interface FormattedProbability {
  mode: 'percent' | 'band';
  display: string;
  note?: string;
}

/**
 * Display rules from spec §7.2:
 * - U/N <= 5%: show L rounded to nearest 5% (+ coverage note when U > 0).
 * - U/N > 5%: show ONLY band [L, B] + lower-bound note.
 * - Never use known-only rate H / (N - U) as a decision.
 */
export function formatCandidateProbability(candidate: CandidateResult): FormattedProbability {
  const unknownShare = candidate.N > 0 ? candidate.U / candidate.N : 1;
  if (unknownShare > 0.05) {
    const lowPct = Math.round(Math.max(0, Math.min(1, candidate.L)) * 100);
    const highPct = Math.round(Math.max(0, Math.min(1, candidate.B)) * 100);
    return {
      mode: 'band',
      display: `${lowPct}–${highPct}%`,
      note: 'lower bound, timetable coverage ends before arrival',
    };
  }
  const rounded = formatPercentRounded5(candidate.L);
  if (candidate.U > 0) {
    const uPct = Math.round(unknownShare * 100);
    return {
      mode: 'percent',
      display: rounded,
      note: `includes ${uPct}% of trials beyond timetable coverage, counted as late`,
    };
  }
  return { mode: 'percent', display: rounded };
}

/** Format user-facing outcome message for all 8 FogBudget outcomes (spec §7.2). */
export function formatOutcomeMessage(result: PlanResult, timeZone: string): string {
  switch (result.outcome) {
    case 'EMPTY_WINDOW':
      return 'The arrival deadline has passed.';
    case 'OK': {
      const dep = result.chosenDepartureMs ?? result.leaveBy[String(result.threshold) as '0.5' | '0.8' | '0.95'];
      return dep !== null && dep !== undefined
        ? `Leave by ${formatClockTime(dep, timeZone)} for ${Math.round(result.threshold * 100)}% target.`
        : `Target ${Math.round(result.threshold * 100)}% reachable.`;
    }
    case 'LEAVE_NOW':
      return 'Leave now; no margin available.';
    case 'MARGIN_UNMET': {
      const p95 = result.leaveBy['0.95'];
      return p95 !== null
        ? `Leave by ${formatClockTime(p95, timeZone)} — requested margin is not available.`
        : 'Requested safety margin is not available.';
    }
    case 'NO_DATA':
      return 'Timetable coverage is unavailable for this window (no data).';
    case 'INDETERMINATE': {
      const best = result.candidates.reduce<CandidateResult | null>(
        (acc, c) => (!acc || c.B > acc.B ? c : acc),
        null,
      );
      if (!best) return 'Evidence is insufficient to confirm target.';
      const fmt = formatCandidateProbability(best);
      return `Evidence is insufficient (${fmt.display} at ${formatClockTime(best.departureMs, timeZone)}).`;
    }
    case 'NO_SERVICE':
      return 'No reachable service remains before the cutoff.';
    case 'TARGET_UNMET': {
      const best = result.candidates.reduce<CandidateResult | null>(
        (acc, c) => (!acc || c.L > acc.L ? c : acc),
        null,
      );
      if (!best) return `Cannot reach ${Math.round(result.threshold * 100)}% target in this window.`;
      return `Cannot reach ${Math.round(result.threshold * 100)}%; leaving at ${formatClockTime(
        best.departureMs,
        timeZone,
      )} gives ${Math.round(best.L * 100)}%.`;
    }
  }
}

export interface FogBudgetViewInput {
  trip: Trip;
  plan?: Plan;
  weather: WeatherSnapshot;
  nowMs: number;
  selectedDepartureMs?: number;
  threshold?: 0.5 | 0.8 | 0.95;
  timetables?: DatedDepartures[];
}

export interface FogBudgetViewState {
  planResult: PlanResult;
  selectedCandidate: CandidateResult | null;
  selectedProbability: FormattedProbability | null;
  windowLabel: string;
  resolutionLabel: string;
  outcomeMessage: string;
  trafficModelWarning: string | null;
  wQuality: 'full' | 'partial' | 'none';
}

export interface FogBudgetView extends ModuleViewDescriptor<FogBudgetViewState> {
  trafficModelWarning: string | null;
}

/**
 * Compute FogBudget module view strictly via Z's evaluateCandidates / decide / weatherFactor.
 * Never reimplements planner math.
 */
export function buildFogBudgetView(input: FogBudgetViewInput): FogBudgetView {
  const threshold = input.threshold ?? 0.95;
  const wf = weatherFactor(input.weather.visibilityMetres, input.weather.pm25);
  const planInput: PlanInput = {
    nowMs: input.nowMs,
    targetMs: input.trip.targetMs,
    campusBufferMin: input.trip.campusBufferMin,
    marginMin: input.trip.marginMin,
    legs: input.trip.outboundLegs,
    transfers: input.trip.transfers,
    timetables: input.timetables ?? [],
    w: input.plan ? input.plan.w : wf.w,
    seed: input.plan?.seed ?? `${input.trip.tripId}-${input.trip.inputRevision}`,
    trials: 5000,
  };

  const candidates = evaluateCandidates(planInput);
  const planResult = decide(candidates, planInput, threshold);

  const targetDep = input.selectedDepartureMs ?? input.plan?.chosenDepartureMs ?? planResult.chosenDepartureMs;
  let selectedCandidate: CandidateResult | null = null;
  if (candidates.length > 0 && targetDep !== undefined) {
    selectedCandidate = candidates.reduce((best, cur) =>
      Math.abs(cur.departureMs - targetDep) < Math.abs(best.departureMs - targetDep) ? cur : best,
    );
  } else if (candidates.length > 0) {
    selectedCandidate = candidates[candidates.length - 1];
  }

  const selectedProbability = selectedCandidate ? formatCandidateProbability(selectedCandidate) : null;
  const windowLabel = `${formatClockTime(planResult.windowMs[0], input.trip.timeZone)}–${formatClockTime(
    planResult.windowMs[1],
    input.trip.timeZone,
  )}`;
  const resolutionLabel = '1 min grid + exact boarding boundaries';
  const outcomeMessage = formatOutcomeMessage(planResult, input.trip.timeZone);

  const warnings: string[] = [];
  let trafficModelWarning: string | null = null;
  const fetchTimes = input.plan ? Object.values(input.plan.legFetchTimesMs) : [];
  if (fetchTimes.length > 0 && targetDep !== undefined) {
    const earliestFetch = Math.min(...fetchTimes);
    if (Math.abs(targetDep - earliestFetch) > TRAFFIC_MODEL_DRIFT_WARN_MS) {
      trafficModelWarning = `traffic model is for ${formatClockTime(earliestFetch, input.trip.timeZone)}, recalculate`;
      warnings.push(trafficModelWarning);
    }
  }
  if (wf.quality === 'none') {
    warnings.push('weather-unadjusted (missing visibility and PM2.5)');
  } else if (wf.quality === 'partial') {
    warnings.push('partial weather adjustment');
  }
  if (selectedProbability?.note) {
    warnings.push(selectedProbability.note);
  }

  const metrics = [
    { label: 'Outcome', value: planResult.outcome, note: outcomeMessage },
    { label: 'Window', value: windowLabel, note: resolutionLabel },
    {
      label: 'Selected probability',
      value: selectedProbability ? selectedProbability.display : 'Unavailable',
      note: selectedCandidate ? `at ${formatClockTime(selectedCandidate.departureMs, input.trip.timeZone)}` : undefined,
    },
    { label: 'Weather quality', value: wf.quality },
  ];

  const ariaLabel = `FogBudget departure planner for ${input.trip.name}`;
  const accessibility = {
    role: 'region' as const,
    ariaLabel,
    ariaLive: 'polite' as const,
    mobileTouchTargetPx: MIN_TOUCH_TARGET_PX,
    keyboardHint: 'Use left/right arrows on the departure slider to re-evaluate each candidate.',
  };
  return {
    id: 'fogbudget',
    title: 'FogBudget',
    estimateLabel: LOCAL_ESTIMATE_LABEL,
    accessibility,
    metrics,
    warnings,
    trafficModelWarning,
    state: {
      planResult,
      selectedCandidate,
      selectedProbability,
      windowLabel,
      resolutionLabel,
      outcomeMessage,
      trafficModelWarning,
      wQuality: wf.quality,
    },
    html: renderSafeSectionHtml('FogBudget', LOCAL_ESTIMATE_LABEL, ariaLabel, metrics, warnings, accessibility),
  };
}

export async function commitFogBudgetChoice(
  api: ApiClient,
  trip: Trip,
  choice: {
    clientMutationId: string;
    chosenDepartureMs: number;
    manualChoice?: boolean;
    signedScenario?: string;
  },
): Promise<CommitChoiceResponse> {
  return api.commitChoice(trip.tripId, {
    clientMutationId: choice.clientMutationId,
    expectedInputRevision: trip.inputRevision,
    expectedPlanRevision: trip.planRevision,
    chosenDepartureMs: choice.chosenDepartureMs,
    manualChoice: choice.manualChoice ?? false,
    signedScenario: choice.signedScenario,
    expectedReturnMs: trip.expectedReturnMs,
  });
}

export function FogBudgetModule(props: ModuleProps): FogBudgetView {
  return buildFogBudgetView({
    trip: props.trip,
    plan: props.plan,
    weather: props.weather,
    nowMs: props.now(),
  });
}
