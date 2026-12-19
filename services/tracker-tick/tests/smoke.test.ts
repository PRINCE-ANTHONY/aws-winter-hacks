import { describe, expect, it } from 'vitest';
import { trackerTickAllowList } from '../src/allowlist';

describe('tracker-tick skeleton (Cycle 0, owner: Z)', () => {
  it('declares allow-list', () => {
    expect(trackerTickAllowList.fnName).toBe('tracker-tick');
  });
});

