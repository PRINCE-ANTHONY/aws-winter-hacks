import type { FunctionAllowList } from '@winterwise/shared';

// Spec v3.7 section 5.1 allow-list for overview-api.
export const overviewApiAllowList: FunctionAllowList = {
  fnName: 'overview-api',
  entries: [
    { itemType: 'PROFILE' },
    { itemType: 'RECEIPT#' },
    { itemType: 'TERR#' },
    { itemType: 'ANN#' },
    { itemType: 'DRAFT#' },
    { itemType: 'JOB#' },
    { itemType: 'MUT#' },
    { itemType: 'QUOTA#' },
    { itemType: 'CACHE#weather' },
  ],
};

