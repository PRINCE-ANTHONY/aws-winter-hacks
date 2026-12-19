import { describe, expect, it } from 'vitest';
import { CONTRACT_VERSION } from '@winterwise/contracts';
import { modules } from '@winterwise/modules';
import { assertWriteAllowed } from '@winterwise/shared';

describe('integration smoke (Cycle 0, owner: P)', () => {
  it('verifies workspace cross-package wiring', () => {
    expect(CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Array.isArray(modules)).toBe(true);
    expect(typeof assertWriteAllowed).toBe('function');
  });
});

