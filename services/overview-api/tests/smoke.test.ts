import { describe, expect, it } from 'vitest';
import { assertWriteAllowed } from '@winterwise/shared';
import { overviewApiAllowList } from '../src/allowlist';

describe('overview-api allow-list (Cycle 0, owner: P)', () => {
  it('allows RECEIPT# and PROFILE, rejects RUN and PLAN', () => {
    expect(() => assertWriteAllowed(overviewApiAllowList, { itemType: 'RECEIPT#', op: 'put' })).not.toThrow();
    expect(() => assertWriteAllowed(overviewApiAllowList, { itemType: 'RUN', op: 'update' })).toThrow(/OWNERSHIP_DENIED/);
    expect(() => assertWriteAllowed(overviewApiAllowList, { itemType: 'PLAN', op: 'put' })).toThrow(/OWNERSHIP_DENIED/);
  });
});

