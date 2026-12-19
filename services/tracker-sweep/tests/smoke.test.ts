import { describe, expect, it } from 'vitest';
import { assertWriteAllowed } from '@winterwise/shared';
import { trackerSweepAllowList } from '../src/allowlist';

describe('tracker-sweep skeleton (Cycle 0, owner: Z)', () => {
  it('forbids all writes (read-only + reconcile invoke only)', () => {
    expect(() => assertWriteAllowed(trackerSweepAllowList, { itemType: 'RUN', op: 'update' })).toThrow(/OWNERSHIP_DENIED/);
  });
});

