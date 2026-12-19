import { describe, expect, it } from 'vitest';
import { appMeta } from '../src/index';

describe('web skeleton (Cycle 0, owner: A)', () => {
  it('wires contracts and modules', () => {
    expect(appMeta.name).toBe('WinterWise');
    expect(appMeta.contractVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

