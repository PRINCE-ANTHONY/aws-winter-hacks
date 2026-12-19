import type { FunctionAllowList } from '@winterwise/shared';

// Spec v3.7 section 5.1 allow-list skeleton for tracker-tick (owner: Z).
export const trackerTickAllowList: FunctionAllowList = {
  fnName: 'tracker-tick',
  entries: [
    { itemType: 'RUN', attributes: ['leaseOwner', 'leaseExpiresAtMs', 'lastCommittedScheduledTimeMs', 'heartbeatAtMs', 'failStreak', 'riskLatched', 'episode', 'alertOrdinal', 'lastAlertP', 'lastAlertAtMs'] },
    { itemType: 'PROGRESS', attributes: ['live'] },
    { itemType: 'TRACK#', attributes: ['live'] },
    { itemType: 'SNAP#' },
    { itemType: 'NOTIF#' },
    { itemType: 'WORK#SEND' },
    { itemType: 'PUSH#', canDelete: true },
    { itemType: 'CACHE#transit' },
  ],
};

