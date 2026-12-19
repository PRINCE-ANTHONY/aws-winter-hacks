import type { JourneyState, TrackItem } from '../../packages/contracts/src';

/**
 * Synthetic Fog Mode replay fixtures (zero Google-derived data; spec 11.5).
 */
const ist = (date: string, hhmm: string): number => Date.parse(`${date}T${hhmm}:00+05:30`);
const BASE_DATE = '2026-12-20';

export const staleVehicleReplaySynthetic: {
  label: string;
  synthetic: true;
  track: TrackItem;
} = {
  label: 'Replay (synthetic): Lost feed + stationary + scheduled dwell (Rule 1 wins)',
  synthetic: true,
  track: {
    tripId: 'replay-stale-synthetic',
    generation: 1,
    epoch: 0,
    legId: 'bus-morning',
    live: {
      freshness: 'lost',
      movement: 'stationary',
      schedule: 'on_time',
      observedAtMs: ist(BASE_DATE, '07:40'),
      stationaryMin: 22,
      inScheduledDwell: true,
      source: 'app_live',
      vehicleId: 'BMTC-SYNTH-500C',
    },
  },
};

export const missedTransferReplaySynthetic: {
  label: string;
  synthetic: true;
  state: JourneyState;
} = {
  label: 'Replay (synthetic): Metro delayed 18 min causing missed suburban rail transfer',
  synthetic: true,
  state: {
    nowMs: ist(BASE_DATE, '08:05'),
    targetMs: ist(BASE_DATE, '09:00'),
    campusBufferMin: 10,
    seed: 'replay-missed-transfer-synthetic',
    w: 0.12,
    currentLegIndex: 0,
    elapsedOnCurrentLegMin: 10,
    progress: {
      tripId: 'replay-missed-transfer-trip',
      generation: 1,
      epoch: 0,
      live: {
        legId: 'metro-purple',
        startedAtMs: ist(BASE_DATE, '07:55'),
        observedAtMs: ist(BASE_DATE, '08:05'),
        source: 'official_live',
      },
    },
    legs: [
      {
        legId: 'metro-purple',
        direction: 'outbound',
        order: 0,
        mode: 'metro',
        source: 'metro',
        label: 'Metro Purple Line (synthetic)',
        scheduledDurationMin: 25,
        delayTypMin: 1,
        delayMaxMin: 6,
      },
      {
        legId: 'train-suburban',
        direction: 'outbound',
        order: 1,
        mode: 'train',
        source: 'train',
        label: 'Suburban Rail (synthetic)',
        scheduledDurationMin: 20,
        delayTypMin: 5,
        delayMaxMin: 30,
      },
    ],
    transfers: [
      {
        fromLegId: 'metro-purple',
        toLegId: 'train-suburban',
        minMin: 3,
        typMin: 5,
        maxMin: 8,
        headwayMin: 15,
      },
    ],
    timetables: [
      {
        legId: 'train-suburban',
        serviceDate: BASE_DATE,
        departuresMs: [ist(BASE_DATE, '08:20'), ist(BASE_DATE, '08:35')],
        coverageEndMs: ist(BASE_DATE, '12:00'),
        source: 'replay',
      },
    ],
    trackByLegId: {
      'metro-purple': {
        live: {
          freshness: 'fresh',
          movement: 'moving',
          schedule: 'delayed',
          observedAtMs: ist(BASE_DATE, '08:05'),
          reportedLateMin: 18,
          source: 'official_live',
          vehicleId: 'METRO-SYNTH-P1',
        },
      },
    },
  },
};
