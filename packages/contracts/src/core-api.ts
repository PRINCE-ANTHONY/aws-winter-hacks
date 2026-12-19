import type {
  DatedDepartures,
  HourlyWeather,
  LegDef,
  LiveTrackMap,
  ManualTrackMap,
  ProgressItem,
  Terrace,
  Transfer,
} from './domain';

// --- Frozen Core API (docs/CONTRACT.md section 2) ---

export interface PlanInput {
  nowMs: number;
  targetMs: number;
  campusBufferMin: number;
  marginMin: number;
  legs: LegDef[];
  transfers: Transfer[];
  timetables: DatedDepartures[];
  w: number;
  seed: string;
  trials?: number;
}

export interface CandidateResult {
  departureMs: number;
  H: number;
  U: number;
  N: number;
  L: number;
  B: number;
}

export type Outcome =
  | 'OK'
  | 'LEAVE_NOW'
  | 'MARGIN_UNMET'
  | 'TARGET_UNMET'
  | 'INDETERMINATE'
  | 'NO_SERVICE'
  | 'NO_DATA'
  | 'EMPTY_WINDOW';

export interface PlanResult {
  outcome: Outcome;
  threshold: 0.5 | 0.8 | 0.95;
  chosenDepartureMs?: number;
  leaveBy: Record<'0.5' | '0.8' | '0.95', number | null>;
  candidates: CandidateResult[];
  windowMs: [number, number];
  label: string;
}

export interface JourneyState {
  nowMs: number;
  targetMs: number;
  campusBufferMin: number;
  seed: string;
  w: number;
  legs: LegDef[];
  transfers: Transfer[];
  timetables: DatedDepartures[];
  currentLegIndex: number;
  elapsedOnCurrentLegMin: number;
  progress: ProgressItem;
  trackByLegId: Record<string, { live?: LiveTrackMap; manual?: ManualTrackMap }>;
}

export interface JourneyOnTimeResult {
  p: number;
  lowerBound: number;
  band?: [number, number];
}

export interface WeatherFactorResult {
  w: number;
  quality: 'full' | 'partial' | 'none';
}

// --- Sun & DhoopShift (H: packages/core/src/sun) ---

export interface SunFactorPoint {
  timeMs: number;
  sunFactor: number;
  dniClearMeanWm2: number;
  zeroWeight: boolean;
  source: 'beam_ratio' | 'cloud_fallback' | 'unknown';
}

export interface SunFactorSeries {
  points: SunFactorPoint[];
  source: 'beam_ratio' | 'cloud_fallback' | 'unknown';
  label: string;
}

export interface SunSideSegment {
  legId: string;
  durationMin: number;
  lengthMeters: number;
  headingDeg: number;
  timestampMs: number;
  underground?: boolean;
}

export interface SunSideInput {
  segments: SunSideSegment[];
  lat: number;
  lon: number;
  hourly: HourlyWeather[];
  preference: 'winter_warmth' | 'summer_shade';
}

export interface SunSideResult {
  side: 'left' | 'right' | 'none';
  reason: 'ok' | 'no_direct_sun' | 'overcast' | 'no_strong_preference' | 'unknown';
  score: number | null;
  rightExposure: number;
  leftExposure: number;
  avgSunFactor: number | null;
  label: string;
}

export interface HelperSlot {
  startMs: number;
  endMs: number;
}

export interface DhoopInput {
  terrace: Terrace | null;
  startMs: number | null;
  endMs: number | null;
  timeZone: string;
  hourly: HourlyWeather[];
  helperSlots: HelperSlot[];
  minMoveGainHours?: number;
  usefulSunThresholdHours?: number;
}

export interface DhoopMovePlan {
  fromCellId: string;
  toCellId: string;
  moveAtMs: number;
  finishAtMs: number;
  gainMicroHours: number;
}

export interface DhoopResult {
  state: 'ok' | 'unavailable' | 'unknown' | 'zero' | 'no_useful_sun' | 'rain_warn' | 'rain_avoid';
  bestSingleCellId?: string;
  bestSingleMicroHours: number;
  move?: DhoopMovePlan;
  usedShortcut: boolean;
  maxRainProbPct?: number | null;
  label: string;
  /** Optional editable suggestion when trip was duplicated (spec 6.5). */
  suggestedWindowMs?: [number, number];
}

