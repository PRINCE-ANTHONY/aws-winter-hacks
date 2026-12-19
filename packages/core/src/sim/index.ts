import type { JourneyOnTimeResult, JourneyState } from '@winterwise/contracts';

export { evaluateCandidates, decide } from './planner';
export { weatherFactor } from './weather';

// C2 replaces this stub with the full Fog Mode conditional journey simulation (spec 8.1-8.5).
export function journeyOnTime(_state: JourneyState, _trials = 2000): JourneyOnTimeResult {
  return {
    p: 0.85,
    lowerBound: 0.85,
  };
}
