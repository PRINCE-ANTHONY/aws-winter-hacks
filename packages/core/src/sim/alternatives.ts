import type { AlternativeOption, JourneyState } from '@winterwise/contracts';
import { simulateJourneyDetailed } from './journey';

export interface AlternativeCandidateInput {
  readonly id: string;
  readonly label: string;
  readonly source: AlternativeOption['source'];
  readonly stopIds: readonly string[];
  readonly serviceIds?: readonly string[];
  readonly googleOnly?: boolean;
  readonly state?: JourneyState;
  /** Optional precomputed score for deterministic unit tests (bypasses simulation). */
  readonly precomputedP?: number;
  readonly precomputedMeanSuccessArrivalMs?: number;
}

export interface ScoreAlternativesInput {
  readonly pStay: number;
  readonly isPlanLost: boolean;
  readonly providerFailed: boolean;
  readonly candidates: readonly AlternativeCandidateInput[];
  readonly trials?: number;
}

export interface ScoreAlternativesResult {
  readonly status: 'ok' | 'no_matches' | 'provider_failure';
  readonly alternatives: AlternativeOption[];
  readonly late: AlternativeOption[];
}

const EPS = 1e-12;

function dedupeKey(c: AlternativeCandidateInput): string {
  const stops = c.stopIds.join('|');
  const services = (c.serviceIds ?? [c.id]).join('|');
  return `${stops}::${services}`;
}

/**
 * Spec 8.5 alternatives scoring, deduplication, qualification, and ranking:
 * - Deduplicates by stop + service sequence.
 * - Qualifies at P_alt >= 0.70 (inclusive).
 * - When plan is NOT Lost, must also beat staying by >= 10 points (P_alt - P_stay >= 0.10).
 * - When plan IS Lost, only the 70% rule applies.
 * - Ranked by probability desc, mean successful arrival asc, stable id asc.
 * - Shows 0..3 qualifying options; NEVER pads. Late options form a separate group.
 */
export function scoreAndRankAlternatives(input: ScoreAlternativesInput): ScoreAlternativesResult {
  if (input.providerFailed) {
    return { status: 'provider_failure', alternatives: [], late: [] };
  }

  const seen = new Set<string>();
  const qualifying: AlternativeOption[] = [];
  const late: AlternativeOption[] = [];
  const trials = input.trials ?? 2000;

  for (const cand of input.candidates) {
    const key = dedupeKey(cand);
    if (seen.has(key)) continue;
    seen.add(key);

    let pOnTime: number;
    let meanSuccessArrivalMs: number | undefined;

    if (cand.precomputedP !== undefined) {
      pOnTime = cand.precomputedP;
      meanSuccessArrivalMs = cand.precomputedMeanSuccessArrivalMs;
    } else if (cand.state) {
      const sim = simulateJourneyDetailed(cand.state, trials);
      pOnTime = sim.lowerBound;
      meanSuccessArrivalMs = sim.meanSuccessArrivalMs;
    } else {
      continue;
    }

    const meets70 = pOnTime >= 0.7 - EPS;
    const meetsMarginOverStay = input.isPlanLost || pOnTime - input.pStay >= 0.1 - EPS;
    const qualifies = meets70 && meetsMarginOverStay;

    const option: AlternativeOption = {
      id: cand.id,
      label: cand.label,
      source: cand.source,
      pOnTime,
      meanSuccessArrivalMs,
      qualifies,
      late: !qualifies,
      googleOnly: cand.googleOnly ?? false,
      stopIds: [...cand.stopIds],
    };

    if (qualifies) qualifying.push(option);
    else late.push(option);
  }

  const comparator = (a: AlternativeOption, b: AlternativeOption): number => {
    if (b.pOnTime !== a.pOnTime) return b.pOnTime - a.pOnTime;
    const ma = a.meanSuccessArrivalMs ?? Number.POSITIVE_INFINITY;
    const mb = b.meanSuccessArrivalMs ?? Number.POSITIVE_INFINITY;
    if (ma !== mb) return ma - mb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };

  qualifying.sort(comparator);
  late.sort(comparator);

  if (qualifying.length === 0 && late.length === 0) {
    return { status: 'no_matches', alternatives: [], late: [] };
  }

  return {
    status: 'ok',
    alternatives: qualifying.slice(0, 3),
    late,
  };
}
