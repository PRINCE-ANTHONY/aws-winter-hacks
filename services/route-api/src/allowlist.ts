import type { FunctionAllowList } from '@winterwise/shared';

// Spec v3.7 section 5.1 allow-list for route-api. Never writes PROFILE.
export const routeApiAllowList: FunctionAllowList = {
  fnName: 'route-api',
  entries: [
    { itemType: 'HEADER' },
    { itemType: 'LEG#' },
    { itemType: 'PLAN' },
    { itemType: 'TRIP#' }, // DEVICE# trip pointer
    { itemType: 'MUT#' },
    { itemType: 'QUOTA#' },
  ],
};

