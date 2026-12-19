import type { FunctionAllowList } from '@winterwise/shared';

// Spec v3.7 section 5.1 allow-list for tracker-api (owner: Z).
// NOTE: WORK#SEND, SNAP#, and NOTIF# are included strictly for delete cleanup
// on stop/endTrip/eraseTrip/eraseDevice (see docs/outbox/Z/REQ-2-to-P.md).
export const trackerApiAllowList: FunctionAllowList = {
  fnName: 'tracker-api',
  entries: [
    { itemType: 'TRACKSTATE' },
    {
      itemType: 'RUN',
      attributes: [
        'state',
        'generation',
        'epoch',
        'manualRev',
        'owner',
        'tripId',
        'seed',
        'w',
        'chosenDepartureMs',
        'targetMs',
        'horizonMs',
        'campusBufferMin',
        'marginMin',
        'label',
        'modelVersion',
        'structuralRev',
        'outboundLegs',
        'transfers',
        'timetables',
        'scheduleName',
        'slotId',
        'stopReason',
        'createdAtMs',
        'updatedAtMs',
        'expireAt',
      ],
    },
    { itemType: 'WORK#RUN' },
    { itemType: 'SLOT' },
    { itemType: 'PLANSWITCH' },
    { itemType: 'PROGRESS', attributes: ['manual'] },
    { itemType: 'TRACK#', attributes: ['manual'] },
    { itemType: 'PUSH#' },
    { itemType: 'MUT#' },
    { itemType: 'QUOTA#' },
    { itemType: 'CACHE#transit' },
    // Delete-only cleanup targets (spec 5.1: "may delete any tracker type"; allowedOps landed in stable-c6)
    { itemType: 'WORK#SEND', allowedOps: ['delete'] },
    { itemType: 'SNAP#', allowedOps: ['delete'] },
    { itemType: 'NOTIF#', allowedOps: ['delete'] },
  ],
};
