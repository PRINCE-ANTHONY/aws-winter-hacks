import type {
  HourlyWeather,
  ModuleProps,
  Plan,
  SunSideResult,
  SunSideSegment,
  Trip,
} from '@winterwise/contracts';
import { sunSideRecommend } from '@winterwise/core';
import {
  LOCAL_ESTIMATE_LABEL,
  MIN_TOUCH_TARGET_PX,
  renderSafeSectionHtml,
  type ModuleViewDescriptor,
} from '../shared';

const DEFAULT_LAT = 12.9716;
const DEFAULT_LON = 77.5946;

export interface SunSideViewInput {
  trip: Trip;
  plan?: Plan;
  hourly: HourlyWeather[];
  preference?: 'winter_warmth' | 'summer_shade';
  lat?: number;
  lon?: number;
}

export interface SunSideViewState {
  result: SunSideResult;
  preference: 'winter_warmth' | 'summer_shade';
  segmentsCount: number;
  excludedUndergroundCount: number;
}

export interface SunSideView extends ModuleViewDescriptor<SunSideViewState> {
  result: SunSideResult;
}

/** Build timestamped SunSide segments from a trip's outbound legs and departure time. */
export function buildSunSideSegments(trip: Trip, departureMs: number): {
  segments: SunSideSegment[];
  excludedUndergroundCount: number;
} {
  let cursorMs = departureMs;
  let excludedUndergroundCount = 0;
  const segments: SunSideSegment[] = [];

  for (let i = 0; i < trip.outboundLegs.length; i++) {
    const leg = trip.outboundLegs[i];
    const durationMin = leg.scheduledDurationMin ?? 0;
    const midMs = cursorMs + (durationMin * 60_000) / 2;
    cursorMs += durationMin * 60_000;

    if (leg.underground) {
      excludedUndergroundCount++;
      continue;
    }
    if (leg.headingDeg === undefined || durationMin <= 0) {
      continue;
    }
    segments.push({
      legId: leg.legId,
      durationMin,
      lengthMeters: leg.lengthMeters ?? 0,
      headingDeg: leg.headingDeg,
      timestampMs: midMs,
      underground: false,
    });
  }

  return { segments, excludedUndergroundCount };
}

export function buildSunSideView(input: SunSideViewInput): SunSideView {
  const preference = input.preference ?? 'winter_warmth';
  const dep = input.plan?.chosenDepartureMs ?? input.trip.targetMs - (input.trip.usualCommuteMin ?? 30) * 60_000;
  const { segments, excludedUndergroundCount } = buildSunSideSegments(input.trip, dep);

  const firstCoord = input.trip.outboundLegs.find((l) => l.fromCoord)?.fromCoord;
  const lat = input.lat ?? firstCoord?.lat ?? DEFAULT_LAT;
  const lon = input.lon ?? firstCoord?.lon ?? DEFAULT_LON;

  const result = sunSideRecommend({
    segments,
    lat,
    lon,
    hourly: input.hourly,
    preference,
  });

  const warnings: string[] = [];
  if (result.label.toLowerCase().includes('fog not captured')) {
    warnings.push('cloud fallback active: fog not captured');
  }
  if (excludedUndergroundCount > 0) {
    warnings.push(`${excludedUndergroundCount} underground leg(s) excluded`);
  }

  const metrics = [
    { label: 'Recommended side', value: result.side, note: result.label },
    { label: 'Preference', value: preference === 'winter_warmth' ? 'Winter warmth' : 'Summer shade' },
    {
      label: 'Relative score',
      value: result.score !== null ? `${Math.round(result.score * 100)}%` : 'N/A',
    },
  ];

  const ariaLabel = `SunSide seat recommendation for ${input.trip.name}`;
  const accessibility = {
    role: 'region' as const,
    ariaLabel,
    ariaLive: 'polite' as const,
    mobileTouchTargetPx: MIN_TOUCH_TARGET_PX,
    keyboardHint: 'Toggle winter warmth / summer shade with Space or Enter.',
  };
  return {
    id: 'sunside',
    title: 'SunSide',
    estimateLabel: LOCAL_ESTIMATE_LABEL,
    accessibility,
    metrics,
    warnings,
    result,
    state: {
      result,
      preference,
      segmentsCount: segments.length,
      excludedUndergroundCount,
    },
    html: renderSafeSectionHtml('SunSide', LOCAL_ESTIMATE_LABEL, ariaLabel, metrics, warnings, accessibility),
  };
}

export async function loadSunSideView(
  props: ModuleProps,
  options?: { hourly?: HourlyWeather[]; preference?: 'winter_warmth' | 'summer_shade' },
): Promise<SunSideView> {
  const hourly = options?.hourly ?? props.hourly;
  if (hourly && hourly.length > 0) {
    return buildSunSideView({
      trip: props.trip,
      plan: props.plan,
      hourly,
      preference: options?.preference,
      lat: props.weather.lat,
      lon: props.weather.lon,
    });
  }
  return SunSideModule(props);
}

export function SunSideModule(props: ModuleProps): SunSideView {
  if (props.hourly && props.hourly.length > 0) {
    return buildSunSideView({
      trip: props.trip,
      plan: props.plan,
      hourly: props.hourly,
      lat: props.weather.lat,
      lon: props.weather.lon,
    });
  }
  const hourly: HourlyWeather[] =
    props.weather.dniWm2 !== undefined || props.weather.cloudCoverPct !== undefined
      ? [
          {
            timeMs: Math.ceil(props.weather.fetchedAtMs / 3_600_000) * 3_600_000,
            dniWm2: props.weather.dniWm2 ?? null,
            cloudCoverPct: props.weather.cloudCoverPct ?? null,
            visibilityMetres: props.weather.visibilityMetres,
            precipProbPct: props.weather.precipProbPct ?? null,
          },
        ]
      : [];
  return buildSunSideView({
    trip: props.trip,
    plan: props.plan,
    hourly,
    lat: props.weather.lat,
    lon: props.weather.lon,
  });
}
