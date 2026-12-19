import { describe, expect, it } from 'vitest';
import { assertWriteAllowed } from '../src/index';

describe('shared item-writer allow-list guard (Cycle 0, owner: P)', () => {
  const sample = {
    fnName: 'tracker-tick',
    entries: [
      { itemType: 'RUN', attributes: ['leaseOwner', 'heartbeatAtMs', 'failStreak'] },
      { itemType: 'PUSH#', canDelete: true },
    ],
  };

  it('allows declared item types and attributes', () => {
    expect(() => assertWriteAllowed(sample, { itemType: 'RUN', op: 'update', attributes: ['heartbeatAtMs'] })).not.toThrow();
  });

  it('rejects undeclared item types and attributes', () => {
    expect(() => assertWriteAllowed(sample, { itemType: 'PROFILE', op: 'update' })).toThrow(/OWNERSHIP_DENIED/);
    expect(() => assertWriteAllowed(sample, { itemType: 'RUN', op: 'update', attributes: ['state'] })).toThrow(/OWNERSHIP_DENIED/);
  });
});

