import { describe, expect, it } from 'vitest';
import { plan20000840 } from '@winterwise/contracts/fixtures';
import { decide, evaluateCandidates, journeyOnTime, weatherFactor } from '../../src/sim';

describe('sim stubs (Cycle 0, owner: Z)', () => {
  it('evaluateCandidates and decide satisfy contract signatures', () => {
    const candidates = evaluateCandidates(plan20000840);
    expect(candidates.length).toBeGreaterThan(0);
    const plan = decide(candidates, plan20000840, 0.95);
    expect(plan.outcome).toBe('OK');
    expect(plan.threshold).toBe(0.95);
  });

  it('decide returns EMPTY_WINDOW when cutoff <= now', () => {
    const past = { ...plan20000840, nowMs: plan20000840.targetMs };
    expect(decide([], past, 0.95).outcome).toBe('EMPTY_WINDOW');
  });

  it('weatherFactor converts visibility metres to km and flags quality', () => {
    expect(weatherFactor(800, 140)).toEqual({ w: 0.26, quality: 'full' });
    expect(weatherFactor(null, 140)).toEqual({ w: 0.06, quality: 'partial' });
    expect(weatherFactor(null, null)).toEqual({ w: 0, quality: 'none' });
  });

  it('journeyOnTime returns deterministic stub result', () => {
    const res = journeyOnTime({
      nowMs: plan20000840.nowMs,
      targetMs: plan20000840.targetMs,
      campusBufferMin: 10,
      seed: 's',
      w: 0,
      legs: plan20000840.legs,
      transfers: [],
      timetables: plan20000840.timetables,
      currentLegIndex: 0,
      elapsedOnCurrentLegMin: 0,
      progress: { tripId: 't1' },
      trackByLegId: {},
    });
    expect(res.p).toBeGreaterThanOrEqual(0);
    expect(res.p).toBeLessThanOrEqual(1);
  });
});

