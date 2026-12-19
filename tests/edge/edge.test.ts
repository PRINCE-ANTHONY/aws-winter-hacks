import { describe, expect, it } from 'vitest';
import { plan20000840, overtakingExpress } from '@winterwise/contracts/fixtures';
import { weatherFactor } from '@winterwise/core';

describe('edge catalog smoke (Cycle 0, owner: P)', () => {
  it('loads shared edge fixtures and core exports', () => {
    expect(plan20000840.campusBufferMin).toBe(10);
    expect(overtakingExpress.legs).toHaveLength(2);
    expect(weatherFactor(5000, 60)).toEqual({ w: 0, quality: 'full' });
  });
});

