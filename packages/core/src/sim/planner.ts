import {
  MODEL_VERSION,
  type CandidateResult,
  type DatedDepartures,
  type LegDef,
  type Outcome,
  type PlanInput,
  type PlanResult,
  type Transfer,
} from '@winterwise/contracts';
import {
  assertValidTriangle,
  copulaZ,
  fogFactorG,
  gtfsBusTriangle,
  liveEtaBusTriangle,
  minutesToMs,
  railDelayTriangle,
  roadLegTriangle,
  triangularInv,
  type Triangle,
} from './distributions';
import { deriveStreamKey, drawStandardNormal, drawUniform, normalCdf } from './rng';

const MINUTE_MS = 60_000;
const DEFAULT_TRIALS = 5000;
const BASE_WINDOW_MIN = 120;
const WIDEN_STEP_MIN = 60;
const MAX_WINDOW_MIN = 360;

export interface TimetableWithOptionalArrivals extends DatedDepartures {
  arrivalsMs?: number[];
}

export interface MergedTimetable {
  readonly departuresMs: number[];
  readonly arrivalsMs?: number[];
  readonly coverageEndMs: number;
}

export type BoardingResult =
  | { readonly status: 'BOARDED'; readonly departureMs: number; readonly index: number }
  | { readonly status: 'LATE' }
  | { readonly status: 'UNKNOWN' };

/**
 * Merges one or more DatedDepartures entries for the same leg (e.g. previous-day + current-day service).
 */
export function mergeTimetables(entries: readonly DatedDepartures[]): MergedTimetable | null {
  if (entries.length === 0) return null;

  const pairs: Array<{ dep: number; arr?: number }> = [];
  let hasAnyArrivals = false;
  let allHaveArrivals = true;
  let coverageEndMs = Number.NEGATIVE_INFINITY;

  for (const rawEntry of entries) {
    const entry = rawEntry as TimetableWithOptionalArrivals;
    if (entry.coverageEndMs > coverageEndMs) coverageEndMs = entry.coverageEndMs;
    if (entry.arrivalsMs !== undefined) {
      if (entry.arrivalsMs.length !== entry.departuresMs.length) {
        throw new RangeError(
          `Timetable ${entry.legId}: arrivalsMs length (${entry.arrivalsMs.length}) must match departuresMs length (${entry.departuresMs.length})`,
        );
      }
      hasAnyArrivals = true;
    } else {
      allHaveArrivals = false;
    }
    for (let i = 0; i < entry.departuresMs.length; i++) {
      const dep = entry.departuresMs[i];
      const arr = entry.arrivalsMs?.[i];
      if (arr !== undefined && arr < dep) {
        throw new RangeError(`Timetable ${entry.legId}: arrival (${arr}) precedes departure (${dep})`);
      }
      pairs.push({ dep, arr });
    }
  }

  pairs.sort((a, b) => a.dep - b.dep);
  const useArrivals = hasAnyArrivals && allHaveArrivals;

  return {
    departuresMs: pairs.map((p) => p.dep),
    arrivalsMs: useArrivals ? pairs.map((p) => p.arr as number) : undefined,
    coverageEndMs,
  };
}

/**
 * Shared boarding rule used by both FogBudget planner (7.2) and Fog Mode tracker (8.3).
 * - ready > coverageEnd -> UNKNOWN
 * - first departure >= ready -> BOARDED (waiting counts; equality boards)
 * - no departure >= ready and cutoff <= coverageEnd -> LATE (last service missed)
 * - no departure >= ready and cutoff > coverageEnd -> UNKNOWN
 */
export function boardTimetable(
  readyMs: number,
  cutoffMs: number,
  timetable: Pick<MergedTimetable, 'departuresMs' | 'coverageEndMs'> | null,
): BoardingResult {
  if (!timetable || readyMs > timetable.coverageEndMs) {
    return { status: 'UNKNOWN' };
  }
  const deps = timetable.departuresMs;
  let lo = 0;
  let hi = deps.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (deps[mid] < readyMs) lo = mid + 1;
    else hi = mid;
  }
  if (lo < deps.length) {
    return { status: 'BOARDED', departureMs: deps[lo], index: lo };
  }
  return cutoffMs <= timetable.coverageEndMs ? { status: 'LATE' } : { status: 'UNKNOWN' };
}

function validatePlanInput(input: PlanInput): void {
  if (!Number.isFinite(input.nowMs) || !Number.isFinite(input.targetMs)) {
    throw new RangeError('PlanInput nowMs and targetMs must be finite');
  }
  if (!Number.isFinite(input.campusBufferMin) || input.campusBufferMin < 0) {
    throw new RangeError(`campusBufferMin must be finite and >= 0, got ${input.campusBufferMin}`);
  }
  if (!Number.isFinite(input.marginMin) || input.marginMin < 0) {
    throw new RangeError(`marginMin must be finite and >= 0, got ${input.marginMin}`);
  }
  if (!Number.isFinite(input.w) || input.w < 0 || input.w > 0.5) {
    throw new RangeError(`weather factor w must be in [0, 0.5], got ${input.w}`);
  }
  if (input.trials !== undefined && (!Number.isInteger(input.trials) || input.trials < 1)) {
    throw new RangeError(`trials must be a positive integer, got ${input.trials}`);
  }
  for (const t of input.transfers) {
    assertValidTriangle(t.minMin, t.typMin, t.maxMin);
  }
  for (const leg of input.legs) {
    if (leg.source === 'road_drive') {
      if (leg.ephemeralM !== undefined && leg.ephemeralMaxM !== undefined) {
        roadLegTriangle(leg.ephemeralM, leg.ephemeralMaxM, legDriveFactor(leg));
      }
    }
    if (leg.source === 'metro' || leg.source === 'train') {
      railDelayTriangle(leg.source, leg.delayTypMin, leg.delayMaxMin);
    }
    if (leg.scheduledDurationMin !== undefined && (!Number.isFinite(leg.scheduledDurationMin) || leg.scheduledDurationMin < 0)) {
      throw new RangeError(`Leg ${leg.legId}: scheduledDurationMin must be >= 0`);
    }
    if (leg.liveEtaMin !== undefined && (!Number.isFinite(leg.liveEtaMin) || leg.liveEtaMin < 0)) {
      throw new RangeError(`Leg ${leg.legId}: liveEtaMin must be >= 0`);
    }
    if (leg.headwayMin !== undefined && (!Number.isFinite(leg.headwayMin) || leg.headwayMin < 0)) {
      throw new RangeError(`Leg ${leg.legId}: headwayMin must be >= 0`);
    }
  }
}

export function legDriveFactor(leg: LegDef): number {
  return leg.mode === 'bus' && leg.busRawDriveFactor !== false ? 1.5 : 1;
}

function orderLegs(legs: readonly LegDef[]): LegDef[] {
  if (legs.length <= 1) return [...legs];
  const orders = new Set(legs.map((l) => l.order));
  if (orders.size === legs.length) {
    return [...legs].sort((a, b) => a.order - b.order);
  }
  return [...legs];
}

function typicalLegDurationMin(leg: LegDef, w: number): number {
  switch (leg.source) {
    case 'walk':
      return leg.scheduledDurationMin ?? 0;
    case 'road_drive': {
      if (leg.ephemeralM === undefined || leg.ephemeralMaxM === undefined) return 0;
      return roadLegTriangle(leg.ephemeralM, leg.ephemeralMaxM, legDriveFactor(leg)).mode * (1 + w);
    }
    case 'gtfs_bus':
      return (leg.scheduledDurationMin ?? 0) * (1 + w);
    case 'live_eta_bus':
      return leg.liveEtaMin ?? 0;
    case 'metro':
    case 'train': {
      const delayTri = railDelayTriangle(leg.source, leg.delayTypMin, leg.delayMaxMin);
      return (leg.scheduledDurationMin ?? 0) + delayTri.mode;
    }
    case 'headway_only':
      return 0.5 * (leg.headwayMin ?? 0) + (leg.scheduledDurationMin ?? 0);
  }
}

interface PreparedLeg {
  readonly leg: LegDef;
  readonly timetable: MergedTimetable | null;
  readonly transferFromPrev: Transfer | null;
  readonly transferMs: Float64Array | null;
  /** Precomputed duration ms per trial for legs with fixed triangle parameters; null for variable/unknown. */
  readonly fixedDurationMs: Float64Array | null;
  /** Precomputed copula uniform u in (0, 1) for gtfs_bus legs (handles per-departure arrivalsMs). */
  readonly busCopulaU: Float64Array | null;
  /** Precomputed rail delay ms per trial (G * Triangular(0, typ, max)). */
  readonly railDelayMs: Float64Array | null;
  /** Precomputed headway wait ms per trial (U(0, headwayMin)). */
  readonly headwayWaitMs: Float64Array | null;
  readonly missing: boolean;
}

function prepareLegs(
  legs: readonly LegDef[],
  transfers: readonly Transfer[],
  timetables: readonly DatedDepartures[],
  seed: string,
  w: number,
  trials: number,
): PreparedLeg[] {
  const ttByLeg = new Map<string, DatedDepartures[]>();
  for (const tt of timetables) {
    const existing = ttByLeg.get(tt.legId);
    if (existing) existing.push(tt);
    else ttByLeg.set(tt.legId, [tt]);
  }

  const transferMap = new Map<string, Transfer>();
  for (const t of transfers) {
    transferMap.set(`${t.fromLegId}->${t.toLegId}`, t);
  }

  const needsCommon = legs.some(
    (l) => l.source === 'road_drive' || l.source === 'gtfs_bus' || l.source === 'metro' || l.source === 'train',
  );
  let zCommon: Float64Array | null = null;
  let fogG: Float64Array | null = null;
  if (needsCommon) {
    const commonKey = deriveStreamKey(MODEL_VERSION, seed, '_common', 'common');
    zCommon = new Float64Array(trials);
    fogG = new Float64Array(trials);
    for (let i = 0; i < trials; i++) {
      const zc = drawStandardNormal(commonKey, i);
      zCommon[i] = zc;
      fogG[i] = fogFactorG(zc);
    }
  }

  const prepared: PreparedLeg[] = [];
  for (let idx = 0; idx < legs.length; idx++) {
    const leg = legs[idx];
    const ttEntries = ttByLeg.get(leg.legId) ?? [];
    const timetable = mergeTimetables(ttEntries);
    const transferFromPrev = idx > 0 ? transferMap.get(`${legs[idx - 1].legId}->${leg.legId}`) ?? null : null;

    let transferMs: Float64Array | null = null;
    if (transferFromPrev) {
      const tKey = deriveStreamKey(
        MODEL_VERSION,
        seed,
        `${transferFromPrev.fromLegId}->${transferFromPrev.toLegId}`,
        'transfer',
      );
      transferMs = new Float64Array(trials);
      const isConst = transferFromPrev.minMin === transferFromPrev.maxMin;
      const constMs = minutesToMs(transferFromPrev.minMin);
      for (let i = 0; i < trials; i++) {
        transferMs[i] = isConst
          ? constMs
          : minutesToMs(
              triangularInv(drawUniform(tKey, i), transferFromPrev.minMin, transferFromPrev.typMin, transferFromPrev.maxMin),
            );
      }
    }

    let fixedDurationMs: Float64Array | null = null;
    let busCopulaU: Float64Array | null = null;
    let railDelayMs: Float64Array | null = null;
    let headwayWaitMs: Float64Array | null = null;
    let missing = false;

    if (leg.source === 'walk') {
      if (leg.scheduledDurationMin === undefined) {
        missing = true;
      } else {
        const ms = minutesToMs(leg.scheduledDurationMin);
        fixedDurationMs = new Float64Array(trials);
        fixedDurationMs.fill(ms);
      }
    } else if (leg.source === 'road_drive') {
      if (leg.ephemeralM === undefined || leg.ephemeralMaxM === undefined) {
        missing = true;
      } else {
        const tri: Triangle = roadLegTriangle(leg.ephemeralM, leg.ephemeralMaxM, legDriveFactor(leg));
        fixedDurationMs = new Float64Array(trials);
        if (tri.high === tri.low) {
          fixedDurationMs.fill(minutesToMs(tri.low * (1 + w)));
        } else {
          const legKey = deriveStreamKey(MODEL_VERSION, seed, leg.legId, 'duration');
          const zc = zCommon as Float64Array;
          for (let i = 0; i < trials; i++) {
            const u = normalCdf(copulaZ(zc[i], drawStandardNormal(legKey, i)));
            fixedDurationMs[i] = minutesToMs(triangularInv(u, tri.low, tri.mode, tri.high) * (1 + w));
          }
        }
      }
    } else if (leg.source === 'gtfs_bus') {
      const hasPerDepArrivals = Boolean(timetable?.arrivalsMs);
      if (!hasPerDepArrivals && leg.scheduledDurationMin === undefined) {
        missing = true;
      } else {
        const legKey = deriveStreamKey(MODEL_VERSION, seed, leg.legId, 'duration');
        const zc = zCommon as Float64Array;
        busCopulaU = new Float64Array(trials);
        for (let i = 0; i < trials; i++) {
          busCopulaU[i] = normalCdf(copulaZ(zc[i], drawStandardNormal(legKey, i)));
        }
        if (!hasPerDepArrivals) {
          const tri = gtfsBusTriangle(leg.scheduledDurationMin as number);
          fixedDurationMs = new Float64Array(trials);
          if (tri.high === tri.low) {
            fixedDurationMs.fill(minutesToMs(tri.low * (1 + w)));
          } else {
            for (let i = 0; i < trials; i++) {
              fixedDurationMs[i] = minutesToMs(triangularInv(busCopulaU[i], tri.low, tri.mode, tri.high) * (1 + w));
            }
          }
        }
      }
    } else if (leg.source === 'live_eta_bus') {
      if (leg.liveEtaMin === undefined) {
        missing = true;
      } else {
        const tri = liveEtaBusTriangle(leg.liveEtaMin);
        const legKey = deriveStreamKey(MODEL_VERSION, seed, leg.legId, 'duration');
        fixedDurationMs = new Float64Array(trials);
        if (tri.high === tri.low) {
          fixedDurationMs.fill(minutesToMs(tri.low));
        } else {
          for (let i = 0; i < trials; i++) {
            fixedDurationMs[i] = minutesToMs(triangularInv(drawUniform(legKey, i), tri.low, tri.mode, tri.high));
          }
        }
      }
    } else if (leg.source === 'metro' || leg.source === 'train') {
      if (leg.scheduledDurationMin === undefined) {
        missing = true;
      } else {
        const runMs = minutesToMs(leg.scheduledDurationMin);
        fixedDurationMs = new Float64Array(trials);
        fixedDurationMs.fill(runMs);

        const delayTri = railDelayTriangle(leg.source, leg.delayTypMin, leg.delayMaxMin);
        const delayKey = deriveStreamKey(MODEL_VERSION, seed, leg.legId, 'delay');
        const gArr = fogG as Float64Array;
        railDelayMs = new Float64Array(trials);
        for (let i = 0; i < trials; i++) {
          const baseDelay =
            delayTri.high === delayTri.low
              ? delayTri.low
              : triangularInv(drawUniform(delayKey, i), delayTri.low, delayTri.mode, delayTri.high);
          railDelayMs[i] = minutesToMs(gArr[i] * baseDelay);
        }

        if (!timetable && leg.headwayMin !== undefined) {
          const waitKey = deriveStreamKey(MODEL_VERSION, seed, leg.legId, 'wait');
          headwayWaitMs = new Float64Array(trials);
          for (let i = 0; i < trials; i++) {
            headwayWaitMs[i] = minutesToMs(drawUniform(waitKey, i) * leg.headwayMin);
          }
        }
      }
    } else if (leg.source === 'headway_only') {
      if (
        leg.headwayMin === undefined ||
        leg.scheduledDurationMin === undefined ||
        leg.operatingWindowMs === undefined
      ) {
        missing = true;
      } else {
        const runMs = minutesToMs(leg.scheduledDurationMin);
        fixedDurationMs = new Float64Array(trials);
        fixedDurationMs.fill(runMs);
        const waitKey = deriveStreamKey(MODEL_VERSION, seed, leg.legId, 'wait');
        headwayWaitMs = new Float64Array(trials);
        for (let i = 0; i < trials; i++) {
          headwayWaitMs[i] = minutesToMs(drawUniform(waitKey, i) * leg.headwayMin);
        }
      }
    }

    prepared.push({
      leg,
      timetable,
      transferFromPrev,
      transferMs,
      fixedDurationMs,
      busCopulaU,
      railDelayMs,
      headwayWaitMs,
      missing,
    });
  }

  return prepared;
}

function evaluateCandidate(
  departureMs: number,
  cutoffMs: number,
  prepared: readonly PreparedLeg[],
  w: number,
  trials: number,
): CandidateResult {
  let H = 0;
  let U = 0;
  const numLegs = prepared.length;

  for (let i = 0; i < trials; i++) {
    let cursor = departureMs;
    let status: 'OK' | 'LATE' | 'UNKNOWN' = 'OK';

    for (let k = 0; k < numLegs; k++) {
      const p = prepared[k];
      if (p.missing) {
        status = 'UNKNOWN';
        break;
      }
      if (p.transferMs) {
        cursor += p.transferMs[i];
      }

      const leg = p.leg;
      if (leg.source === 'headway_only') {
        const [winStart, winEnd] = leg.operatingWindowMs as [number, number];
        if (cursor < winStart || cursor > winEnd) {
          status = 'UNKNOWN';
          break;
        }
        cursor += (p.headwayWaitMs as Float64Array)[i] + (p.fixedDurationMs as Float64Array)[i];
      } else if (leg.source === 'gtfs_bus') {
        if (p.timetable) {
          const b = boardTimetable(cursor, cutoffMs, p.timetable);
          if (b.status !== 'BOARDED') {
            status = b.status;
            break;
          }
          if (p.timetable.arrivalsMs) {
            const schedMin = (p.timetable.arrivalsMs[b.index] - b.departureMs) / MINUTE_MS;
            const tri = gtfsBusTriangle(schedMin);
            const u = (p.busCopulaU as Float64Array)[i];
            const durMin = triangularInv(u, tri.low, tri.mode, tri.high) * (1 + w);
            cursor = b.departureMs + minutesToMs(durMin);
          } else {
            cursor = b.departureMs + (p.fixedDurationMs as Float64Array)[i];
          }
        } else {
          cursor += (p.fixedDurationMs as Float64Array)[i];
        }
      } else if (leg.source === 'metro' || leg.source === 'train') {
        if (p.timetable) {
          const b = boardTimetable(cursor, cutoffMs, p.timetable);
          if (b.status !== 'BOARDED') {
            status = b.status;
            break;
          }
          cursor =
            b.departureMs +
            (p.fixedDurationMs as Float64Array)[i] +
            (p.railDelayMs as Float64Array)[i];
        } else if (p.headwayWaitMs) {
          if (leg.operatingWindowMs) {
            const [winStart, winEnd] = leg.operatingWindowMs;
            if (cursor < winStart || cursor > winEnd) {
              status = 'UNKNOWN';
              break;
            }
          } else {
            status = 'UNKNOWN';
            break;
          }
          cursor +=
            p.headwayWaitMs[i] +
            (p.fixedDurationMs as Float64Array)[i] +
            (p.railDelayMs as Float64Array)[i];
        } else {
          cursor +=
            (p.fixedDurationMs as Float64Array)[i] +
            (p.railDelayMs as Float64Array)[i];
        }
      } else {
        // walk, road_drive, live_eta_bus: no extra delay term
        cursor += (p.fixedDurationMs as Float64Array)[i];
      }
    }

    if (status === 'UNKNOWN') {
      U++;
    } else if (status === 'OK' && cursor <= cutoffMs) {
      H++;
    }
    // LATE trials are counted in N only
  }

  return {
    departureMs,
    H,
    U,
    N: trials,
    L: H / trials,
    B: (H + U) / trials,
  };
}

function collectExactBoardingBoundaries(
  prepared: readonly PreparedLeg[],
  transfers: readonly Transfer[],
  w: number,
  sliceStartMs: number,
  sliceEndMs: number,
  includeEnd: boolean,
): number[] {
  const transferMap = new Map<string, Transfer>();
  for (const t of transfers) transferMap.set(`${t.fromLegId}->${t.toLegId}`, t);

  const boundaries: number[] = [];
  let precedingMin = 0;

  for (let idx = 0; idx < prepared.length; idx++) {
    const p = prepared[idx];
    if (idx > 0) {
      const tr = transferMap.get(`${prepared[idx - 1].leg.legId}->${p.leg.legId}`);
      if (tr) precedingMin += tr.typMin;
    }
    if (p.timetable) {
      const offsetMs = minutesToMs(precedingMin);
      for (const depMs of p.timetable.departuresMs) {
        const cand = depMs - offsetMs;
        if (cand >= sliceStartMs && (includeEnd ? cand <= sliceEndMs : cand < sliceEndMs)) {
          boundaries.push(cand);
        }
      }
    }
    precedingMin += typicalLegDurationMin(p.leg, w);
  }

  return boundaries;
}

function buildSliceCandidates(
  nowMs: number,
  sliceStartMs: number,
  sliceEndMs: number,
  includeEnd: boolean,
  prepared: readonly PreparedLeg[],
  transfers: readonly Transfer[],
  w: number,
): number[] {
  const set = new Set<number>();
  for (let t = sliceStartMs; t < sliceEndMs; t += MINUTE_MS) {
    set.add(t);
  }
  if (includeEnd) set.add(sliceEndMs);

  for (const b of collectExactBoardingBoundaries(prepared, transfers, w, sliceStartMs, sliceEndMs, includeEnd)) {
    set.add(b);
  }

  if (sliceStartMs === nowMs + MINUTE_MS) {
    set.add(nowMs);
  }

  return [...set].sort((a, b) => a - b);
}

/**
 * Frozen contract signature (docs/CONTRACT.md section 2).
 * Evaluates departure candidates across [max(now + 1 min, cutoff - 2 h), cutoff],
 * widening in 60-minute steps down to max(now + 1 min, cutoff - 6 h) when no candidate passes 95%.
 * Adds d = now only when the window touches the present (ws === now + 1 min),
 * or when 0 < cutoff - now < 1 min.
 */
export function evaluateCandidates(input: PlanInput): CandidateResult[] {
  validatePlanInput(input);
  const cutoffMs = input.targetMs - minutesToMs(input.campusBufferMin);
  if (cutoffMs <= input.nowMs) return [];

  const trials = input.trials ?? DEFAULT_TRIALS;
  const orderedLegs = orderLegs(input.legs);
  const prepared = prepareLegs(orderedLegs, input.transfers, input.timetables, input.seed, input.w, trials);

  // Edge case: deadline is strictly in the future, less than 1 minute away
  if (cutoffMs < input.nowMs + MINUTE_MS) {
    return [evaluateCandidate(input.nowMs, cutoffMs, prepared, input.w, trials)];
  }

  const minWs = Math.max(input.nowMs + MINUTE_MS, cutoffMs - MAX_WINDOW_MIN * MINUTE_MS);
  const initialWs = Math.max(input.nowMs + MINUTE_MS, cutoffMs - BASE_WINDOW_MIN * MINUTE_MS);

  const initialTimes = buildSliceCandidates(
    input.nowMs,
    initialWs,
    cutoffMs,
    true,
    prepared,
    input.transfers,
    input.w,
  );
  let results = initialTimes.map((d) => evaluateCandidate(d, cutoffMs, prepared, input.w, trials));

  let hasPass95 = results.some((c) => c.L >= 0.95);
  let wsPrev = initialWs;

  while (!hasPass95 && wsPrev > minWs) {
    const wsNext = Math.max(minWs, wsPrev - WIDEN_STEP_MIN * MINUTE_MS);
    const sliceTimes = buildSliceCandidates(
      input.nowMs,
      wsNext,
      wsPrev,
      false,
      prepared,
      input.transfers,
      input.w,
    );
    const sliceResults = sliceTimes.map((d) => evaluateCandidate(d, cutoffMs, prepared, input.w, trials));
    if (sliceResults.some((c) => c.L >= 0.95)) hasPass95 = true;
    results = sliceResults.concat(results);
    wsPrev = wsNext;
  }

  // Ensure strictly sorted, deduplicated ascending output
  const dedup = new Map<number, CandidateResult>();
  for (const r of results) dedup.set(r.departureMs, r);
  return [...dedup.values()].sort((a, b) => a.departureMs - b.departureMs);
}

function fmtUtcHHMM(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16) + 'Z';
}

function roundTo5Pct(p: number): number {
  return Math.round(p * 20) * 5;
}

/**
 * Spec 7.2 display wording for UNKNOWN coverage.
 * Known-only rate H/(N-U) is strictly diagnostic and never used for decisions.
 */
export function formatConfidenceNote(candidate: CandidateResult): string {
  const unknownFrac = candidate.N > 0 ? candidate.U / candidate.N : 0;
  if (unknownFrac > 0.05) {
    const loPct = Math.round(candidate.L * 100);
    const hiPct = Math.round(candidate.B * 100);
    return `band [${loPct}%, ${hiPct}%] (lower bound, timetable coverage ends before arrival)`;
  }
  const rounded = roundTo5Pct(candidate.L);
  if (candidate.U > 0) {
    const uPct = Math.round(unknownFrac * 100);
    return `${rounded}% (includes ${uPct}% of trials beyond timetable coverage, counted as late)`;
  }
  return `${rounded}%`;
}

/**
 * Frozen contract signature (docs/CONTRACT.md section 2).
 * Pure decision function over CandidateResult[] with no monotonicity assumption.
 */
export function decide(
  results: CandidateResult[],
  input: PlanInput,
  p: 0.5 | 0.8 | 0.95,
): PlanResult {
  const cutoffMs = input.targetMs - minutesToMs(input.campusBufferMin);
  if (cutoffMs <= input.nowMs) {
    return {
      outcome: 'EMPTY_WINDOW',
      threshold: p,
      leaveBy: { '0.5': null, '0.8': null, '0.95': null },
      candidates: [],
      windowMs: [cutoffMs, cutoffMs],
      label: 'The arrival deadline has passed.',
    };
  }

  const defaultWs = Math.max(input.nowMs + MINUTE_MS, cutoffMs - BASE_WINDOW_MIN * MINUTE_MS);
  const windowStartMs = results.length > 0 ? Math.min(...results.map((c) => c.departureMs)) : Math.min(defaultWs, cutoffMs);
  const windowMs: [number, number] = [windowStartMs, cutoffMs];

  // Scan latest to earliest across ALL candidates (no monotone assumption).
  const latestPassing = (thr: number): CandidateResult | null => {
    let best: CandidateResult | null = null;
    for (const c of results) {
      if (c.L >= thr && (!best || c.departureMs > best.departureMs)) {
        best = c;
      }
    }
    return best;
  };

  const pass50 = latestPassing(0.5);
  const pass80 = latestPassing(0.8);
  const pass95 = latestPassing(0.95);
  const leaveBy: Record<'0.5' | '0.8' | '0.95', number | null> = {
    '0.5': pass50 ? pass50.departureMs : null,
    '0.8': pass80 ? pass80.departureMs : null,
    '0.95': pass95 ? pass95.departureMs : null,
  };

  const pset = results.filter((c) => c.L >= p);

  if (pset.length > 0) {
    const leaveByP = p === 0.5 ? (pass50 as CandidateResult) : p === 0.8 ? (pass80 as CandidateResult) : (pass95 as CandidateResult);
    const hasLaterThanNow = pset.some((c) => c.departureMs > input.nowMs);

    if (!hasLaterThanNow && pset.some((c) => c.departureMs === input.nowMs)) {
      const nowCand = pset.find((c) => c.departureMs === input.nowMs) as CandidateResult;
      return {
        outcome: 'LEAVE_NOW',
        threshold: p,
        chosenDepartureMs: nowCand.departureMs,
        leaveBy,
        candidates: results,
        windowMs,
        label: `Leave now; no margin available. (${formatConfidenceNote(nowCand)})`,
      };
    }

    if (p === 0.95 && input.marginMin > 0) {
      const safeLimitMs = leaveByP.departureMs - minutesToMs(input.marginMin);
      let safeBest: CandidateResult | null = null;
      for (const c of pset) {
        if (c.departureMs <= safeLimitMs && (!safeBest || c.departureMs > safeBest.departureMs)) {
          safeBest = c;
        }
      }
      if (!safeBest) {
        return {
          outcome: 'MARGIN_UNMET',
          threshold: p,
          leaveBy,
          candidates: results,
          windowMs,
          label: `leaveBy(95%) is ${fmtUtcHHMM(leaveByP.departureMs)}; requested ${input.marginMin}-min margin is not available.`,
        };
      }
      return {
        outcome: 'OK',
        threshold: p,
        chosenDepartureMs: safeBest.departureMs,
        leaveBy,
        candidates: results,
        windowMs,
        label: `Safe departure ${fmtUtcHHMM(safeBest.departureMs)} (${formatConfidenceNote(safeBest)}).`,
      };
    }

    return {
      outcome: 'OK',
      threshold: p,
      chosenDepartureMs: leaveByP.departureMs,
      leaveBy,
      candidates: results,
      windowMs,
      label: `Leave by ${fmtUtcHHMM(leaveByP.departureMs)} (${formatConfidenceNote(leaveByP)}).`,
    };
  }

  // No candidate passes p -> check NO_DATA, INDETERMINATE, NO_SERVICE, TARGET_UNMET in order.
  if (results.length > 0 && results.every((c) => c.U === c.N)) {
    return {
      outcome: 'NO_DATA',
      threshold: p,
      leaveBy,
      candidates: results,
      windowMs,
      label: 'No timetable or route data available for this window.',
    };
  }

  let bestIndet: CandidateResult | null = null;
  for (const c of results) {
    if (c.L < p && p <= c.B) {
      if (
        !bestIndet ||
        c.B > bestIndet.B ||
        (c.B === bestIndet.B && c.L > bestIndet.L) ||
        (c.B === bestIndet.B && c.L === bestIndet.L && c.departureMs > bestIndet.departureMs)
      ) {
        bestIndet = c;
      }
    }
  }
  if (bestIndet) {
    const loPct = Math.round(bestIndet.L * 100);
    const hiPct = Math.round(bestIndet.B * 100);
    return {
      outcome: 'INDETERMINATE',
      threshold: p,
      leaveBy,
      candidates: results,
      windowMs,
      label: `Evidence is insufficient at ${fmtUtcHHMM(bestIndet.departureMs)}: band [${loPct}%, ${hiPct}%] (lower bound, timetable coverage ends before arrival).`,
    };
  }

  if (results.length === 0 || results.every((c) => c.H === 0 && c.U === 0)) {
    const outcome: Outcome = 'NO_SERVICE';
    return {
      outcome,
      threshold: p,
      leaveBy,
      candidates: results,
      windowMs,
      label: 'No reachable service remains before the cutoff.',
    };
  }

  let bestL: CandidateResult = results[0];
  for (const c of results) {
    if (c.L > bestL.L || (c.L === bestL.L && c.departureMs > bestL.departureMs)) {
      bestL = c;
    }
  }
  const targetPct = Math.round(p * 100);
  const bestPct = Math.round(bestL.L * 100);
  const unknownFrac = bestL.N > 0 ? bestL.U / bestL.N : 0;
  const bestLabel =
    unknownFrac > 0.05
      ? `Cannot reach ${targetPct}%; best at ${fmtUtcHHMM(bestL.departureMs)} has ${formatConfidenceNote(bestL)}.`
      : `Cannot reach ${targetPct}%; leaving at ${fmtUtcHHMM(bestL.departureMs)} gives ${bestPct}%${bestL.U > 0 ? ` (${formatConfidenceNote(bestL)})` : ''}.`;
  return {
    outcome: 'TARGET_UNMET',
    threshold: p,
    leaveBy,
    candidates: results,
    windowMs,
    label: bestLabel,
  };
}
