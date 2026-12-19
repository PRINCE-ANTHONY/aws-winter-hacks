import { describe, expect, it } from 'vitest';
import type { CandidateResult, PlanInput } from '@winterwise/contracts';
import { lastServiceMissed, overtakingExpress, plan20000840, railDelay } from '@winterwise/contracts/fixtures';
import { overtakingExpressSynthetic } from '../../../../fixtures/transit/overtaking-express';
import { decide, evaluateCandidates, weatherFactor } from '../../src/sim';
import { boardTimetable, formatConfidenceNote } from '../../src/sim/planner';
import { gtfsBusTriangle, triangularMean } from '../../src/sim/distributions';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE = '2026-12-20';

describe('FogBudget planner, boarding, UNKNOWN/LATE, and all 8 outcomes (spec 3, 7.2, 16)', () => {
  it('handles section 3 / 20:00->08:40 fixture: finds 07:55 latest feasible (08:02 catches 08:30 -> late)', () => {
    const candidates = evaluateCandidates(plan20000840);
    const plan = decide(candidates, plan20000840, 0.95);
    expect(plan.outcome).toBe('OK');
    expect(plan.chosenDepartureMs).toBe(ist('2026-12-21', '07:55'));
    expect(plan.leaveBy['0.95']).toBe(ist('2026-12-21', '07:55'));
    expect(plan.leaveBy['0.8']).toBe(ist('2026-12-21', '07:55'));
    expect(plan.leaveBy['0.5']).toBe(ist('2026-12-21', '07:55'));

    const at0802 = candidates.find((c) => c.departureMs === ist('2026-12-21', '08:02'));
    expect(at0802).toBeDefined();
    expect(at0802!.L).toBe(0); // catches 08:30 bus -> arrives 08:52..08:59 > 08:30 cutoff
  });

  it('handles overtaking express: 07:55 boards local (late), 07:56..08:05 boards express (on time), margin never picks failing time', () => {
    const candidates = evaluateCandidates(overtakingExpressSynthetic);
    const byTime = new Map(candidates.map((c) => [c.departureMs, c]));

    expect(byTime.get(ist(BASE, '07:55'))?.L).toBe(0);
    for (let min = 56; min <= 59; min++) {
      expect(byTime.get(ist(BASE, `07:${min}`))?.L).toBe(1);
    }
    for (let min = 0; min <= 5; min++) {
      expect(byTime.get(ist(BASE, `08:0${min}`))?.L).toBe(1);
    }
    expect(byTime.get(ist(BASE, '08:06'))?.L).toBe(0);

    // onTime is NOT monotone: 07:55 (0) < 07:56 (1) > 08:06 (0)
    expect(byTime.get(ist(BASE, '07:55'))!.L).toBeLessThan(byTime.get(ist(BASE, '07:56'))!.L);

    // Margin of 10 min from leaveBy(0.95) = 08:05 yields 07:55 target -> 07:55 FAILS!
    // Spec 7.2: margin picks the latest passing candidate <= leaveBy - margin, so it MUST NOT pick 07:55!
    const withMargin: PlanInput = { ...overtakingExpressSynthetic, marginMin: 10 };
    const planMargin = decide(candidates, withMargin, 0.95);
    expect(planMargin.outcome).toBe('MARGIN_UNMET');
    expect(planMargin.leaveBy['0.95']).toBe(ist(BASE, '08:05'));
    expect(planMargin.chosenDepartureMs).toBeUndefined();

    // Margin of 9 min -> 08:05 - 9 = 07:56 (passes!)
    const withMargin9: PlanInput = { ...overtakingExpressSynthetic, marginMin: 9 };
    const planMargin9 = decide(candidates, withMargin9, 0.95);
    expect(planMargin9.outcome).toBe('OK');
    expect(planMargin9.chosenDepartureMs).toBe(ist(BASE, '07:56'));

    // Also verifies the official shared contract overtakingExpress fixture (CONTRACT_VERSION 1.1.0)
    const sharedCandidates = evaluateCandidates(overtakingExpress);
    const sharedByTime = new Map(sharedCandidates.map((c) => [c.departureMs, c]));
    expect(sharedByTime.get(ist(BASE, '07:55'))?.L).toBe(0);
    expect(sharedByTime.get(ist(BASE, '07:56'))?.L).toBe(1);
    expect(sharedByTime.get(ist(BASE, '08:05'))?.L).toBe(1);
    expect(sharedByTime.get(ist(BASE, '08:06'))?.L).toBe(0);
    expect(decide(sharedCandidates, { ...overtakingExpress, marginMin: 10 }, 0.95).outcome).toBe('MARGIN_UNMET');
    expect(decide(sharedCandidates, { ...overtakingExpress, marginMin: 9 }, 0.95).chosenDepartureMs).toBe(
      ist(BASE, '07:56'),
    );
  });

  it('widens window in 60-min steps up to 6 h when initial 2 h window has no passing candidate', () => {
    // cutoff 08:30, now 04:00, walk 10 min + constant road 145 min = 155 min -> latest feasible 05:55 (before initial 06:30!)
    const longInput: PlanInput = {
      nowMs: ist(BASE, '04:00'),
      targetMs: ist(BASE, '08:40'),
      campusBufferMin: 10,
      marginMin: 0,
      w: 0,
      seed: 'widen-test',
      trials: 500,
      legs: [
        {
          legId: 'walk-0',
          direction: 'outbound',
          order: 0,
          mode: 'walk',
          source: 'walk',
          label: 'walk',
          scheduledDurationMin: 10,
        },
        {
          legId: 'road-const',
          direction: 'outbound',
          order: 1,
          mode: 'car',
          source: 'road_drive',
          label: 'drive',
          ephemeralM: 145,
          ephemeralMaxM: 145, // constant!
        },
      ],
      transfers: [],
      timetables: [],
    };
    const candidates = evaluateCandidates(longInput);
    const plan = decide(candidates, longInput, 0.95);
    expect(plan.outcome).toBe('OK');
    expect(plan.chosenDepartureMs).toBe(ist(BASE, '05:55'));
    expect(plan.windowMs[0]).toBe(ist(BASE, '05:30')); // widened by one 60-min step from 06:30
  });

  it('reproduces LATE vs UNKNOWN rules (R5-7) across all 3 cases and equality at cutoff', () => {
    const tt = {
      legId: 'b1',
      serviceDate: BASE,
      departuresMs: [ist(BASE, '08:00'), ist(BASE, '08:10')],
      coverageEndMs: ist(BASE, '08:30'),
      source: 'gtfs_static' as const,
    };

    // Equality boards exact departure
    expect(boardTimetable(ist(BASE, '08:00'), ist(BASE, '09:00'), tt)).toEqual({
      status: 'BOARDED',
      departureMs: ist(BASE, '08:00'),
      index: 0,
    });
    // Case 1: ready > coverageEnd -> UNKNOWN
    expect(boardTimetable(ist(BASE, '08:31'), ist(BASE, '09:00'), tt)).toEqual({ status: 'UNKNOWN' });
    // Case 2: ready <= coverageEnd, no departure, cutoff <= coverageEnd -> LATE
    expect(boardTimetable(ist(BASE, '08:15'), ist(BASE, '08:30'), tt)).toEqual({ status: 'LATE' });
    // Case 3: ready <= coverageEnd, no departure, cutoff > coverageEnd -> UNKNOWN
    expect(boardTimetable(ist(BASE, '08:15'), ist(BASE, '08:31'), tt)).toEqual({ status: 'UNKNOWN' });

    // Arrival equality at cutoff counts as on time (H)
    const eqInput: PlanInput = {
      nowMs: ist(BASE, '07:50'),
      targetMs: ist(BASE, '08:10'),
      campusBufferMin: 10, // cutoff 08:00
      marginMin: 0,
      w: 0,
      seed: 'equality-cutoff',
      trials: 100,
      legs: [
        {
          legId: 'w-eq',
          direction: 'outbound',
          order: 0,
          mode: 'walk',
          source: 'walk',
          label: 'walk',
          scheduledDurationMin: 10,
        },
      ],
      transfers: [],
      timetables: [],
    };
    const eqRes = evaluateCandidates(eqInput);
    const atNow = eqRes.find((c) => c.departureMs === ist(BASE, '07:50'));
    expect(atNow?.L).toBe(1);
    expect(atNow?.H).toBe(100);
  });

  it('reproduces all 8 outcomes and enforces known-only rate is never a decision input', () => {
    const baseInput: PlanInput = {
      nowMs: ist(BASE, '07:00'),
      targetMs: ist(BASE, '08:40'),
      campusBufferMin: 10, // cutoff 08:30
      marginMin: 5,
      w: 0,
      seed: 'outcomes',
      trials: 100,
      legs: [],
      transfers: [],
      timetables: [],
    };
    const mk = (departureMs: number, H: number, U: number, N = 100): CandidateResult => ({
      departureMs,
      H,
      U,
      N,
      L: H / N,
      B: (H + U) / N,
    });

    // 1. EMPTY_WINDOW
    expect(decide([], { ...baseInput, nowMs: ist(BASE, '08:30') }, 0.95).outcome).toBe('EMPTY_WINDOW');

    // 2. OK
    const okRes = decide([mk(ist(BASE, '07:50'), 96, 0), mk(ist(BASE, '08:00'), 96, 0)], baseInput, 0.95);
    expect(okRes.outcome).toBe('OK');
    expect(okRes.chosenDepartureMs).toBe(ist(BASE, '07:50'));

    // 3. MARGIN_UNMET (08:00 passes 0.95, 07:55 is 5 min earlier? Wait only 07:58 and 08:00 pass -> margin 5 fails)
    const muRes = decide([mk(ist(BASE, '07:58'), 95, 0), mk(ist(BASE, '08:00'), 95, 0)], baseInput, 0.95);
    expect(muRes.outcome).toBe('MARGIN_UNMET');
    expect(muRes.leaveBy['0.95']).toBe(ist(BASE, '08:00'));

    // 4. LEAVE_NOW (Pset(p) = {now})
    const lnRes = decide([mk(ist(BASE, '07:00'), 96, 0), mk(ist(BASE, '07:01'), 50, 0)], baseInput, 0.95);
    expect(lnRes.outcome).toBe('LEAVE_NOW');
    expect(lnRes.chosenDepartureMs).toBe(ist(BASE, '07:00'));

    // 5. NO_DATA (every candidate has U = N)
    const ndRes = decide([mk(ist(BASE, '07:50'), 0, 100), mk(ist(BASE, '08:00'), 0, 100)], baseInput, 0.95);
    expect(ndRes.outcome).toBe('NO_DATA');

    // 6. INDETERMINATE (94 hits, 6 unknown -> known-only is 100%, L = 94%, B = 100%, fails 95%!)
    const indRes = decide([mk(ist(BASE, '07:50'), 94, 6), mk(ist(BASE, '08:00'), 90, 2)], baseInput, 0.95);
    expect(indRes.outcome).toBe('INDETERMINATE');
    expect(indRes.label).toMatch(/evidence is insufficient/i);
    expect(formatConfidenceNote(mk(ist(BASE, '07:50'), 94, 6))).toContain('lower bound');
    expect(formatConfidenceNote(mk(ist(BASE, '07:50'), 95, 5))).toContain('includes 5%');

    // 7. NO_SERVICE (every candidate H = 0, U = 0)
    const nsRes = decide([mk(ist(BASE, '07:50'), 0, 0), mk(ist(BASE, '08:00'), 0, 0)], baseInput, 0.95);
    expect(nsRes.outcome).toBe('NO_SERVICE');
    expect(decide(evaluateCandidates(lastServiceMissed), lastServiceMissed, 0.95).outcome).toBe('NO_SERVICE');

    // 8. TARGET_UNMET (some H > 0, none reaches p, none has B >= p)
    const tuRes = decide([mk(ist(BASE, '08:05'), 61, 0), mk(ist(BASE, '08:00'), 50, 0)], baseInput, 0.95);
    expect(tuRes.outcome).toBe('TARGET_UNMET');
    expect(tuRes.label).toMatch(/cannot reach 95%/i);
    expect(tuRes.label).toContain('61%');
  });

  it('guarantees leaveBy(0.50) >= leaveBy(0.80) >= leaveBy(0.95) on railDelay and handles weather scaling continuously', () => {
    const candidates = evaluateCandidates(railDelay);
    const plan = decide(candidates, railDelay, 0.95);
    const l50 = plan.leaveBy['0.5'];
    const l80 = plan.leaveBy['0.8'];
    const l95 = plan.leaveBy['0.95'];
    if (l95 !== null) expect(l80).not.toBeNull();
    if (l80 !== null) expect(l50).not.toBeNull();
    if (l50 !== null && l80 !== null) expect(l50).toBeGreaterThanOrEqual(l80);
    if (l80 !== null && l95 !== null) expect(l80).toBeGreaterThanOrEqual(l95);

    // PM2.5 of 61 smoothly adds 0.03 to w and scales GTFS bus (not walk)
    const wf60 = weatherFactor(10000, 60);
    const wf61 = weatherFactor(10000, 61);
    expect(wf60.w).toBe(0);
    expect(wf61.w).toBe(0.03);
    expect(triangularMean(gtfsBusTriangle(30)) * (1 + wf61.w)).toBeCloseTo(32.5 * 1.03, 10);

    // Walk + constant road_drive: weather scales road_drive ONLY, not walk
    const mix: PlanInput = {
      nowMs: ist(BASE, '07:00'),
      targetMs: ist(BASE, '08:00'),
      campusBufferMin: 0,
      marginMin: 0,
      w: 0.2,
      seed: 'weather-scope',
      trials: 100,
      legs: [
        { legId: 'walk-a', direction: 'outbound', order: 0, mode: 'walk', source: 'walk', label: 'walk', scheduledDurationMin: 10 },
        { legId: 'car-a', direction: 'outbound', order: 1, mode: 'car', source: 'road_drive', label: 'car', ephemeralM: 20, ephemeralMaxM: 20 },
      ],
      transfers: [],
      timetables: [],
    };
    // walk (10, unscaled) + car (20 * 1.2 = 24, scaled) = 34 min -> latest feasible 07:26
    const mixPlan = decide(evaluateCandidates(mix), mix, 0.95);
    expect(mixPlan.chosenDepartureMs).toBe(ist(BASE, '07:26'));
  });

  it('reproduces section 3 mean-vs-probability examples via simulation semantics', () => {
    // 7 arrivals at 10 min and 3 at 100 min -> mean 37 min, yet 70% <= 20 min cutoff
    const samples1 = [10, 10, 10, 10, 10, 10, 10, 100, 100, 100];
    expect(samples1.reduce((a, b) => a + b, 0) / samples1.length).toBeCloseTo(37, 10);
    expect(samples1.filter((x) => x <= 20).length / samples1.length).toBeCloseTo(0.7, 10);

    // 6 arrivals at 10 min and 4 at 22 min -> mean 14.8 min, yet 60% <= 20 min cutoff
    const samples2 = [10, 10, 10, 10, 10, 10, 22, 22, 22, 22];
    expect(samples2.reduce((a, b) => a + b, 0) / samples2.length).toBeCloseTo(14.8, 10);
    expect(samples2.filter((x) => x <= 20).length / samples2.length).toBeCloseTo(0.6, 10);
  });

  it('handles headway-only legs inside/outside operating window and now-candidate inclusion', () => {
    const hwInput: PlanInput = {
      nowMs: ist(BASE, '07:50'),
      targetMs: ist(BASE, '08:20'),
      campusBufferMin: 0, // cutoff 08:20; ws = max(07:51, 06:20) = 07:51 -> includes d = now (07:50)!
      marginMin: 0,
      w: 0,
      seed: 'headway-test',
      trials: 500,
      legs: [
        {
          legId: 'hw-bus',
          direction: 'outbound',
          order: 0,
          mode: 'bus',
          source: 'headway_only',
          label: 'headway bus',
          headwayMin: 10,
          scheduledDurationMin: 10,
          operatingWindowMs: [ist(BASE, '07:55'), ist(BASE, '08:15')],
        },
      ],
      transfers: [],
      timetables: [],
    };
    const hwRes = evaluateCandidates(hwInput);
    expect(hwRes.some((c) => c.departureMs === ist(BASE, '07:50'))).toBe(true); // now candidate included
    expect(hwRes.find((c) => c.departureMs === ist(BASE, '07:50'))?.U).toBe(500); // before operating window
    expect(hwRes.find((c) => c.departureMs === ist(BASE, '08:16'))?.U).toBe(500); // after operating window
    expect(hwRes.find((c) => c.departureMs === ist(BASE, '07:55'))?.U).toBe(0); // inside window -> 08:05..08:15 <= 08:20
    expect(hwRes.find((c) => c.departureMs === ist(BASE, '07:55'))?.L).toBe(1);
  });
});
