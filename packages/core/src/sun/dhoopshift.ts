import type {
  DhoopInput,
  DhoopMovePlan,
  DhoopResult,
  HelperSlot,
  HourlyWeather,
  Terrace,
  TerraceBox,
} from '@winterwise/contracts';
import { HOUR_MS, lookupHourlySunFactor, lookupHourlyWeather, sunFactorSeries } from './beam';
import { isPointSunlit, solarPosition } from './geometry';

export const DHOOP_GRID_STEP_MS = 10 * 60_000;
export const DHOOP_SHORTCUT_MAX_DIAG_METERS = 336;
export const DHOOP_WALK_SPEED_MPS = 0.8;
export const DHOOP_HANDLING_OVERHEAD_SEC = 180;
export const DHOOP_MAX_USABLE_CELLS = 400;
export const DHOOP_DEFAULT_MIN_MOVE_GAIN_HOURS = 0.25;
export const DHOOP_DEFAULT_USEFUL_SUN_HOURS = 0.5;
export const DHOOP_RAIN_WARN_PCT = 40;
export const DHOOP_RAIN_AVOID_PCT = 60;

const MICRO_PER_HOUR = 1_000_000;
const HOURS_PER_GRID_STEP = DHOOP_GRID_STEP_MS / HOUR_MS; // 1 / 6 hour

export interface DhoopCell {
  id: string;
  ix: number;
  iy: number;
  x: number;
  y: number;
}

export interface LocalDayBounds {
  startOfDayMs: number;
  nextMidnightMs: number;
  hasOffsetTransition: boolean;
}

interface SearchOutcome {
  bestSingleCellId?: string;
  bestSingleMicroHours: number;
  bestMove?: DhoopMovePlan;
  bestAchievableMicroHours: number;
}

function getLocalParts(epochMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(new Date(epochMs));
  const map: Record<string, number> = {};
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second,
  };
}

function tzOffsetMs(epochMs: number, timeZone: string): number {
  const p = getLocalParts(epochMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

function localMidnightUtcMs(year: number, month: number, day: number, timeZone: string): number {
  const guess = Date.UTC(year, month - 1, day, 0, 0, 0);
  const off1 = tzOffsetMs(guess, timeZone);
  const candidate = guess - off1;
  const off2 = tzOffsetMs(candidate, timeZone);
  return guess - off2;
}

/**
 * Compute zoned midnight and next local midnight for the date containing epochMs.
 * Flags hasOffsetTransition if the timezone offset changes across that local day (rejected in v1).
 */
export function localDayBoundsMs(epochMs: number, timeZone: string): LocalDayBounds {
  const p = getLocalParts(epochMs, timeZone);
  const startOfDayMs = localMidnightUtcMs(p.year, p.month, p.day, timeZone);
  const nextDateUtc = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  const nextMidnightMs = localMidnightUtcMs(
    nextDateUtc.getUTCFullYear(),
    nextDateUtc.getUTCMonth() + 1,
    nextDateUtc.getUTCDate(),
    timeZone,
  );
  const startOffset = tzOffsetMs(startOfDayMs, timeZone);
  const endOffset = tzOffsetMs(nextMidnightMs - 1000, timeZone);
  const hasOffsetTransition = startOffset !== endOffset || nextMidnightMs - startOfDayMs !== 24 * HOUR_MS;
  return { startOfDayMs, nextMidnightMs, hasOffsetTransition };
}

/**
 * Move duration in grid steps (spec 10.3):
 * moveTimeSec = distance / 0.8 m/s + 180 s, rounded UP to the 10-minute grid.
 */
export function moveStepsForDistance(distanceMeters: number): number {
  const safeDist = Math.max(0, distanceMeters);
  const moveTimeMs = (safeDist / DHOOP_WALK_SPEED_MPS + DHOOP_HANDLING_OVERHEAD_SEC) * 1000;
  // Tiny epsilon prevents floating-point noise like 1.0000000000000002 from jumping a whole grid step.
  return Math.max(1, Math.ceil((moveTimeMs - 1e-6) / DHOOP_GRID_STEP_MS));
}

function isInsideBoxFootprint(x: number, y: number, box: TerraceBox): boolean {
  const zMin = Math.min(box.zMin, box.zMax);
  const zMax = Math.max(box.zMin, box.zMax);
  if (zMin > 0 || zMax <= 0) {
    return false;
  }
  const xMin = Math.min(box.xMin, box.xMax);
  const xMax = Math.max(box.xMin, box.xMax);
  const yMin = Math.min(box.yMin, box.yMax);
  const yMax = Math.max(box.yMin, box.yMax);
  return x > xMin && x < xMax && y > yMin && y < yMax;
}

/**
 * Generate usable terrace cells sorted by cell id ascending (lexicographic tie-break order),
 * bounded to 400 cells (spec 10.3).
 */
export function buildDhoopCells(terrace: Terrace): DhoopCell[] {
  const step = terrace.gridStepMeters;
  if (!Number.isFinite(step) || step <= 0) {
    return [];
  }
  const nx = Math.max(1, Math.floor(terrace.widthMeters / step));
  const ny = Math.max(1, Math.floor(terrace.depthMeters / step));
  const allowSet =
    terrace.usableCellIds && terrace.usableCellIds.length > 0 ? new Set(terrace.usableCellIds) : null;

  const cells: DhoopCell[] = [];
  for (let ix = 0; ix < nx; ix++) {
    for (let iy = 0; iy < ny; iy++) {
      const id = `cell-${ix}-${iy}`;
      if (allowSet && !allowSet.has(id)) {
        continue;
      }
      const x = (ix + 0.5) * step;
      const y = (iy + 0.5) * step;
      let blocked = false;
      for (let b = 0; b < terrace.boxes.length; b++) {
        if (isInsideBoxFootprint(x, y, terrace.boxes[b])) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        cells.push({ id, ix, iy, x, y });
      }
    }
  }

  cells.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (cells.length > DHOOP_MAX_USABLE_CELLS) {
    return cells.slice(0, DHOOP_MAX_USABLE_CELLS);
  }
  return cells;
}

function boundingDiagonal(cells: readonly DhoopCell[], gridStepMeters: number): number {
  if (cells.length <= 1) return 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  // Outer bounding box of usable cells: strictly sound upper bound on center-to-center distance
  // and matches full terrace diagonal (e.g. 300x200 -> 360.56m > 336m).
  return Math.hypot(maxX - minX + gridStepMeters, maxY - minY + gridStepMeters);
}

/**
 * Evaluate piecewise-linear prefix sum C(t) in effective sun hours.
 * prefix[k] corresponds to grid time g0 + k * DHOOP_GRID_STEP_MS.
 */
function prefixAt(prefix: readonly number[], g0: number, tMs: number): number {
  const rel = (tMs - g0) / DHOOP_GRID_STEP_MS;
  const maxIdx = prefix.length - 1;
  if (rel <= 0) return prefix[0];
  if (rel >= maxIdx) return prefix[maxIdx];
  const idx = Math.floor(rel);
  const frac = rel - idx;
  return prefix[idx] + frac * (prefix[idx + 1] - prefix[idx]);
}

/**
 * Exposure over [t0Ms, t1Ms] from piecewise-linear prefix sum, returned as integer micro-hours.
 */
export function exposureMicroHours(
  prefix: readonly number[],
  g0: number,
  t0Ms: number,
  t1Ms: number,
): number {
  if (t1Ms <= t0Ms) return 0;
  return Math.round((prefixAt(prefix, g0, t1Ms) - prefixAt(prefix, g0, t0Ms)) * MICRO_PER_HOUR);
}

function isRangeInsideAnySlot(startMs: number, endMs: number, slots: readonly HelperSlot[]): boolean {
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s.startMs <= startMs && endMs <= s.endMs) {
      return true;
    }
  }
  return false;
}

function buildMoveCandidates(
  gridTimes: readonly number[],
  startMs: number,
  endMs: number,
  helperSlots: readonly HelperSlot[],
): number[] {
  if (helperSlots.length === 0) return [];
  const candidates: number[] = [];
  for (let i = 0; i < gridTimes.length; i++) {
    const m = gridTimes[i];
    if (m >= startMs && m < endMs) {
      // Only include m if at least [m, m + 1 step] can fit in some helper slot.
      const minFinish = m + DHOOP_GRID_STEP_MS;
      if (minFinish < endMs && isRangeInsideAnySlot(m, minFinish, helperSlots)) {
        candidates.push(m);
      }
    }
  }
  return candidates;
}

function searchShortcut(
  cells: readonly DhoopCell[],
  prefixes: readonly (readonly number[])[],
  g0: number,
  startMs: number,
  endMs: number,
  moveTimes: readonly number[],
  bestSingleCellId: string,
  bestSingleMicroHours: number,
  minMoveGainMicro: number,
): SearchOutcome {
  let bestMove: DhoopMovePlan | undefined;
  let bestMoveTotal = -1;

  if (cells.length >= 2) {
    for (let mi = 0; mi < moveTimes.length; mi++) {
      const m = moveTimes[mi];
      const finishMs = m + DHOOP_GRID_STEP_MS;
      if (finishMs >= endMs) continue;

      // Rank top 2 destinations by (afterScore DESC, cellId ASC).
      // cells are pre-sorted by cellId ASC, so strict > preserves lowest cellId on ties.
      let best1Idx = -1;
      let best1After = -1;
      let best2Idx = -1;
      let best2After = -1;

      for (let b = 0; b < cells.length; b++) {
        const afterScore = exposureMicroHours(prefixes[b], g0, finishMs, endMs);
        if (afterScore > best1After) {
          best2Idx = best1Idx;
          best2After = best1After;
          best1Idx = b;
          best1After = afterScore;
        } else if (afterScore > best2After) {
          best2Idx = b;
          best2After = afterScore;
        }
      }

      if (best1Idx === -1 || best2Idx === -1) continue;

      for (let a = 0; a < cells.length; a++) {
        const beforeScore = exposureMicroHours(prefixes[a], g0, startMs, m);
        const b = a === best1Idx ? best2Idx : best1Idx;
        const afterScore = a === best1Idx ? best2After : best1After;
        const total = beforeScore + afterScore;

        // Strictly greater preserves tie-break: earlier m, then lower A, then lower B.
        if (total > bestMoveTotal) {
          bestMoveTotal = total;
          const gainMicroHours = total - bestSingleMicroHours;
          bestMove = {
            fromCellId: cells[a].id,
            toCellId: cells[b].id,
            moveAtMs: m,
            finishAtMs: finishMs,
            gainMicroHours,
          };
        }
      }
    }
  }

  const qualifyingMove =
    bestMove && bestMove.gainMicroHours > 0 && bestMove.gainMicroHours >= minMoveGainMicro
      ? bestMove
      : undefined;
  const bestAchievableMicroHours = qualifyingMove
    ? bestSingleMicroHours + qualifyingMove.gainMicroHours
    : bestSingleMicroHours;

  return {
    bestSingleCellId,
    bestSingleMicroHours,
    bestMove: qualifyingMove,
    bestAchievableMicroHours,
  };
}

function searchExhaustive(
  cells: readonly DhoopCell[],
  prefixes: readonly (readonly number[])[],
  g0: number,
  startMs: number,
  endMs: number,
  moveTimes: readonly number[],
  helperSlots: readonly HelperSlot[],
  bestSingleCellId: string,
  bestSingleMicroHours: number,
  minMoveGainMicro: number,
): SearchOutcome {
  let bestMove: DhoopMovePlan | undefined;
  let bestMoveTotal = -1;

  if (cells.length >= 2) {
    const n = cells.length;
    // Flat typed matrix cuts cache misses on 400-cell exhaustive search (~7M-22.8M pair checks).
    const stepMatrix = new Uint16Array(n * n);
    let maxStepCount = 1;
    for (let a = 0; a < n; a++) {
      const ax = cells[a].x;
      const ay = cells[a].y;
      for (let b = a + 1; b < n; b++) {
        const steps = moveStepsForDistance(Math.hypot(ax - cells[b].x, ay - cells[b].y));
        stepMatrix[a * n + b] = steps;
        stepMatrix[b * n + a] = steps;
        if (steps > maxStepCount) maxStepCount = steps;
      }
    }

    const beforeScores = new Int32Array(n);
    // Indexed by step count (1..maxStepCount); null means finish >= endMs or outside all helper slots.
    const afterBySteps: (Int32Array | null)[] = new Array(maxStepCount + 1).fill(null);
    const slotChecked = new Uint8Array(maxStepCount + 1);

    for (let mi = 0; mi < moveTimes.length; mi++) {
      const m = moveTimes[mi];
      slotChecked.fill(0);

      for (let a = 0; a < n; a++) {
        beforeScores[a] = exposureMicroHours(prefixes[a], g0, startMs, m);
      }

      for (let a = 0; a < n; a++) {
        const beforeScore = beforeScores[a];
        const rowOffset = a * n;
        for (let b = 0; b < n; b++) {
          if (a === b) continue;
          const steps = stepMatrix[rowOffset + b];
          if (slotChecked[steps] === 0) {
            slotChecked[steps] = 1;
            const finishMs = m + steps * DHOOP_GRID_STEP_MS;
            if (finishMs < endMs && isRangeInsideAnySlot(m, finishMs, helperSlots)) {
              const afterArr = new Int32Array(n);
              for (let k = 0; k < n; k++) {
                afterArr[k] = exposureMicroHours(prefixes[k], g0, finishMs, endMs);
              }
              afterBySteps[steps] = afterArr;
            } else {
              afterBySteps[steps] = null;
            }
          }
          const afterArr = afterBySteps[steps];
          if (afterArr === null) continue;

          const total = beforeScore + afterArr[b];
          if (total > bestMoveTotal) {
            bestMoveTotal = total;
            const finishMs = m + steps * DHOOP_GRID_STEP_MS;
            const gainMicroHours = total - bestSingleMicroHours;
            bestMove = {
              fromCellId: cells[a].id,
              toCellId: cells[b].id,
              moveAtMs: m,
              finishAtMs: finishMs,
              gainMicroHours,
            };
          }
        }
      }
    }
  }

  const qualifyingMove =
    bestMove && bestMove.gainMicroHours > 0 && bestMove.gainMicroHours >= minMoveGainMicro
      ? bestMove
      : undefined;
  const bestAchievableMicroHours = qualifyingMove
    ? bestSingleMicroHours + qualifyingMove.gainMicroHours
    : bestSingleMicroHours;

  return {
    bestSingleCellId,
    bestSingleMicroHours,
    bestMove: qualifyingMove,
    bestAchievableMicroHours,
  };
}

interface PreparedDhoop {
  cells: DhoopCell[];
  prefixes: number[][];
  g0: number;
  startMs: number;
  endMs: number;
  moveTimes: number[];
  bestSingleCellId: string;
  bestSingleMicroHours: number;
  shortcutEligible: boolean;
  maxRainProbPct: number | null;
  rainUncovered: boolean;
  weatherSource: 'beam_ratio' | 'cloud_fallback';
  minMoveGainMicro: number;
  usefulSunMicro: number;
}

function prepareDhoop(input: DhoopInput): PreparedDhoop | { error: DhoopResult } {
  const { terrace, startMs, endMs, timeZone, hourly, helperSlots } = input;
  if (
    !terrace ||
    startMs === null ||
    endMs === null ||
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs)
  ) {
    return {
      error: {
        state: 'unavailable',
        bestSingleMicroHours: 0,
        usedShortcut: false,
        label: 'unavailable: terrace or drying window missing',
      },
    };
  }

  let bounds: LocalDayBounds;
  try {
    bounds = localDayBoundsMs(startMs, timeZone);
  } catch {
    return {
      error: {
        state: 'unavailable',
        bestSingleMicroHours: 0,
        usedShortcut: false,
        label: `unavailable: invalid timezone ${timeZone}`,
      },
    };
  }

  if (bounds.hasOffsetTransition) {
    return {
      error: {
        state: 'unavailable',
        bestSingleMicroHours: 0,
        usedShortcut: false,
        label: 'unavailable: timezone offset transition on selected day (unsupported in v1)',
      },
    };
  }

  if (endMs <= startMs || endMs >= bounds.nextMidnightMs) {
    return {
      error: {
        state: 'unavailable',
        bestSingleMicroHours: 0,
        usedShortcut: false,
        label: 'unavailable: drying window must have end > start and end before next local midnight',
      },
    };
  }

  const cells = buildDhoopCells(terrace);
  if (cells.length === 0) {
    return {
      error: {
        state: 'unavailable',
        bestSingleMicroHours: 0,
        usedShortcut: false,
        label: 'unavailable: no usable terrace cells',
      },
    };
  }

  const shortcutEligible = boundingDiagonal(cells, terrace.gridStepMeters) <= DHOOP_SHORTCUT_MAX_DIAG_METERS;

  if (hourly.length === 0) {
    return {
      error: {
        state: 'unknown',
        bestSingleMicroHours: 0,
        usedShortcut: shortcutEligible,
        maxRainProbPct: null,
        label: 'conditions unknown (no hourly weather)',
      },
    };
  }

  const series = sunFactorSeries(hourly, terrace.lat, terrace.lon);
  if (series.source === 'unknown') {
    return {
      error: {
        state: 'unknown',
        bestSingleMicroHours: 0,
        usedShortcut: shortcutEligible,
        maxRainProbPct: null,
        label: 'conditions unknown (missing DNI and cloud cover)',
      },
    };
  }

  const startIdx = Math.floor((startMs - bounds.startOfDayMs) / DHOOP_GRID_STEP_MS);
  const endIdx = Math.ceil((endMs - bounds.startOfDayMs) / DHOOP_GRID_STEP_MS);
  const g0 = bounds.startOfDayMs + startIdx * DHOOP_GRID_STEP_MS;
  const numSteps = Math.max(1, endIdx - startIdx);

  const gridTimes: number[] = [];
  for (let k = 0; k <= numSteps; k++) {
    gridTimes.push(g0 + k * DHOOP_GRID_STEP_MS);
  }

  const prefixes: number[][] = Array.from({ length: cells.length }, () => new Array<number>(numSteps + 1).fill(0));
  let maxRainProbPct: number | null = null;
  let rainUncovered = false;

  for (let k = 0; k < numSteps; k++) {
    const tStart = gridTimes[k];
    const tEnd = gridTimes[k + 1];
    const sliceStart = Math.max(startMs, tStart);
    const sliceEnd = Math.min(endMs, tEnd);
    const tSample = sliceEnd > sliceStart ? (sliceStart + sliceEnd) / 2 : (tStart + tEnd) / 2;

    const pt = lookupHourlySunFactor(series, tSample);
    const rawH: HourlyWeather | null = lookupHourlyWeather(hourly, tSample);
    if (!pt || !rawH) {
      return {
        error: {
          state: 'unknown',
          bestSingleMicroHours: 0,
          usedShortcut: shortcutEligible,
          maxRainProbPct,
          label: 'conditions unknown (weather does not cover entire drying window)',
        },
      };
    }

    if (typeof rawH.precipProbPct === 'number' && Number.isFinite(rawH.precipProbPct)) {
      if (maxRainProbPct === null || rawH.precipProbPct > maxRainProbPct) {
        maxRainProbPct = rawH.precipProbPct;
      }
    } else {
      rainUncovered = true;
    }

    const tMid = (tStart + tEnd) / 2;
    const pos = solarPosition(tMid, terrace.lat, terrace.lon);
    const sinH = pos.altitudeDeg > 5 ? Math.sin(pos.altitudeRad) : 0;
    const stepContribution = pt.zeroWeight ? 0 : sinH * pt.sunFactor * HOURS_PER_GRID_STEP;

    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      const lit =
        stepContribution > 0 &&
        isPointSunlit([cell.x, cell.y, 0], pos.altitudeDeg, pos.compassBearingDeg, terrace.rotationDeg, terrace.boxes);
      prefixes[c][k + 1] = prefixes[c][k] + (lit ? stepContribution : 0);
    }
  }

  let bestSingleIdx = 0;
  let bestSingleMicroHours = -1;
  for (let c = 0; c < cells.length; c++) {
    const score = exposureMicroHours(prefixes[c], g0, startMs, endMs);
    if (score > bestSingleMicroHours) {
      bestSingleMicroHours = score;
      bestSingleIdx = c;
    }
  }

  const moveTimes = buildMoveCandidates(gridTimes, startMs, endMs, helperSlots);
  const minMoveGainMicro = Math.round((input.minMoveGainHours ?? DHOOP_DEFAULT_MIN_MOVE_GAIN_HOURS) * MICRO_PER_HOUR);
  const usefulSunMicro = Math.round((input.usefulSunThresholdHours ?? DHOOP_DEFAULT_USEFUL_SUN_HOURS) * MICRO_PER_HOUR);

  return {
    cells,
    prefixes,
    g0,
    startMs,
    endMs,
    moveTimes,
    bestSingleCellId: cells[bestSingleIdx].id,
    bestSingleMicroHours,
    shortcutEligible,
    maxRainProbPct,
    rainUncovered,
    weatherSource: series.source,
    minMoveGainMicro,
    usefulSunMicro,
  };
}

function finalizeDhoopResult(prepared: PreparedDhoop, outcome: SearchOutcome, usedShortcut: boolean): DhoopResult {
  const fallbackSuffix = prepared.weatherSource === 'cloud_fallback' ? ' — cloud fallback, fog not captured' : '';
  const rainNote = prepared.rainUncovered ? ' (precipitation probability missing for part of window)' : '';

  // Rain overrides the score (spec 10.3): >= 60% avoid, >= 40% warn.
  if (prepared.maxRainProbPct !== null && prepared.maxRainProbPct >= DHOOP_RAIN_AVOID_PCT) {
    return {
      state: 'rain_avoid',
      bestSingleCellId: outcome.bestSingleCellId,
      bestSingleMicroHours: outcome.bestSingleMicroHours,
      usedShortcut,
      maxRainProbPct: prepared.maxRainProbPct,
      label: `avoid leaving clothes out (rain risk ${prepared.maxRainProbPct}%)${fallbackSuffix}`,
    };
  }

  if (prepared.maxRainProbPct !== null && prepared.maxRainProbPct >= DHOOP_RAIN_WARN_PCT) {
    return {
      state: 'rain_warn',
      bestSingleCellId: outcome.bestSingleCellId,
      bestSingleMicroHours: outcome.bestSingleMicroHours,
      move: outcome.bestAchievableMicroHours >= prepared.usefulSunMicro ? outcome.bestMove : undefined,
      usedShortcut,
      maxRainProbPct: prepared.maxRainProbPct,
      label: `rain warning (${prepared.maxRainProbPct}% chance)${fallbackSuffix}`,
    };
  }

  if (outcome.bestAchievableMicroHours <= 0) {
    return {
      state: 'zero',
      bestSingleCellId: outcome.bestSingleCellId,
      bestSingleMicroHours: 0,
      usedShortcut,
      maxRainProbPct: prepared.maxRainProbPct,
      label: `no direct sun modelled in drying window${fallbackSuffix}${rainNote}`,
    };
  }

  if (outcome.bestAchievableMicroHours < prepared.usefulSunMicro) {
    return {
      state: 'no_useful_sun',
      bestSingleCellId: outcome.bestSingleCellId,
      bestSingleMicroHours: outcome.bestSingleMicroHours,
      usedShortcut,
      maxRainProbPct: prepared.maxRainProbPct,
      label: `no useful sun (< ${(prepared.usefulSunMicro / MICRO_PER_HOUR).toFixed(2)} effective sun hours; no move recommended)${fallbackSuffix}${rainNote}`,
    };
  }

  if (outcome.bestMove) {
    const gainHours = (outcome.bestMove.gainMicroHours / MICRO_PER_HOUR).toFixed(2);
    return {
      state: 'ok',
      bestSingleCellId: outcome.bestSingleCellId,
      bestSingleMicroHours: outcome.bestSingleMicroHours,
      move: outcome.bestMove,
      usedShortcut,
      maxRainProbPct: prepared.maxRainProbPct,
      label: `move ${outcome.bestMove.fromCellId} → ${outcome.bestMove.toCellId} (+${gainHours} eff. sun h)${fallbackSuffix}${rainNote}`,
    };
  }

  const singleHours = (outcome.bestSingleMicroHours / MICRO_PER_HOUR).toFixed(2);
  return {
    state: 'ok',
    bestSingleCellId: outcome.bestSingleCellId,
    bestSingleMicroHours: outcome.bestSingleMicroHours,
    usedShortcut,
    maxRainProbPct: prepared.maxRainProbPct,
    label: `keep on ${outcome.bestSingleCellId} (${singleHours} eff. sun h)${fallbackSuffix}${rainNote}`,
  };
}

/**
 * Exact DhoopShift drying planner (spec 10.3).
 * Uses the one-step shortcut when usable-cell bounding diagonal <= 336 m,
 * otherwise runs the exact exhaustive search.
 */
export function dhoopShiftPlan(input: DhoopInput): DhoopResult {
  const prep = prepareDhoop(input);
  if ('error' in prep) {
    return prep.error;
  }

  const outcome = prep.shortcutEligible
    ? searchShortcut(
        prep.cells,
        prep.prefixes,
        prep.g0,
        prep.startMs,
        prep.endMs,
        prep.moveTimes,
        prep.bestSingleCellId,
        prep.bestSingleMicroHours,
        prep.minMoveGainMicro,
      )
    : searchExhaustive(
        prep.cells,
        prep.prefixes,
        prep.g0,
        prep.startMs,
        prep.endMs,
        prep.moveTimes,
        input.helperSlots,
        prep.bestSingleCellId,
        prep.bestSingleMicroHours,
        prep.minMoveGainMicro,
      );

  return finalizeDhoopResult(prep, outcome, prep.shortcutEligible);
}

/**
 * Test helper: run both one-step shortcut and exhaustive search on the same prepared input
 * to verify exact equality including tie-breaks (spec 10.3 & 14).
 */
export function compareDhoopStrategies(input: DhoopInput): {
  shortcutEligible: boolean;
  shortcut: SearchOutcome | DhoopResult;
  exhaustive: SearchOutcome | DhoopResult;
} {
  const prep = prepareDhoop(input);
  if ('error' in prep) {
    return {
      shortcutEligible: prep.error.usedShortcut,
      shortcut: prep.error,
      exhaustive: prep.error,
    };
  }
  const shortcut = searchShortcut(
    prep.cells,
    prep.prefixes,
    prep.g0,
    prep.startMs,
    prep.endMs,
    prep.moveTimes,
    prep.bestSingleCellId,
    prep.bestSingleMicroHours,
    prep.minMoveGainMicro,
  );
  const exhaustive = searchExhaustive(
    prep.cells,
    prep.prefixes,
    prep.g0,
    prep.startMs,
    prep.endMs,
    prep.moveTimes,
    input.helperSlots,
    prep.bestSingleCellId,
    prep.bestSingleMicroHours,
    prep.minMoveGainMicro,
  );
  return { shortcutEligible: prep.shortcutEligible, shortcut, exhaustive };
}
