import { describe, expect, it } from 'vitest';
import { SCHEDULE_GROUP_MAINT, SCHEDULE_GROUP_TRIPS, STACK_REGION } from '../src/index';

describe('infra skeleton (Cycle 0, owner: P)', () => {
  it('defines distinct scheduler groups and region', () => {
    expect(STACK_REGION).toBe('ap-south-1');
    expect(SCHEDULE_GROUP_TRIPS).not.toBe(SCHEDULE_GROUP_MAINT);
  });
});

