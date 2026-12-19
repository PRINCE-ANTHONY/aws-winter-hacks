import type { FunctionAllowList } from '@winterwise/shared';

// Spec v3.7 section 5.1 allow-list skeleton for tracker-api (owner: Z).
export const trackerApiAllowList: FunctionAllowList = {
  fnName: 'tracker-api',
  entries: [
    { itemType: 'TRACKSTATE' },
    { itemType: 'RUN', attributes: ['state', 'generation', 'epoch', 'manualRev', 'owner', 'tripId', 'seed', 'w', 'chosenDepartureMs', 'targetMs', 'campusBufferMin', 'marginMin', 'label', 'modelVersion', 'structuralRev', 'outboundLegs', 'transfers', 'timetables', 'scheduleName', 'slotId'] },
    { itemType: 'WORK#RUN' },
    { itemType: 'SLOT' },
    { itemType: 'PLANSWITCH' },
    { itemType: 'PROGRESS', attributes: ['manual'] },
    { itemType: 'TRACK#', attributes: ['manual'] },
    { itemType: 'PUSH#' },
    { itemType: 'MUT#' },
    { itemType: 'QUOTA#' },
    { itemType: 'CACHE#transit' },
  ],
};

