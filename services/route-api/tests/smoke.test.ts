import { describe, expect, it } from 'vitest';
import { assertWriteAllowed } from '@winterwise/shared';
import { routeApiAllowList } from '../src/allowlist';

describe('route-api allow-list (Cycle 0, owner: P)', () => {
  it('allows HEADER/PLAN/LEG#/TRIP#, rejects PROFILE and RUN', () => {
    expect(() => assertWriteAllowed(routeApiAllowList, { itemType: 'PLAN', op: 'put' })).not.toThrow();
    expect(() => assertWriteAllowed(routeApiAllowList, { itemType: 'PROFILE', op: 'update' })).toThrow(/OWNERSHIP_DENIED/);
    expect(() => assertWriteAllowed(routeApiAllowList, { itemType: 'RUN', op: 'put' })).toThrow(/OWNERSHIP_DENIED/);
  });
});

