import { describe, expect, it } from 'vitest';
import { trackerApiAllowList } from '../src/allowlist';

describe('tracker-api skeleton (Cycle 0, owner: Z)', () => {
  it('declares allow-list', () => {
    expect(trackerApiAllowList.fnName).toBe('tracker-api');
  });
});

