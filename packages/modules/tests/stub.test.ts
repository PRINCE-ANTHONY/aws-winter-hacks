import { describe, expect, it } from 'vitest';
import { modules } from '../src/index';

describe('modules skeleton (Cycle 0, owner: H)', () => {
  it('exports ModuleDescriptor[]', () => {
    expect(Array.isArray(modules)).toBe(true);
  });
});

