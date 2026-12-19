import { describe, expect, it } from 'vitest';
import type { Freshness, JourneyState, Movement, PlanInput, ScheduleState } from '@winterwise/contracts';
import { railDelay } from '@winterwise/contracts/fixtures';
import {
  classifyBandLabel,
  decide,
  evaluateCandidates,
  evaluateStatusRule,
  journeyOnTime,
  scoreAndRankAlternatives,
} from '../../src/sim';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE = '2026-12-20';

describe('C6 edge catalog #1-#8 & spec section 16 verification', () => {
  it('150-seed parity: max |P(2000) - P(5000)| < 3 points and leaveBy(0.50) >= leaveBy(0.80) >= leaveBy(0.95) always', () => {
    // Use a multi-leg road + rail fixture where P(d) genuinely fluctuates around 95%
    const stochasticBase: PlanInput = {
      nowMs: ist(BASE, '07:00'),
      targetMs: ist(BASE, '08:40'),
      campusBufferMin: 10, // cutoff 08:30
      marginMin: 0,
      w: 0.12,
      seed: 's0',
      trials: 5000,
      legs: [
        {
          legId: 'car-leg',
          direction: 'outbound',
          order: 0,
          mode: 'car',
          source: 'road_drive',
          label: 'Car leg (synthetic)',
          ephemeralM: 18,
          ephemeralMaxM: 32,
        },
        {
          legId: 'metro-leg',
          direction: 'outbound',
          order: 1,
          mode: 'metro',
          source: 'metro',
          label: 'Metro leg (synthetic)',
          scheduledDurationMin: 20,
          delayTypMin: 1,
          delayMaxMin: 6,
        },
      ],
      transfers: [
        { fromLegId: 'car-leg', toLegId: 'metro-leg', minMin: 2, typMin: 4, maxMin: 7 },
      ],
      timetables: [
        {
          legId: 'metro-leg',
          serviceDate: BASE,
          departuresMs: [ist(BASE, '07:45'), ist(BASE, '07:55'), ist(BASE, '08:05')],
          coverageEndMs: ist(BASE, '12:00'),
          source: 'replay',
        },
      ],
    };

    let maxGap = 0;
    for (let s = 0; s < 150; s++) {
      const input = { ...stochasticBase, seed: `c6-seed-${s}` };
      const cands = evaluateCandidates(input);
      const plan = decide(cands, input, 0.95);

      const l50 = plan.leaveBy['0.5'];
      const l80 = plan.leaveBy['0.8'];
      const l95 = plan.leaveBy['0.95'];
      if (l95 !== null) expect(l80).not.toBeNull();
      if (l80 !== null) expect(l50).not.toBeNull();
      if (l50 !== null && l80 !== null) expect(l50).toBeGreaterThanOrEqual(l80);
      if (l80 !== null && l95 !== null) expect(l80).toBeGreaterThanOrEqual(l95);

      if (l95 !== null) {
        const planCand = cands.find((c) => c.departureMs === l95)!;
        const state: JourneyState = {
          nowMs: l95,
          targetMs: input.targetMs,
          campusBufferMin: input.campusBufferMin,
          seed: input.seed,
          w: input.w,
          legs: input.legs,
          transfers: input.transfers,
          timetables: input.timetables,
          currentLegIndex: 0,
          elapsedOnCurrentLegMin: 0,
          progress: { tripId: 't-150' },
          trackByLegId: {},
        };
        const trackRes = journeyOnTime(state, 2000);
        const gap = Math.abs(trackRes.p - planCand.L);
        if (gap > maxGap) maxGap = gap;
        expect(classifyBandLabel(trackRes.p)).not.toBe('At risk');
      }
    }
    expect(maxGap).toBeLessThanOrEqual(0.03);
  });

  it('reordering legs preserves bit-for-bit identical candidate results (counter-based RNG isolation)', () => {
    const rev = { ...railDelay, legs: [...railDelay.legs].reverse() };
    expect(evaluateCandidates(rev)).toEqual(evaluateCandidates(railDelay));
  });

  it('widening stops at 6 h cap and excludes d = now when window does not touch present', () => {
    const impossible: PlanInput = {
      nowMs: ist(BASE, '00:00'),
      targetMs: ist(BASE, '09:00'),
      campusBufferMin: 0, // cutoff 09:00; 6h cap = 03:00 (> 00:01)
      marginMin: 0,
      w: 0,
      seed: 'cap-6h',
      trials: 100,
      legs: [
        { legId: 'slow', direction: 'outbound', order: 0, mode: 'walk', source: 'walk', label: 'walk', scheduledDurationMin: 500 },
      ],
      transfers: [],
      timetables: [],
    };
    const cands = evaluateCandidates(impossible);
    const plan = decide(cands, impossible, 0.95);
    expect(plan.outcome).toBe('NO_SERVICE');
    expect(plan.windowMs[0]).toBe(ist(BASE, '03:00'));
    expect(cands.some((c) => c.departureMs === ist(BASE, '00:00'))).toBe(false);
  });

  it('produces NO_DATA end-to-end when all road legs lack ephemeral bounds', () => {
    const noDataInput: PlanInput = {
      nowMs: ist(BASE, '07:00'),
      targetMs: ist(BASE, '08:00'),
      campusBufferMin: 0,
      marginMin: 0,
      w: 0,
      seed: 'no-data-e2e',
      trials: 100,
      legs: [
        { legId: 'missing-road', direction: 'outbound', order: 0, mode: 'car', source: 'road_drive', label: 'car' },
      ],
      transfers: [],
      timetables: [],
    };
    const cands = evaluateCandidates(noDataInput);
    expect(decide(cands, noDataInput, 0.95).outcome).toBe('NO_DATA');
  });

  it('all 27 combos WITH inScheduledDwell=true obey Rule 1 > Rule 2 > Rule 3 precedence', () => {
    const freshnesses: Freshness[] = ['fresh', 'stale', 'lost'];
    const movements: Movement[] = ['moving', 'stationary', 'unknown'];
    const schedules: ScheduleState[] = ['on_time', 'delayed', 'unknown'];

    for (const freshness of freshnesses) {
      for (const movement of movements) {
        for (const schedule of schedules) {
          const r = evaluateStatusRule({
            freshness,
            movement,
            schedule,
            mode: 'bus',
            inScheduledDwell: true,
            stationaryBeyondDwellMin: 25,
          });
          if (freshness === 'lost') expect(r.rule).toBe(1);
          else if (freshness === 'stale') expect(r.rule).toBe(2);
          else if (movement === 'stationary') expect(r.rule).toBe(3);
          else if (movement === 'moving' && schedule === 'delayed') expect(r.rule).toBe(7);
          else if (movement === 'moving') expect(r.rule).toBe(8);
          else if (movement === 'unknown' && schedule === 'delayed') expect(r.rule).toBe(9);
          else expect(r.rule).toBe(10);
        }
      }
    }
  });

  it('ranks alternatives by pOnTime desc, meanSuccessArrivalMs asc, id asc, and caps output at 3', () => {
    const res = scoreAndRankAlternatives({
      pStay: 0.5,
      isPlanLost: false,
      providerFailed: false,
      candidates: [
        { id: 'z', label: 'z', source: 'gtfs_static', stopIds: ['z'], precomputedP: 0.9, precomputedMeanSuccessArrivalMs: 1000 },
        { id: 'b', label: 'b', source: 'gtfs_static', stopIds: ['b'], precomputedP: 0.9, precomputedMeanSuccessArrivalMs: 900 },
        { id: 'a', label: 'a', source: 'gtfs_static', stopIds: ['a'], precomputedP: 0.9, precomputedMeanSuccessArrivalMs: 900 },
        { id: 'best', label: 'best', source: 'gtfs_static', stopIds: ['best'], precomputedP: 0.95, precomputedMeanSuccessArrivalMs: 1200 },
        { id: 'fifth', label: 'fifth', source: 'gtfs_static', stopIds: ['fifth'], precomputedP: 0.85, precomputedMeanSuccessArrivalMs: 800 },
      ],
    });
    expect(res.alternatives.map((x) => x.id)).toEqual(['best', 'a', 'b']);
    expect(res.alternatives).toHaveLength(3);
    expect(res.late).toEqual([]);
  });
});
