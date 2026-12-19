import type { HourlyWeather, Terrace } from '../../packages/contracts/src';

// H-owned synthetic solar & terrace fixtures (zero Google-derived data; spec §11.5).

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';

export const BENGALURU_COORDS = { lat: 12.9716, lon: 77.5946 } as const;

export const bengaluruClearDayHourly: HourlyWeather[] = Array.from({ length: 24 }, (_, idx) => {
  const hour = idx + 1;
  const isDay = hour >= 7 && hour <= 18;
  return {
    timeMs: ist(BASE_DATE, '00:00') + hour * 3_600_000,
    dniWm2: isDay ? 760 : 0,
    cloudCoverPct: 5,
    visibilityMetres: 10000,
    precipProbPct: 0,
  };
});

export const bengaluruDenseFogHourly: HourlyWeather[] = [
  { timeMs: ist(BASE_DATE, '07:00'), dniWm2: 5, cloudCoverPct: 95, visibilityMetres: 150, precipProbPct: 10 },
  { timeMs: ist(BASE_DATE, '08:00'), dniWm2: 12, cloudCoverPct: 92, visibilityMetres: 250, precipProbPct: 10 },
  { timeMs: ist(BASE_DATE, '09:00'), dniWm2: 28, cloudCoverPct: 88, visibilityMetres: 450, precipProbPct: 10 },
  { timeMs: ist(BASE_DATE, '10:00'), dniWm2: 65, cloudCoverPct: 80, visibilityMetres: 800, precipProbPct: 5 },
];

export const bengaluruSunriseEdgeHourly: HourlyWeather[] = [
  { timeMs: ist(BASE_DATE, '06:00'), dniWm2: 15, cloudCoverPct: 0, visibilityMetres: 9000, precipProbPct: 0 },
  { timeMs: ist(BASE_DATE, '07:00'), dniWm2: 10, cloudCoverPct: 0, visibilityMetres: 9000, precipProbPct: 0 },
  { timeMs: ist(BASE_DATE, '08:00'), dniWm2: 320, cloudCoverPct: 5, visibilityMetres: 9500, precipProbPct: 0 },
];

export const bengaluruCloudFallbackHourly: HourlyWeather[] = [
  { timeMs: ist(BASE_DATE, '09:00'), dniWm2: 620, cloudCoverPct: 25, visibilityMetres: 6000, precipProbPct: 0 },
  { timeMs: ist(BASE_DATE, '10:00'), dniWm2: null, cloudCoverPct: 25, visibilityMetres: 6000, precipProbPct: 0 },
  { timeMs: ist(BASE_DATE, '11:00'), dniWm2: 780, cloudCoverPct: 25, visibilityMetres: 6000, precipProbPct: 0 },
];

export const terraceRotatedSplit: Terrace = {
  terraceId: 'terrace-rotated-split',
  name: 'Rotated Split Rooftop (synthetic)',
  ...BENGALURU_COORDS,
  rotationDeg: 25,
  widthMeters: 16,
  depthMeters: 12,
  gridStepMeters: 2,
  boxes: [{ id: 'central-wall', xMin: 7.5, yMin: -20, zMin: 0, xMax: 8.5, yMax: 25, zMax: 25 }],
  rev: 1,
  updatedAtMs: ist(BASE_DATE, '06:00'),
};

/** 20 x 20 grid = 400 usable cells, outer diagonal = hypot(400, 400) = 565.7 m (> 336 m -> exhaustive worker). */
export const terracePhoneBenchmark400: Terrace = {
  terraceId: 'terrace-bench-400',
  name: 'Campus Courtyard Benchmark 400-cell (synthetic)',
  ...BENGALURU_COORDS,
  rotationDeg: 0,
  widthMeters: 400,
  depthMeters: 400,
  gridStepMeters: 20,
  boxes: [{ id: 'tower-shadow', xMin: 199, yMin: 401, zMin: 0, xMax: 221, yMax: 450, zMax: 180 }],
  rev: 1,
  updatedAtMs: ist(BASE_DATE, '06:00'),
};

// Fix exact 400-cell count: 20 x 20 grid at 20 m step (minus cells inside tower-shadow footprint).
export const sunFixtures = {
  BENGALURU_COORDS,
  bengaluruClearDayHourly,
  bengaluruDenseFogHourly,
  bengaluruSunriseEdgeHourly,
  bengaluruCloudFallbackHourly,
  terraceRotatedSplit,
  terracePhoneBenchmark400,
} as const;
