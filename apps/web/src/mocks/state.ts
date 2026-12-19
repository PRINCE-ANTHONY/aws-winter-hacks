import * as c from '@winterwise/contracts';
import { plan20000840 } from '@winterwise/contracts/fixtures';

export const day = 86_400_000;
export const minute = 60_000;

export const codes = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  410: 'GONE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
  503: 'SERVICE_UNAVAILABLE',
} as const;

export function fail(status: keyof typeof codes, message: string, code: string = codes[status]): never {
  throw new c.ApiClientError(status, c.ErrorEnvelopeSchema.parse({ error: { code, message } }));
}

export function issue(now: number): c.RefreshDeviceResponse {
  return {
    accessToken: 'mock-' + crypto.randomUUID(),
    issuedAtMs: now,
    expiresAtMs: now + 30 * day,
    refreshFromMs: now + 20 * day,
    refreshDeadlineMs: now + 44 * day,
  };
}

type Receipt = { key: string; id: string; revision: number; expires: number };
type Run = {
  tripId: string;
  generation: number;
  epoch: number;
  progress?: c.ProgressItem;
  tracks: Map<string, c.TrackItem>;
  revisions: Map<string, number>;
  snapshot: c.Trip;
  plan: c.Plan;
};

// One instance per mock device. All state, including synthetic scenarios, dies with this handler set.
export class Device {
  session: c.CreateDeviceResponse;
  previous?: c.CreateDeviceResponse;
  trips = new Map<string, c.Trip>();
  plans = new Map<string, c.Plan>();
  scenarios = new Map<string, c.ComputePlanResponse & { direction: c.Direction }>();
  notices = new Map<string, c.Announcement>();
  drafts = new Map<string, c.AnnouncementDraft>();
  terraces = new Map<string, c.Terrace>();
  subscriptions = new Map<string, string>();
  receipts = new Map<string, Receipt>();
  selected: string | null;
  selectionRev = 0;
  generation = 0;
  run?: Run;

  constructor(now: number) {
    this.session = {
      ...issue(now),
      deviceId: 'mock-device-' + crypto.randomUUID(),
      renewalCredential: crypto.randomUUID() + crypto.randomUUID(),
    };
    const fixture = plan20000840;
    const seed = this.createTrip(
      {
        name: 'Campus bus (synthetic)',
        timeZone: 'Asia/Kolkata',
        targetMs: now + (fixture.targetMs - fixture.nowMs),
        campusBufferMin: fixture.campusBufferMin,
        marginMin: fixture.marginMin,
        transfers: fixture.transfers,
        outboundLegs: fixture.legs,
        returnLegs: [],
      },
      now,
    );
    this.selected = seed.tripId;
  }

  createTrip(input: Omit<c.CreateTripRequest, 'clientMutationId'>, now: number) {
    const trip = c.TripSchema.parse({
      ...input,
      owner: this.session.deviceId,
      tripId: crypto.randomUUID(),
      rev: 1,
      inputRevision: 1,
      structuralRev: 1,
      planRevision: 0,
      createdAtMs: now,
      expireAt: input.targetMs + 7 * day,
    });
    this.trips.set(trip.tripId, trip);
    return trip;
  }

  trip(id: string, write = false) {
    return this.trips.get(id) ?? fail(write ? 410 : 404, 'Trip unavailable');
  }

  active(id: string) {
    if (!this.run || this.run.tripId !== id) fail(409, 'Start tracking first');
    return this.run;
  }

  revise(id: string, body: c.ReplaceLegsRequest | c.UpdateTripRequest) {
    const trip = this.trip(id, true);
    if (body.baseRev !== trip.rev) return stale(trip.rev);
    const structural =
      'outboundLegs' in body && JSON.stringify(body.outboundLegs) !== JSON.stringify(trip.outboundLegs);
    if (structural && this.run?.tripId === id) fail(422, 'Stop tracking before editing outbound legs');
    const { baseRev, clientMutationId, ...changes } = body;
    const invalidate = Object.keys(changes).some((key) => key !== 'name' && key !== 'terraceId');
    const updated = { ...trip, ...changes, rev: trip.rev + 1 };
    if (updated.expectedReturnMs === null) delete updated.expectedReturnMs;
    if (updated.terraceId === null) delete updated.terraceId;
    if (structural) updated.structuralRev++;
    if (invalidate) {
      updated.inputRevision++;
      updated.planRevision++;
      updated.expireAt = updated.targetMs + 7 * day;
      this.plans.delete(id);
    }
    this.trips.set(id, c.TripSchema.parse(updated));
    return applied(id, updated.rev);
  }
}

export const applied = (id: string, revision: number) => ({ applied: true as const, id, revision });
export const stale = (currentRev: number) => ({
  applied: false as const,
  reason: 'stale' as const,
  currentRev,
});
