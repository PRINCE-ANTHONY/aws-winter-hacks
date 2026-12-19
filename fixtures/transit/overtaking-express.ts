import type { DatedDepartures, PlanInput } from '../../packages/contracts/src';

/**
 * Synthetic overtaking-express fixture matching spec v3.7 §7.2 & §16 exactly:
 * - 5-min walk to stop
 * - Local bus leaves 08:00, arrives 08:55 (S = 55 min -> late for 08:40 cutoff)
 * - Express bus leaves 08:10, arrives 08:30 (S = 20 min -> on time for 08:40 cutoff)
 * - Leaving 07:55 boards local (late); leaving 07:56..08:05 boards express (on time).
 * Uses optional `arrivalsMs` extension pending P's REQ-1-to-P.md.
 */
const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';

export interface DatedDeparturesWithArrivals extends DatedDepartures {
  arrivalsMs?: number[];
}

export const overtakingExpressSynthetic: PlanInput & { timetables: DatedDeparturesWithArrivals[] } = {
  nowMs: ist(BASE_DATE, '07:45'),
  targetMs: ist(BASE_DATE, '08:40'),
  campusBufferMin: 0,
  marginMin: 0,
  w: 0,
  seed: 'fixture-overtaking-express-synthetic',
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
