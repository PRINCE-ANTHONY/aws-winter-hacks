import type {
  DhoopResult,
  HelperSlot,
  HourlyWeather,
  ModuleProps,
  Plan,
  Terrace,
  Trip,
} from '@winterwise/contracts';
import { DHOOP_SHORTCUT_MAX_DIAG_METERS, dhoopShiftPlan } from '@winterwise/core';
import {
  formatClockTime,
  formatEffectiveSunHours,
  LOCAL_ESTIMATE_LABEL,
  MIN_TOUCH_TARGET_PX,
  renderSafeSectionHtml,
  type ModuleViewDescriptor,
} from '../shared';

export interface DhoopWindowResolution {
  startMs: number | null;
  endMs: number | null;
  isSuggestionOnly: boolean;
}

/**
 * Resolve drying window from trip + plan (spec §6.5 & §10.3).
 * Duplicated trips with no fresh choice show suggestedWindowMs as an editable
 * suggestion and suppress move advice until a fresh choice exists.
 */
export function dhoopWindowFromTrip(
  trip: Trip,
  plan?: Plan,
  options?: { suggestedWindowMs?: [number, number] },
): DhoopWindowResolution {
  if (plan?.chosenDepartureMs !== undefined && trip.expectedReturnMs !== undefined) {
    return {
      startMs: plan.chosenDepartureMs,
      endMs: trip.expectedReturnMs,
      isSuggestionOnly: false,
    };
  }
  if (options?.suggestedWindowMs) {
    return {
      startMs: options.suggestedWindowMs[0],
      endMs: options.suggestedWindowMs[1],
      isSuggestionOnly: true,
    };
  }
  return { startMs: null, endMs: trip.expectedReturnMs ?? null, isSuggestionOnly: false };
}

export interface DhoopShiftViewInput {
  trip: Trip;
  plan?: Plan;
  terrace: Terrace | null;
  hourly: HourlyWeather[];
  helperSlots: HelperSlot[];
  minMoveGainHours?: number;
  usefulSunThresholdHours?: number;
  suggestedWindowMs?: [number, number];
}

export interface DhoopShiftViewState {
  result: DhoopResult;
  requiresWorker: boolean;
  isEditableSuggestion: boolean;
  effectiveSunHoursLabel: string;
}

export interface DhoopShiftView extends ModuleViewDescriptor<DhoopShiftViewState> {
  result: DhoopResult;
  requiresWorker: boolean;
  isEditableSuggestion: boolean;
}

export function buildDhoopShiftView(input: DhoopShiftViewInput): DhoopShiftView {
  const win = dhoopWindowFromTrip(input.trip, input.plan, {
    suggestedWindowMs: input.suggestedWindowMs,
  });

  const rawResult = dhoopShiftPlan({
    terrace: input.terrace,
    startMs: win.startMs,
    endMs: win.endMs,
    timeZone: input.trip.timeZone,
    hourly: input.hourly,
    helperSlots: input.helperSlots,
    minMoveGainHours: input.minMoveGainHours,
    usefulSunThresholdHours: input.usefulSunThresholdHours,
  });

  // Spec §6.5: duplicated trip without fresh choice gives no move advice until confirmed.
  const result: DhoopResult = win.isSuggestionOnly
    ? {
        ...rawResult,
        move: undefined,
        suggestedWindowMs: input.suggestedWindowMs,
        label: 'editable suggestion only — choose departure before move advice',
      }
    : rawResult;

  const requiresWorker = input.terrace
    ? Math.hypot(input.terrace.widthMeters, input.terrace.depthMeters) > DHOOP_SHORTCUT_MAX_DIAG_METERS
    : false;
  const effectiveSunHoursLabel = formatEffectiveSunHours(result.bestSingleMicroHours);

  const warnings: string[] = [];
  if (result.state === 'rain_avoid') {
    warnings.push(`Rain risk ${result.maxRainProbPct ?? ''}% — do not leave clothes out.`);
  } else if (result.state === 'rain_warn') {
    warnings.push(`Rain warning (${result.maxRainProbPct ?? ''}%).`);
  }
  if (result.label.toLowerCase().includes('fog not captured')) {
    warnings.push('cloud fallback active: fog not captured');
  }
  if (win.isSuggestionOnly) {
    warnings.push('duplicated trip: confirm a fresh departure for move advice');
  }
  if (requiresWorker) {
    warnings.push('large terrace (> 336 m diagonal): runs exhaustive search in Web Worker');
  }

  const metrics = [
    { label: 'State', value: result.state, note: result.label },
    { label: 'Best spot', value: result.bestSingleCellId ?? 'None', note: effectiveSunHoursLabel },
    {
      label: 'Move advice',
      value: result.move
        ? `${result.move.fromCellId} → ${result.move.toCellId} at ${formatClockTime(
            result.move.moveAtMs,
            input.trip.timeZone,
          )}`
        : 'No move recommended',
      note: result.move ? `+${formatEffectiveSunHours(result.move.gainMicroHours)}` : undefined,
    },
    { label: 'Search mode', value: result.usedShortcut ? 'one-step shortcut' : 'exhaustive worker' },
  ];

  const ariaLabel = `DhoopShift drying planner for ${input.trip.name}`;
  const accessibility = {
    role: 'region' as const,
    ariaLabel,
    ariaLive: 'polite' as const,
    mobileTouchTargetPx: MIN_TOUCH_TARGET_PX,
    keyboardHint: 'Use arrow keys to adjust helper slots and Enter to confirm terrace edits.',
  };
  return {
    id: 'dhoopshift',
    title: 'DhoopShift',
    estimateLabel: LOCAL_ESTIMATE_LABEL,
    accessibility,
    metrics,
    warnings,
    result,
    requiresWorker,
    isEditableSuggestion: win.isSuggestionOnly,
    state: {
      result,
      requiresWorker,
      isEditableSuggestion: win.isSuggestionOnly,
      effectiveSunHoursLabel,
    },
    html: renderSafeSectionHtml('DhoopShift', LOCAL_ESTIMATE_LABEL, ariaLabel, metrics, warnings, accessibility),
  };
}

export interface LoadDhoopShiftOptions {
  hourly?: HourlyWeather[];
  helperSlots?: HelperSlot[];
  minMoveGainHours?: number;
  usefulSunThresholdHours?: number;
  suggestedWindowMs?: [number, number];
}

/**
 * Live async loader for DhoopShift (fulfills A REQ-3-to-H, wired to CONTRACT 1.2.0):
 * Reuses props.terraces when supplied (avoiding an extra GET /v1/terrace round-trip),
 * otherwise calls api.listTerraces() and matches trip.terraceId. Uses options.hourly
 * or props.hourly; never fabricates missing hourly weather (returns unknown).
 */
export async function loadDhoopShiftView(
  props: ModuleProps,
  options?: LoadDhoopShiftOptions,
): Promise<DhoopShiftView> {
  let matchedTerrace: Terrace | null = null;
  if (props.trip.terraceId) {
    if (props.terraces) {
      matchedTerrace = props.terraces.find((t) => t.terraceId === props.trip.terraceId) ?? null;
    }
    if (!matchedTerrace) {
      try {
        const list = await props.api.listTerraces();
        matchedTerrace = list.items.find((t) => t.terraceId === props.trip.terraceId) ?? null;
      } catch {
        matchedTerrace = null;
      }
    }
  }
  const hourly = options?.hourly ?? props.hourly ?? [];
  const view = buildDhoopShiftView({
    trip: props.trip,
    plan: props.plan,
    terrace: matchedTerrace,
    hourly,
    helperSlots: options?.helperSlots ?? [],
    minMoveGainHours: options?.minMoveGainHours,
    usefulSunThresholdHours: options?.usefulSunThresholdHours,
    suggestedWindowMs: options?.suggestedWindowMs,
  });
  if (hourly.length === 0) {
    view.warnings.push('hourly weather series missing (supply props.hourly from overview.hourlyWeather)');
  }
  return view;
}

export function DhoopShiftModule(props: ModuleProps): DhoopShiftView {
  const matchedTerrace =
    props.trip.terraceId && props.terraces
      ? (props.terraces.find((t) => t.terraceId === props.trip.terraceId) ?? null)
      : null;
  const hourly = props.hourly ?? [];
  const view = buildDhoopShiftView({
    trip: props.trip,
    plan: props.plan,
    terrace: matchedTerrace,
    hourly,
    helperSlots: [],
  });
  if (props.trip.terraceId && !matchedTerrace) {
    view.warnings.push(`terrace "${props.trip.terraceId}" pending load via loadDhoopShiftView`);
  }
  if (hourly.length === 0) {
    view.warnings.push('hourly weather series missing (supply props.hourly from overview.hourlyWeather)');
  }
  return view;
}
