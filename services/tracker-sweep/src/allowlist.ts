import type { FunctionAllowList } from '@winterwise/shared';

// Spec v3.7 section 5.1: tracker-sweep has NO write rights; it only reads and invokes reconcile.
export const trackerSweepAllowList: FunctionAllowList = {
  fnName: 'tracker-sweep',
  entries: [],
};

