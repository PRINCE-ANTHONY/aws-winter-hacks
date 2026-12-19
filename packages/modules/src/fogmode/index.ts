import type {
  AlternativeOption,
  ApiClient,
  FogModeStatusResponse,
  ModuleProps,
  MutationOutcome,
  ReportLegDelayRequest,
  SwitchPlanResponse,
  UndoSwitchResponse,
  UpdateProgressRequest,
} from '@winterwise/contracts';
import {
  MIN_TOUCH_TARGET_PX,
  renderSafeSectionHtml,
  type ModuleViewDescriptor,
} from '../shared';

export interface DisplayAlternative extends AlternativeOption {
  actionLabel: 'switch' | 'open in Maps';
}

export interface PartitionedAlternatives {
  qualifying: DisplayAlternative[];
  late: DisplayAlternative[];
  statusLabel: string;
}

/**
 * Partition alternatives per spec §8.5:
 * - Zero to three qualifying options; never padded.
 * - Late options form a separate group.
 * - Google-only alternatives are labelled "open in Maps" (manual tracking).
 * - Distinguishes "no_matches" from "provider_failure".
 */
export function partitionAlternatives(
  alternatives: readonly AlternativeOption[],
  status: FogModeStatusResponse['alternativesStatus'],
): PartitionedAlternatives {
  if (status === 'provider_failure') {
    return {
      qualifying: [],
      late: [],
      statusLabel: 'Alternatives provider unavailable; retry shortly.',
    };
  }

  const qualifying = alternatives
    .filter((a) => a.qualifies && !a.late)
    .slice(0, 3)
    .map<DisplayAlternative>((a) => ({
      ...a,
      actionLabel: a.googleOnly ? 'open in Maps' : 'switch',
    }));

  const late = alternatives
    .filter((a) => a.late)
    .map<DisplayAlternative>((a) => ({
      ...a,
      actionLabel: a.googleOnly ? 'open in Maps' : 'switch',
    }));

  if (status === 'no_matches' || (qualifying.length === 0 && late.length === 0)) {
    return {
      qualifying,
      late,
      statusLabel: 'No matching alternatives found.',
    };
  }

  return {
    qualifying,
    late,
    statusLabel: `${qualifying.length} qualifying option(s), ${late.length} late option(s).`,
  };
}

export interface FogModeViewState {
  status: FogModeStatusResponse;
  displayProbability: string;
  showPercentage: boolean;
  allowPushBannerOnly: boolean;
  alternatives: PartitionedAlternatives;
  stopBanner: string | null;
}

export interface FogModeView extends ModuleViewDescriptor<FogModeViewState> {
  displayProbability: string;
  showPercentage: boolean;
  allowPushBannerOnly: boolean;
  stopBanner: string | null;
}

/**
 * Build Fog Mode status view enforcing band-only rules (spec §8.3):
 * When dominant source is schedule-only, assumed progress, stale manual report, or Lost feed,
 * bandOnly is true: percentage is suppressed and alerts stay in-app banner only (no push).
 */
export function buildFogModeView(status: FogModeStatusResponse): FogModeView {
  const showPercentage = !status.bandOnly && status.pRounded5 !== null;
  const displayProbability = showPercentage
    ? `${status.pRounded5}% (${status.band ?? 'estimate'})`
    : status.band ?? 'Unknown';
  const allowPushBannerOnly = status.bandOnly;
  const stopBanner = status.stopReason ?? null;
  const alternatives = partitionAlternatives(status.alternatives, status.alternativesStatus);

  const warnings: string[] = [];
  if (stopBanner) {
    warnings.push(stopBanner);
  }
  if (status.bandOnly) {
    warnings.push('Band-only estimate — in-app banner only (no push alert).');
  }
  if (status.sourceLabel.toLowerCase().includes('replay')) {
    warnings.push('Synthetic Replay scenario');
  }

  const metrics = [
    { label: 'Tracking state', value: status.active ? status.state ?? 'ACTIVE' : status.state ?? 'STOPPED' },
    { label: 'On-time status', value: displayProbability, note: status.sourceLabel },
    {
      label: 'Data age',
      value: status.dataAgeMin !== null ? `${status.dataAgeMin} min` : 'Unknown',
    },
    { label: 'Alternatives', value: alternatives.statusLabel },
  ];

  const estimateLabel = status.bandOnly
    ? 'Authoritative server estimate (band-only)'
    : 'Authoritative server tracker';
  const ariaLabel = `Fog Mode live journey tracker for trip ${status.tripId}`;
  const accessibility = {
    role: 'status' as const,
    ariaLabel,
    ariaLive: 'assertive' as const,
    mobileTouchTargetPx: MIN_TOUCH_TARGET_PX,
    keyboardHint: 'Use Tab/Enter to confirm alternative switches, undo, or submit manual reports.',
  };
  return {
    id: 'fogmode',
    title: 'Fog Mode',
    estimateLabel,
    accessibility,
    metrics,
    warnings,
    displayProbability,
    showPercentage,
    allowPushBannerOnly,
    stopBanner,
    state: {
      status,
      displayProbability,
      showPercentage,
      allowPushBannerOnly,
      alternatives,
      stopBanner,
    },
    html: renderSafeSectionHtml('Fog Mode', estimateLabel, ariaLabel, metrics, warnings, accessibility),
  };
}

/** Switching always requires explicit confirmation (spec §8.5). */
export async function confirmAndSwitch(
  api: ApiClient,
  tripId: string,
  alternative: AlternativeOption,
  confirmed: boolean,
): Promise<SwitchPlanResponse> {
  if (confirmed !== true) {
    throw new Error('Switching alternatives requires explicit user confirmation.');
  }
  return api.switchFogMode(tripId, {
    alternativeId: alternative.id,
    stopIds: alternative.stopIds,
    confirmed: true,
  });
}

export async function undoFogModeSwitch(
  api: ApiClient,
  tripId: string,
): Promise<UndoSwitchResponse> {
  return api.undoFogMode(tripId);
}

export async function submitManualReport(
  api: ApiClient,
  tripId: string,
  legId: string,
  body: ReportLegDelayRequest,
): Promise<MutationOutcome> {
  return api.reportLegDelay(tripId, legId, body);
}

export async function submitProgressCorrection(
  api: ApiClient,
  tripId: string,
  body: UpdateProgressRequest,
): Promise<MutationOutcome> {
  return api.updateProgress(tripId, body);
}

/**
 * Live async loader for Fog Mode (fulfills A REQ-3-to-H):
 * Calls GET /v1/fogmode/{tripId}/status via the contract ApiClient and returns the
 * validated band/percentage view descriptor. Fails closed to a safe band-only view
 * without leaking internal error details.
 */
export async function loadFogModeView(props: ModuleProps): Promise<FogModeView> {
  try {
    const status = await props.api.getFogModeStatus(props.trip.tripId);
    return buildFogModeView(status);
  } catch {
    return buildFogModeView({
      tripId: props.trip.tripId,
      active: false,
      state: null,
      generation: null,
      epoch: null,
      band: null,
      pRounded5: null,
      bandOnly: true,
      sourceLabel: 'tracker status unavailable',
      dataAgeMin: null,
      heartbeatAtMs: null,
      stopReason: null,
      progress: null,
      tracks: [],
      alternatives: [],
      alternativesStatus: 'provider_failure',
    });
  }
}

export function FogModeModule(props: ModuleProps): FogModeView {
  return buildFogModeView({
    tripId: props.trip.tripId,
    active: false,
    state: null,
    generation: null,
    epoch: null,
    band: null,
    pRounded5: null,
    bandOnly: true,
    sourceLabel: 'waiting for tracker status (call loadFogModeView)',
    dataAgeMin: null,
    heartbeatAtMs: null,
    stopReason: null,
    progress: null,
    tracks: [],
    alternatives: [],
    alternativesStatus: 'no_matches',
  });
}
