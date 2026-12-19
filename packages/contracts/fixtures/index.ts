import type { PlanInput } from '../src/core-api';
import type { HourlyWeather, Terrace, TrackItem, WeatherSnapshot } from '../src/domain';

// All fixtures below are strictly synthetic / timetabled (zero Google-derived data; spec 11.5).

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';
const NEXT_DATE = '2026-12-21';

/**
 * Spec v3.7 §7.2 & §16: Overtaking express.
 * 5-min walk -> local leaves 08:00 arrives 08:55 (late), express leaves 08:10 arrives 08:30 (on time).
 * Cutoff 08:40: leaving 07:55 boards local (late); leaving 07:56..08:05 boards express (on time).
 */
export const overtakingExpress: PlanInput = {
  nowMs: ist(BASE_DATE, '07:45'),
  targetMs: ist(BASE_DATE, '08:40'),
  campusBufferMin: 0,
  marginMin: 0,
  w: 0,
  seed: 'fixture-overtaking-express',
  trials: 5000,
  legs: [
    {
      legId: 'walk-1',
      direction: 'outbound',
      order: 0,
      mode: 'walk',
      source: 'walk',
      label: 'Walk to bus stop (synthetic)',
      scheduledDurationMin: 5,
    },
    {
      legId: 'bus-exp-1',
      direction: 'outbound',
      order: 1,
      mode: 'bus',
      source: 'gtfs_bus',
      label: 'Local/Express stop pair (synthetic)',
      scheduledDurationMin: 20,
    },
  ],
  transfers: [],
  timetables: [
    {
      legId: 'bus-exp-1',
      serviceDate: BASE_DATE,
      departuresMs: [ist(BASE_DATE, '08:00'), ist(BASE_DATE, '08:10')],
      arrivalsMs: [ist(BASE_DATE, '08:55'), ist(BASE_DATE, '08:30')],
      coverageEndMs: ist(BASE_DATE, '12:00'),
      source: 'replay',
    },
  ],
};

/**
 * Spec v3.7 §3, §7.2 & §16: Planning at 20:00 for 08:40 next day (10 min buffer -> 08:30 cutoff).
 * Buses at 08:00 and 08:30; walk 5 min, bus 20 min, final walk 3 min -> latest feasible departure 07:55.
 */
export const plan20000840: PlanInput = {
  nowMs: ist(BASE_DATE, '20:00'),
  targetMs: ist(NEXT_DATE, '08:40'),
  campusBufferMin: 10,
  marginMin: 0,
  w: 0,
  seed: 'fixture-plan-2000-0840',
  trials: 5000,
  legs: [
    {
      legId: 'walk-to-stop',
      direction: 'outbound',
      order: 0,
      mode: 'walk',
      source: 'walk',
      label: 'Walk to stop (synthetic)',
      scheduledDurationMin: 5,
    },
    {
      legId: 'bus-morning',
      direction: 'outbound',
      order: 1,
      mode: 'bus',
      source: 'gtfs_bus',
      label: 'Campus bus (synthetic)',
      scheduledDurationMin: 20,
    },
    {
      legId: 'walk-final',
      direction: 'outbound',
      order: 2,
      mode: 'walk',
      source: 'walk',
      label: 'Final walk (synthetic)',
      scheduledDurationMin: 3,
    },
  ],
  transfers: [],
  timetables: [
    {
      legId: 'bus-morning',
      serviceDate: NEXT_DATE,
      departuresMs: [ist(NEXT_DATE, '08:00'), ist(NEXT_DATE, '08:30')],
      coverageEndMs: ist(NEXT_DATE, '12:00'),
      source: 'gtfs_static',
    },
  ],
};

/**
 * Rail delay fixture (metro 0,1,6; train 0,5,30) with synthetic timetables.
 */
export const railDelay: PlanInput = {
  nowMs: ist(BASE_DATE, '07:30'),
  targetMs: ist(BASE_DATE, '09:00'),
  campusBufferMin: 10,
  marginMin: 5,
  w: 0.12,
  seed: 'fixture-rail-delay',
  trials: 5000,
  legs: [
    {
      legId: 'walk-station',
      direction: 'outbound',
      order: 0,
      mode: 'walk',
      source: 'walk',
      label: 'Walk to metro (synthetic)',
      scheduledDurationMin: 6,
    },
    {
      legId: 'metro-purple',
      direction: 'outbound',
      order: 1,
      mode: 'metro',
      source: 'metro',
      label: 'Metro Purple Line (synthetic)',
      scheduledDurationMin: 25,
      delayTypMin: 1,
      delayMaxMin: 6,
      headingDeg: 90,
      lengthMeters: 10000,
    },
    {
      legId: 'train-suburban',
      direction: 'outbound',
      order: 2,
      mode: 'train',
      source: 'train',
      label: 'Suburban Rail (synthetic)',
      scheduledDurationMin: 20,
      delayTypMin: 5,
      delayMaxMin: 30,
      headingDeg: 0,
      lengthMeters: 12000,
    },
  ],
  transfers: [
    {
      fromLegId: 'metro-purple',
      toLegId: 'train-suburban',
      minMin: 3,
      typMin: 5,
      maxMin: 8,
      headwayMin: 15,
    },
  ],
  timetables: [
    {
      legId: 'metro-purple',
      serviceDate: BASE_DATE,
      departuresMs: [ist(BASE_DATE, '07:45'), ist(BASE_DATE, '07:55'), ist(BASE_DATE, '08:05')],
      coverageEndMs: ist(BASE_DATE, '12:00'),
      source: 'gtfs_static',
    },
    {
      legId: 'train-suburban',
      serviceDate: BASE_DATE,
      departuresMs: [ist(BASE_DATE, '08:20'), ist(BASE_DATE, '08:35')],
      coverageEndMs: ist(BASE_DATE, '12:00'),
      source: 'gtfs_static',
    },
  ],
};

/**
 * Last service missed fixture: cutoff <= coverageEnd, no reachable departure -> NO_SERVICE.
 */
export const lastServiceMissed: PlanInput = {
  nowMs: ist(BASE_DATE, '21:30'),
  targetMs: ist(BASE_DATE, '22:30'),
  campusBufferMin: 10,
  marginMin: 0,
  w: 0,
  seed: 'fixture-last-service-missed',
  trials: 5000,
  legs: [
    {
      legId: 'walk-last',
      direction: 'outbound',
      order: 0,
      mode: 'walk',
      source: 'walk',
      label: 'Walk to stop (synthetic)',
      scheduledDurationMin: 10,
    },
    {
      legId: 'bus-last',
      direction: 'outbound',
      order: 1,
      mode: 'bus',
      source: 'gtfs_bus',
      label: 'Last bus (synthetic)',
      scheduledDurationMin: 20,
    },
  ],
  transfers: [],
  timetables: [
    {
      legId: 'bus-last',
      serviceDate: BASE_DATE,
      departuresMs: [ist(BASE_DATE, '21:00'), ist(BASE_DATE, '21:20')],
      coverageEndMs: ist(BASE_DATE, '23:00'),
      source: 'gtfs_static',
    },
  ],
};

/**
 * Small terrace (diagonal <= 336 m -> triggers DhoopShift one-step shortcut, spec 10.3).
 */
export const terraceSmall: Terrace = {
  terraceId: 'terrace-small-01',
  name: 'Bengaluru Rooftop (Small, synthetic)',
  lat: 12.9716,
  lon: 77.5946,
  rotationDeg: 15,
  widthMeters: 12,
  depthMeters: 8,
  gridStepMeters: 1,
  boxes: [
    { id: 'parapet-east', xMin: 11.5, yMin: 0, zMin: 0, xMax: 12, yMax: 8, zMax: 1.2 },
    { id: 'water-tank', xMin: 2, yMin: 5, zMin: 0, xMax: 4, yMax: 7, zMax: 2.5 },
  ],
  rev: 1,
  updatedAtMs: ist(BASE_DATE, '06:00'),
};

/**
 * Large terrace (diagonal > 336 m -> triggers exhaustive search in web worker, spec 10.3).
 */
export const terraceLarge: Terrace = {
  terraceId: 'terrace-large-01',
  name: 'Campus Courtyard (Large, synthetic)',
  lat: 12.9716,
  lon: 77.5946,
  rotationDeg: 0,
  widthMeters: 300,
  depthMeters: 200,
  gridStepMeters: 20,
  boxes: [
    { id: 'block-a', xMin: 100, yMin: 80, zMin: 0, xMax: 160, yMax: 120, zMax: 18 },
  ],
  rev: 1,
  updatedAtMs: ist(BASE_DATE, '06:00'),
};

/**
 * Foggy weather snapshot + hourly series (visibility 800 m -> 0.8 km, PM2.5 140).
 */
export const weatherFog: { snapshot: WeatherSnapshot; hourly: HourlyWeather[] } = {
  snapshot: {
    lat: 12.9716,
    lon: 77.5946,
    fetchedAtMs: ist(BASE_DATE, '06:00'),
    visibilityMetres: 800,
    pm25: 140,
    cloudCoverPct: 80,
    precipProbPct: 10,
    dniWm2: 35,
    source: 'open-meteo',
    quality: 'full',
  },
  hourly: [
    { timeMs: ist(BASE_DATE, '07:00'), dniWm2: 10, cloudCoverPct: 90, visibilityMetres: 600, precipProbPct: 10 },
    { timeMs: ist(BASE_DATE, '08:00'), dniWm2: 25, cloudCoverPct: 85, visibilityMetres: 800, precipProbPct: 10 },
    { timeMs: ist(BASE_DATE, '09:00'), dniWm2: 60, cloudCoverPct: 75, visibilityMetres: 1200, precipProbPct: 10 },
    { timeMs: ist(BASE_DATE, '10:00'), dniWm2: 180, cloudCoverPct: 60, visibilityMetres: 2500, precipProbPct: 5 },
  ],
};

/**
 * Clear weather snapshot + hourly series (visibility 10,000 m -> 10 km, PM2.5 32).
 */
export const weatherClear: { snapshot: WeatherSnapshot; hourly: HourlyWeather[] } = {
  snapshot: {
    lat: 12.9716,
    lon: 77.5946,
    fetchedAtMs: ist(BASE_DATE, '06:00'),
    visibilityMetres: 10000,
    pm25: 32,
    cloudCoverPct: 10,
    precipProbPct: 0,
    dniWm2: 850,
    source: 'open-meteo',
    quality: 'full',
  },
  hourly: [
    { timeMs: ist(BASE_DATE, '07:00'), dniWm2: 180, cloudCoverPct: 10, visibilityMetres: 10000, precipProbPct: 0 },
    { timeMs: ist(BASE_DATE, '08:00'), dniWm2: 480, cloudCoverPct: 10, visibilityMetres: 10000, precipProbPct: 0 },
    { timeMs: ist(BASE_DATE, '09:00'), dniWm2: 680, cloudCoverPct: 10, visibilityMetres: 10000, precipProbPct: 0 },
    { timeMs: ist(BASE_DATE, '10:00'), dniWm2: 820, cloudCoverPct: 5, visibilityMetres: 10000, precipProbPct: 0 },
  ],
};

/**
 * Synthetic replay fixture: stale/lost vehicle feed (spec 8.1 Rule 1).
 */
export const trackerReplayStaleVehicle: { label: string; synthetic: true; tracks: TrackItem[] } = {
  label: 'Replay fixture (synthetic): Lost feed + stationary + scheduled dwell',
  synthetic: true,
  tracks: [
    {
      tripId: 'replay-stale-trip',
      generation: 1,
      epoch: 0,
      legId: 'bus-morning',
      live: {
        freshness: 'lost',
        movement: 'stationary',
        schedule: 'unknown',
        observedAtMs: ist(BASE_DATE, '07:40'),
        stationaryMin: 22,
        inScheduledDwell: true,
        source: 'app_live',
        vehicleId: 'BMTC-REPLAY-500C',
      },
    },
  ],
};

/**
 * Synthetic replay fixture: missed transfer requiring alternative evaluation (spec 8.3 & 8.5).
 */
export const trackerReplayMissedTransfer: { label: string; synthetic: true; tracks: TrackItem[] } = {
  label: 'Replay fixture (synthetic): Delayed feeder causing missed transfer',
  synthetic: true,
  tracks: [
    {
      tripId: 'replay-missed-transfer-trip',
      generation: 1,
      epoch: 0,
      legId: 'metro-purple',
      live: {
        freshness: 'fresh',
        movement: 'moving',
        schedule: 'delayed',
        observedAtMs: ist(BASE_DATE, '08:05'),
        reportedLateMin: 18,
        source: 'official_live',
        vehicleId: 'METRO-REPLAY-P1',
      },
    },
  ],
};

export const fixtures = {
  overtakingExpress,
  plan20000840,
  railDelay,
  lastServiceMissed,
  terraceSmall,
  terraceLarge,
  weatherFog,
  weatherClear,
  trackerReplayStaleVehicle,
  trackerReplayMissedTransfer,
} as const;

