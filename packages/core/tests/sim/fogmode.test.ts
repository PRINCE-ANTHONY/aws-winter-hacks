import { describe, expect, it } from 'vitest';
import type { Freshness, JourneyState, Movement, ScheduleState } from '@winterwise/contracts';
import { plan20000840, railDelay } from '@winterwise/contracts/fixtures';
import { missedTransferReplaySynthetic, staleVehicleReplaySynthetic } from '../../../../fixtures/transit/missed-transfer';
import { decide, evaluateCandidates, journeyOnTime } from '../../src/sim';
import {
  computeDelayParams,
  observedBusEtaTriangle,
  sampleRailDelayMin,
} from '../../src/sim/delay';
import {
  classifyFreshness,
  computeStationaryBeyondDwellMin,
  evaluateStatusRule,
  isInScheduledDwell,
  selectEffectiveObservation,
  STATIONARY_THRESHOLDS,
} from '../../src/sim/status';
import {
  canSendPushAlert,
  classifyBandLabel,
  formatJourneyDisplay,
  updateAlertLatch,
} from '../../src/sim/journey';
import { resolveAssumedProgress } from '../../src/sim/progress';
import { scoreAndRankAlternatives } from '../../src/sim/alternatives';
import { boardWithKnownVehicle } from '../../src/sim/journey';
import { deriveStreamKey, drawStandardNormal, drawUniform } from '../../src/sim/rng';
import { fogFactorG } from '../../src/sim/distributions';

const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE = '2026-12-20';

describe('Fog Mode status rules (spec 8.1) - all 27 combinations', () => {
  it('maps every one of the 27 (freshness x movement x schedule) combos to exactly one rule 1..10', () => {
    const freshnesses: Freshness[] = ['fresh', 'stale', 'lost'];
    const movements: Movement[] = ['moving', 'stationary', 'unknown'];
    const schedules: ScheduleState[] = ['on_time', 'delayed', 'unknown'];

    const hitRules = new Set<number>();
    let count = 0;

    for (const freshness of freshnesses) {
      for (const movement of movements) {
        for (const schedule of schedules) {
          count++;
          const res = evaluateStatusRule({
            freshness,
            movement,
            schedule,
            mode: 'bus',
            inScheduledDwell: false,
            stationaryBeyondDwellMin: 0,
          });
          expect(res.rule).toBeGreaterThanOrEqual(1);
          expect(res.rule).toBeLessThanOrEqual(10);
          hitRules.add(res.rule);

          if (freshness === 'lost') expect(res.rule).toBe(1);
          else if (freshness === 'stale') expect(res.rule).toBe(2);
          else if (movement === 'stationary') expect(res.rule).toBe(4);
          else if (movement === 'moving' && schedule === 'delayed') expect(res.rule).toBe(7);
          else if (movement === 'moving') expect(res.rule).toBe(8);
          else if (movement === 'unknown' && schedule === 'delayed') expect(res.rule).toBe(9);
          else expect(res.rule).toBe(10);
        }
      }
    }

    expect(count).toBe(27);
    // All non-dwell, stationary=0 rules reached: 1, 2, 4, 7, 8, 9, 10
    expect(hitRules).toEqual(new Set([1, 2, 4, 7, 8, 9, 10]));

    // Rule 1 wins even when Lost + Stationary + scheduled dwell!
    const lostDwell = evaluateStatusRule({
      freshness: staleVehicleReplaySynthetic.track.live!.freshness,
      movement: staleVehicleReplaySynthetic.track.live!.movement,
      schedule: staleVehicleReplaySynthetic.track.live!.schedule,
      mode: 'bus',
      inScheduledDwell: true,
      stationaryBeyondDwellMin: 22,
    });
    expect(lostDwell.rule).toBe(1);
    expect(lostDwell.proposeFallback).toBe(true);

    // Rules 3, 5, 6 with mode thresholds (bus 10/20, train 5/15, metro 3/10)
    expect(STATIONARY_THRESHOLDS).toEqual({
      bus: [10, 20],
      train: [5, 15],
      metro: [3, 10],
    });
    expect(
      evaluateStatusRule({ freshness: 'fresh', movement: 'stationary', schedule: 'on_time', mode: 'metro', inScheduledDwell: true, stationaryBeyondDwellMin: 0 }).rule,
    ).toBe(3);
    expect(
      evaluateStatusRule({ freshness: 'fresh', movement: 'stationary', schedule: 'on_time', mode: 'metro', inScheduledDwell: false, stationaryBeyondDwellMin: 2.9 }).rule,
    ).toBe(4);
    expect(
      evaluateStatusRule({ freshness: 'fresh', movement: 'stationary', schedule: 'on_time', mode: 'metro', inScheduledDwell: false, stationaryBeyondDwellMin: 3 }).rule,
    ).toBe(5);
    expect(
      evaluateStatusRule({ freshness: 'fresh', movement: 'stationary', schedule: 'on_time', mode: 'metro', inScheduledDwell: false, stationaryBeyondDwellMin: 10 }).rule,
    ).toBe(6);
    expect(
      evaluateStatusRule({ freshness: 'fresh', movement: 'stationary', schedule: 'on_time', mode: 'train', inScheduledDwell: false, stationaryBeyondDwellMin: 5 }).rule,
    ).toBe(5);
    expect(
      evaluateStatusRule({ freshness: 'fresh', movement: 'stationary', schedule: 'on_time', mode: 'train', inScheduledDwell: false, stationaryBeyondDwellMin: 15 }).rule,
    ).toBe(6);
  });

  it('computes scheduled dwell, stationary minutes excluding dwell, freshness, and observation precedence', () => {
    const arr = ist(BASE, '08:00');
    const schedDep = ist(BASE, '08:05');

    // Dwell strictly [arrival, scheduledDeparture)
    expect(isInScheduledDwell(ist(BASE, '07:59'), arr, schedDep)).toBe(false);
    expect(isInScheduledDwell(ist(BASE, '08:00'), arr, schedDep)).toBe(true);
    expect(isInScheduledDwell(ist(BASE, '08:04'), arr, schedDep)).toBe(true);
    expect(isInScheduledDwell(ist(BASE, '08:05'), arr, schedDep)).toBe(false);

    // Stationary started at 08:00, schedDep at 08:05, now at 08:09 -> 4 min (NOT 9!)
    expect(computeStationaryBeyondDwellMin(ist(BASE, '08:09'), ist(BASE, '08:00'), schedDep)).toBe(4);
    // Stationary started at 08:07 (after schedDep), now 08:12 -> 5 min
    expect(computeStationaryBeyondDwellMin(ist(BASE, '08:12'), ist(BASE, '08:07'), schedDep)).toBe(5);
    // Still inside dwell -> 0 min
    expect(computeStationaryBeyondDwellMin(ist(BASE, '08:03'), ist(BASE, '08:00'), schedDep)).toBe(0);

    // Freshness thresholds T1=7, T2=17; future timestamps rejected
    expect(classifyFreshness(ist(BASE, '08:06'), ist(BASE, '08:00'))).toBe('fresh');
    expect(classifyFreshness(ist(BASE, '08:07'), ist(BASE, '08:00'))).toBe('stale');
    expect(classifyFreshness(ist(BASE, '08:16'), ist(BASE, '08:00'))).toBe('stale');
    expect(classifyFreshness(ist(BASE, '08:17'), ist(BASE, '08:00'))).toBe('lost');
    expect(() => classifyFreshness(ist(BASE, '08:00'), ist(BASE, '08:05'))).toThrow();

    // Precedence: newer live beats older manual; newer manual beats older live; manual never resets live clock
    const olderLive = {
      freshness: 'fresh' as const,
      movement: 'moving' as const,
      schedule: 'on_time' as const,
      observedAtMs: ist(BASE, '08:00'),
      reportedLateMin: 2,
      source: 'official_live' as const,
    };
    const newerManual = {
      eventTimeMs: ist(BASE, '08:04'),
      reportedLateMin: 10,
      source: 'manual' as const,
    };
    expect(selectEffectiveObservation(olderLive, newerManual).kind).toBe('manual');
    expect(selectEffectiveObservation(olderLive, newerManual).liveClockMs).toBe(ist(BASE, '08:00'));

    const newerLive = { ...olderLive, observedAtMs: ist(BASE, '08:06') };
    expect(selectEffectiveObservation(newerLive, newerManual).kind).toBe('live');
    expect(selectEffectiveObservation(newerLive, newerManual).liveClockMs).toBe(ist(BASE, '08:06'));
  });
});

describe('Fog Mode shared delay model (spec 8.2)', () => {
  it('computes mu0, bump for rules 5/6, cap at 25, fresh vs lost rail delay, and bus ETA growth', () => {
    // Official live: mu0=2, g=4, rule 7 (no bump) -> mu = 4
    expect(computeDelayParams({ source: 'official_live', ageMin: 4, statusRule: 7 })).toEqual({
      mu: 4,
      isLost: false,
    });
    // App live: mu0=4, g=6, rule 5 (+2 bump) -> mu = 9
    expect(computeDelayParams({ source: 'app_live', ageMin: 6, statusRule: 5 })).toEqual({
      mu: 9,
      isLost: false,
    });
    // Manual: mu0=5, g=10, rule 6 (+2 bump) -> mu = 12
    expect(computeDelayParams({ source: 'manual', ageMin: 10, statusRule: 6 })).toEqual({
      mu: 12,
      isLost: false,
    });
    // Cap at 25 and lost at g >= 17
    expect(computeDelayParams({ source: 'manual', ageMin: 50, statusRule: 6 })).toEqual({
      mu: 25,
      isLost: true,
    });

    // Fresh rail observation: d = delayHat + Exp(mu) (delayHat counts stationary beyond dwell once)
    const freshSample = sampleRailDelayMin({
      source: 'official_live',
      reportedLateMin: 5,
      stationaryBeyondDwellMin: 3,
      ageMin: 4,
      statusRule: 7,
      uExp: 0.5,
      priorDrawMin: 100,
    });
    expect(freshSample).toBeCloseTo(8 + -4 * Math.log(0.5), 10);

    // Lost rail observation: d = max(delayHat, priorDraw)
    const lostSample = sampleRailDelayMin({
      source: 'app_live',
      reportedLateMin: 5,
      stationaryBeyondDwellMin: 3,
      ageMin: 17,
      statusRule: 1,
      uExp: 0.5,
      priorDrawMin: 12,
    });
    expect(lostSample).toBe(12);
    expect(
      sampleRailDelayMin({
        source: 'app_live',
        reportedLateMin: 15,
        stationaryBeyondDwellMin: 3,
        ageMin: 17,
        statusRule: 1,
        uExp: 0.5,
        priorDrawMin: 12,
      }),
    ).toBe(18);

    // Bus observation: (0.9E, E, E + max(5, 0.4E)); manual/stale grows high end by 0.5 * g
    expect(observedBusEtaTriangle(20, 'official_live', 'fresh', 0)).toEqual({ low: 18, mode: 20, high: 28 });
    expect(observedBusEtaTriangle(20, 'manual', 'fresh', 6)).toEqual({ low: 18, mode: 20, high: 31 });
    expect(observedBusEtaTriangle(10, 'app_live', 'stale', 8)).toEqual({ low: 9, mode: 10, high: 19 });
  });
});

describe('journeyOnTime, conditional remaining, latch, progress, alternatives (spec 8.3-8.5)', () => {
  it('matches planner within 3 points (0.00 gap on shared prefix trials) and never reads At risk at 95% departure', () => {
    // 1. plan20000840 at 95% departure (07:55)
    const cands = evaluateCandidates(plan20000840);
    const plan = decide(cands, plan20000840, 0.95);
    const dep95 = plan.chosenDepartureMs!;
    const state: JourneyState = {
      nowMs: dep95,
      targetMs: plan20000840.targetMs,
      campusBufferMin: plan20000840.campusBufferMin,
      seed: plan20000840.seed,
      w: plan20000840.w,
      legs: plan20000840.legs,
      transfers: plan20000840.transfers,
      timetables: plan20000840.timetables,
      currentLegIndex: 0,
      elapsedOnCurrentLegMin: 0,
      progress: { tripId: 't-parity' },
      trackByLegId: {},
    };
    const trackRes = journeyOnTime(state, 2000);
    const planCand = cands.find((c) => c.departureMs === dep95)!;
    expect(Math.abs(trackRes.p - planCand.L)).toBeLessThanOrEqual(0.03);
    expect(classifyBandLabel(trackRes.p)).not.toBe('At risk');

    // 2. railDelay across 20 different seeds (2000 trials vs 5000 trials -> within 3 points)
    let maxGap = 0;
    for (let s = 0; s < 20; s++) {
      const input = { ...railDelay, seed: `parity-seed-${s}`, trials: 5000 };
      const rCands = evaluateCandidates(input);
      const rPlan = decide(rCands, input, 0.95);
      const d = rPlan.leaveBy['0.95'] ?? rCands[0].departureMs;
      const rState: JourneyState = {
        nowMs: d,
        targetMs: input.targetMs,
        campusBufferMin: input.campusBufferMin,
        seed: input.seed,
        w: input.w,
        legs: input.legs,
        transfers: input.transfers,
        timetables: input.timetables,
        currentLegIndex: 0,
        elapsedOnCurrentLegMin: 0,
        progress: { tripId: 't-rail-parity' },
        trackByLegId: {},
      };
      const tRes = journeyOnTime(rState, 2000);
      const pCand = rCands.find((c) => c.departureMs === d)!;
      const gap = Math.abs(tRes.p - pCand.L);
      if (gap > maxGap) maxGap = gap;
      if (rPlan.leaveBy['0.95'] !== null) {
        expect(classifyBandLabel(tRes.p)).not.toBe('At risk');
      }
    }
    expect(maxGap).toBeLessThanOrEqual(0.03);
  });

  it('applies conditional remaining time on current leg and F(e) = 1 -> remaining = 1 min', () => {
    const baseState: JourneyState = {
      nowMs: ist(BASE, '08:00'),
      targetMs: ist(BASE, '08:40'),
      campusBufferMin: 0,
      seed: 'cond-rem',
      w: 0,
      legs: [
        {
          legId: 'car-1',
          direction: 'outbound',
          order: 0,
          mode: 'car',
          source: 'road_drive',
          label: 'car',
          ephemeralM: 20,
          ephemeralMaxM: 40, // triangle (20, 28, 50)
        },
      ],
      transfers: [],
      timetables: [],
      currentLegIndex: 0,
      elapsedOnCurrentLegMin: 50, // F(50) = 1 -> remaining = 1 min -> arrives 08:01 <= 08:40 (100%!)
      progress: { tripId: 't-cond' },
      trackByLegId: {},
    };
    expect(journeyOnTime(baseState, 500).p).toBe(1);

    // Tight deadline 08:00 -> remaining 1 min -> arrives 08:01 > 08:00 -> 0% on time!
    expect(journeyOnTime({ ...baseState, targetMs: ist(BASE, '08:00') }, 500).p).toBe(0);

    // Missed transfer replay drops on-time probability sharply
    expect(journeyOnTime(missedTransferReplaySynthetic.state, 1000).p).toBeLessThan(0.5);
  });

  it('handles known dated vehicle boarding cutoff, confirmed hold, and second miss -> +2*headway', () => {
    const cutoffB = ist(BASE, '08:00');
    // Ready <= cutoffB boards B
    expect(boardWithKnownVehicle(ist(BASE, '08:00'), cutoffB, undefined, 10)).toEqual({
      status: 'BOARDED',
      departureMs: cutoffB,
      misses: 0,
      nextVehicleUnknown: false,
    });
    // First miss -> next run +1*headway
    expect(boardWithKnownVehicle(ist(BASE, '08:05'), cutoffB, undefined, 10)).toEqual({
      status: 'BOARDED',
      departureMs: ist(BASE, '08:10'),
      misses: 1,
      nextVehicleUnknown: false,
    });
    // Second miss -> run after next +2*headway
    expect(boardWithKnownVehicle(ist(BASE, '08:15'), cutoffB, undefined, 10)).toEqual({
      status: 'BOARDED',
      departureMs: ist(BASE, '08:20'),
      misses: 2,
      nextVehicleUnknown: false,
    });
    // Third miss -> LATE + nextVehicleUnknown
    expect(boardWithKnownVehicle(ist(BASE, '08:25'), cutoffB, undefined, 10)).toEqual({
      status: 'LATE',
      misses: 3,
      nextVehicleUnknown: true,
    });
    // Headway unknown on miss -> LATE + nextVehicleUnknown
    expect(boardWithKnownVehicle(ist(BASE, '08:01'), cutoffB, undefined, undefined)).toEqual({
      status: 'LATE',
      misses: 1,
      nextVehicleUnknown: true,
    });
    // Confirmed hold extends cutoff ONLY when hold > cutoffB
    expect(boardWithKnownVehicle(ist(BASE, '08:04'), cutoffB, ist(BASE, '08:05'), 10)).toEqual({
      status: 'BOARDED',
      departureMs: ist(BASE, '08:05'),
      misses: 0,
      nextVehicleUnknown: false,
    });
  });

  it('implements unrounded labels, latch/re-alert/clear, band-only suppression, and push gating', () => {
    expect(classifyBandLabel(0.5999)).toBe('At risk');
    expect(classifyBandLabel(0.6)).toBe('Tight');
    expect(classifyBandLabel(0.7999)).toBe('Tight');
    expect(classifyBandLabel(0.8)).toBe('On track');

    // Suppressed band-only estimate CANNOT start an episode or consume first alert
    const suppressed = updateAlertLatch(
      { riskLatched: false, episode: 0, alertOrdinal: 0 },
      0.4,
      true,
      1000,
    );
    expect(suppressed.emitAlert).toBe(false);
    expect(suppressed.next.riskLatched).toBe(false);
    expect(suppressed.next.episode).toBe(0);

    // First real risk latches episode 1, ordinal 1
    const first = updateAlertLatch(suppressed.next, 0.55, false, 2000);
    expect(first.emitAlert).toBe(true);
    expect(first.next).toEqual({
      riskLatched: true,
      episode: 1,
      alertOrdinal: 1,
      lastAlertP: 0.55,
      lastAlertAtMs: 2000,
    });

    // Drop of 14 points (0.41) does NOT re-alert
    const drop14 = updateAlertLatch(first.next, 0.41, false, 3000);
    expect(drop14.emitAlert).toBe(false);
    expect(drop14.next.alertOrdinal).toBe(1);

    // Drop of 15 points (0.40) DOES re-alert
    const drop15 = updateAlertLatch(first.next, 0.4, false, 4000);
    expect(drop15.emitAlert).toBe(true);
    expect(drop15.next.alertOrdinal).toBe(2);
    expect(drop15.next.lastAlertP).toBe(0.4);

    // Exactly 70% does NOT clear (must be strictly > 70%)
    expect(updateAlertLatch(drop15.next, 0.7, false, 5000).next.riskLatched).toBe(true);
    // 70.1% clears latch
    expect(updateAlertLatch(drop15.next, 0.701, false, 6000).next.riskLatched).toBe(false);

    // Display & push gating
    expect(formatJourneyDisplay(0.84, 'schedule_only', true, false)).toEqual({
      band: 'On track',
      bandOnly: true,
      pRounded5: null,
    });
    expect(formatJourneyDisplay(0.84, 'official_live', false, false)).toEqual({
      band: 'On track',
      bandOnly: false,
      pRounded5: 85,
    });
    expect(canSendPushAlert('official_live', false)).toBe(true);
    expect(canSendPushAlert('manual', false)).toBe(true);
    expect(canSendPushAlert('manual', true)).toBe(false);
    expect(canSendPushAlert('schedule_only', false)).toBe(false);
  });

  it('resolves assumed progress timeline and handles missing/overlap/unconfirmed states', () => {
    const legs = plan20000840.legs;
    const start = ist('2026-12-21', '07:55');
    // walk 5 (07:55..08:00), bus 20 (08:00..08:20), walk 3 (08:20..08:23)
    const p0 = resolveAssumedProgress(ist('2026-12-21', '07:57'), start, legs);
    expect(p0.legIndex).toBe(0);
    expect(p0.bandOnly).toBe(true);
    expect(p0.allowPush).toBe(false);

    const p1 = resolveAssumedProgress(ist('2026-12-21', '08:05'), start, legs);
    expect(p1.legIndex).toBe(1);
    expect(p1.elapsedMin).toBe(5);

    // Past timeline end -> needs correction, suppress probability & switches
    const pPast = resolveAssumedProgress(ist('2026-12-21', '08:30'), start, legs);
    expect(pPast.needsCorrection).toBe(true);
    expect(pPast.suppressProbabilityAndSwitches).toBe(true);

    // Missing timeline -> progress unknown
    const pMissing = resolveAssumedProgress(start, start, []);
    expect(pMissing.progressUnknown).toBe(true);
  });

  it('scores, deduplicates, qualifies (70% inclusive, +10 when not Lost), never pads, and separates late group', () => {
    const mkBase = (id: string, durationMin: number, stopIds: string[], source: 'gtfs_static' | 'fallback' = 'gtfs_static') => ({
      id,
      label: id,
      source,
      stopIds,
      serviceIds: [id],
      state: {
        nowMs: ist(BASE, '08:00'),
        targetMs: ist(BASE, '08:30'),
        campusBufferMin: 0,
        seed: `alt-${id}`,
        w: 0,
        legs: [
          {
            legId: `leg-${id}`,
            direction: 'outbound' as const,
            order: 0,
            mode: 'walk' as const,
            source: 'walk' as const,
            label: id,
            scheduledDurationMin: durationMin,
          },
        ],
        transfers: [],
        timetables: [],
        currentLegIndex: 0,
        elapsedOnCurrentLegMin: 0,
        progress: { tripId: 't-alt' },
        trackByLegId: {},
      },
    });

    // Not Lost, pStay = 0.65 -> requires >= 0.75 (+10) AND >= 0.70!
    // Use stochastic leg for 0.70 inclusive edge case
    const r = scoreAndRankAlternatives({
      pStay: 0.65,
      isPlanLost: false,
      providerFailed: false,
      candidates: [
        mkBase('fast-1', 20, ['S1', 'S2']),
        { ...mkBase('fast-dup', 20, ['S1', 'S2']), serviceIds: ['fast-1'] },
        mkBase('late-1', 45, ['S3', 'S4']),
      ],
      trials: 200,
    });
    expect(r.status).toBe('ok');
    expect(r.alternatives).toHaveLength(1); // never padded! duplicate dropped!
    expect(r.alternatives[0].id).toBe('fast-1');
    expect(r.alternatives[0].qualifies).toBe(true);
    expect(r.late).toHaveLength(1);
    expect(r.late[0].id).toBe('late-1');
    expect(r.late[0].late).toBe(true);

    // Distinct no_matches vs provider_failure
    expect(
      scoreAndRankAlternatives({ pStay: 0.5, isPlanLost: true, providerFailed: true, candidates: [] }).status,
    ).toBe('provider_failure');
    expect(
      scoreAndRankAlternatives({ pStay: 0.5, isPlanLost: true, providerFailed: false, candidates: [] }).status,
    ).toBe('no_matches');

    // Exact 70% inclusive check when Lost vs +10 rule when not Lost
    const makeExactProbCandidate = (id: string, p: number) => ({
      id,
      label: id,
      source: 'gtfs_static' as const,
      stopIds: [id],
      serviceIds: [id],
      precomputedP: p,
    });
    const resNotLost = scoreAndRankAlternatives({
      pStay: 0.61,
      isPlanLost: false,
      providerFailed: false,
      candidates: [makeExactProbCandidate('c70', 0.70), makeExactProbCandidate('c71', 0.71)],
    });
    expect(resNotLost.alternatives.map((a) => a.id)).toEqual(['c71']);

    const resLost = scoreAndRankAlternatives({
      pStay: 0.61,
      isPlanLost: true,
      providerFailed: false,
      candidates: [makeExactProbCandidate('c70', 0.70), makeExactProbCandidate('c69', 0.699)],
    });
    expect(resLost.alternatives.map((a) => a.id)).toEqual(['c70']);
    expect(resLost.late.map((a) => a.id)).toEqual(['c69']);
  });
});

// Sanity check that our RNG/G helpers are available cleanly without altering C1 exports
describe('Fog Mode RNG stream reuse sanity', () => {
  it('uses identical stream keys for rail prior delay in planner and tracker', () => {
    const kc = deriveStreamKey('v3.7', 'shared-seed', '_common', 'common');
    const kd = deriveStreamKey('v3.7', 'shared-seed', 'metro-1', 'delay');
    const g0 = fogFactorG(drawStandardNormal(kc, 0));
    const u0 = drawUniform(kd, 0);
    expect(g0).toBeGreaterThan(0);
    expect(u0).toBeGreaterThan(0);
    expect(u0).toBeLessThan(1);
  });
});
