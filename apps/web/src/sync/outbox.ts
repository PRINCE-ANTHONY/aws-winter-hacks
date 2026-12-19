import {
  CreateTripRequestSchema,
  TripSchema,
  type ApiClient,
  type Trip,
  type LegDef,
  type MutationMeta,
  type CreateTripRequest,
  type UpdateTripRequest,
  type ReplaceLegsRequest,
  type MutationOutcome,
  type CreateAnnouncementRequest,
  type UpsertTerraceRequest,
} from '@winterwise/contracts';
import { transact } from './storage';

const day = 86_400_000;
const uuid = () => crypto.randomUUID();
export type Draft = Omit<CreateTripRequest, 'clientMutationId' | 'tempId'>;
type Edit = Omit<UpdateTripRequest, keyof MutationMeta>;
type Legs = Omit<ReplaceLegsRequest, keyof MutationMeta>;
type Change =
  | { kind: 'create'; body: Draft }
  | { kind: 'edit'; body: Edit }
  | { kind: 'legs'; body: Legs }
  | { kind: 'delete' }
  | { kind: 'select'; selectedTripId: string }
  | { kind: 'notice'; body: Omit<CreateAnnouncementRequest, keyof MutationMeta> }
  | { kind: 'terrace'; body: UpsertTerraceRequest['terrace'] };
type Pending = Change & {
  id: string;
  mutation: string;
  queued: number;
  base?: number;
  issue?: 'expired' | 'stale' | 'rejected';
  currentRev?: number;
};
export interface Local {
  trips: Record<string, Trip>;
  revisions: Record<string, number>;
  pending: Pending[];
  archived: string[];
  deleted: string[];
  active?: string;
  aliases: Record<string, string>;
}
const blank = (): Local => ({
  trips: {},
  revisions: {},
  pending: [],
  archived: [],
  deleted: [],
  aliases: {},
});
const safeLeg = ({ ephemeralM, ephemeralMaxM, liveEtaMin, ...leg }: LegDef) => leg;
function safeLegs<T extends Legs>(t: T): T {
  return { ...t, outboundLegs: t.outboundLegs.map(safeLeg), returnLegs: t.returnLegs.map(safeLeg) };
}
function safeTrip(t: Trip): Trip {
  const { legs, ...rest } = TripSchema.parse(t);
  return safeLegs(rest);
}
function rewrite(s: Local, tmp: string, real: string) {
  s.aliases[tmp] = real;
  if (s.active === tmp) s.active = real;
  if (s.trips[tmp]) {
    s.trips[real] = { ...s.trips[tmp], tripId: real };
    delete s.trips[tmp];
  }
  const tmpTerraceKey = 'terrace:' + tmp;
  const realTerraceKey = 'terrace:' + real;
  if (tmp !== real && tmpTerraceKey in s.revisions) {
    s.revisions[realTerraceKey] = s.revisions[tmpTerraceKey];
    delete s.revisions[tmpTerraceKey];
  }
  s.deleted = s.deleted.map((id) => (id === tmp ? real : id));
  for (const t of Object.values(s.trips)) if (t.terraceId === tmp) t.terraceId = real;
  for (const p of s.pending) {
    if (p.id === tmp) p.id = real;
    if (p.id === tmpTerraceKey) p.id = realTerraceKey;
    if (p.base !== undefined) continue;
    if (p.kind === 'select' && p.selectedTripId === tmp) p.selectedTripId = real;
    if ((p.kind === 'edit' || p.kind === 'create') && p.body.terraceId === tmp) p.body.terraceId = real;
    if (p.kind === 'terrace' && p.body.terraceId === tmp) p.body.terraceId = real;
  }
}
function forget(s: Local, id: string) {
  delete s.trips[id];
  delete s.revisions[id];
  if (s.active === id) delete s.active;
  s.pending = s.pending.filter((p) => p.id !== id && !(p.kind === 'select' && p.selectedTripId === id));
}

type Ack = MutationOutcome | { trip: Trip } | { deleted: boolean };
function send(api: ApiClient, p: Pending): Promise<Ack> {
  const meta = { clientMutationId: p.mutation, baseRev: p.base! };
  switch (p.kind) {
    case 'create':
      return api.createTrip({ ...p.body, tempId: p.id, clientMutationId: p.mutation });
    case 'edit':
      return api.updateTrip(p.id, { ...p.body, ...meta });
    case 'legs':
      return api.replaceLegs(p.id, { ...p.body, ...meta });
    case 'delete':
      return api.deleteTrip(p.id);
    case 'select':
      return api.updateSelection({ ...meta, selectedTripId: p.selectedTripId });
    case 'notice':
      return api.createAnnouncement({ ...p.body, clientMutationId: p.mutation });
    case 'terrace':
      return api.upsertTerrace({ ...meta, terrace: p.body });
  }
}

// Each tab can save while a request is in flight. One Web Lock holds the network drain.
export class Outbox {
  constructor(
    readonly device: string,
    private now: () => number = Date.now,
  ) {}
  private change<R>(fn: (s: Local) => R, readOnly = false) {
    return transact('outbox:' + this.device, blank, fn, readOnly);
  }
  read() {
    return this.change((s) => s, true);
  }
  private add(s: Local, id: string, change: Change) {
    s.pending.push({ ...change, id, mutation: uuid(), queued: this.now() });
  }
  remember(trips: Trip[]) {
    return this.change((s) => {
      for (const trip of trips) {
        const id = trip.tripId;
        if (s.deleted.includes(id) || s.archived.includes(id) || s.pending.some((p) => p.id === id)) continue;
        if ((s.revisions[id] ?? 0) > trip.rev) continue;
        s.trips[id] = safeTrip(trip);
        s.revisions[id] = trip.rev;
      }
    });
  }
  create(input: Draft) {
    return this.change((s) => {
      const id = 'tmp_' + uuid();
      const { clientMutationId, tempId, ...draft } = CreateTripRequestSchema.parse({
        ...input,
        clientMutationId: 'local',
      });
      const body = safeLegs(draft);
      s.trips[id] = {
        ...body,
        owner: this.device,
        tripId: id,
        createdAtMs: this.now(),
        expireAt: body.targetMs + 7 * day,
        rev: 0,
        inputRevision: 0,
        structuralRev: 0,
        planRevision: 0,
      };
      this.add(s, id, { kind: 'create', body });
      s.active = id;
      return id;
    });
  }
  edit(id: string, body: Edit) {
    return this.patch(id, { kind: 'edit', body });
  }
  legs(id: string, body: Legs) {
    return this.patch(id, { kind: 'legs', body: safeLegs(body) });
  }
  private patch(ref: string, op: Extract<Change, { kind: 'legs' | 'edit' }>) {
    return this.change((s) => {
      const id = s.aliases[ref] ?? ref;
      if (!s.trips[id] || s.archived.includes(id) || s.deleted.includes(id))
        throw new Error('Trip unavailable');
      const next = { ...s.trips[id], ...op.body };
      if (next.expectedReturnMs === null) delete next.expectedReturnMs;
      if (next.terraceId === null) delete next.terraceId;
      s.trips[id] = safeTrip(TripSchema.parse(next));
      const create = s.pending.find((p) => p.id === id && p.kind === 'create' && p.base === undefined);
      if (create?.kind === 'create') {
        const { clientMutationId, tempId, ...body } = CreateTripRequestSchema.parse({
          ...next,
          clientMutationId: create.mutation,
        });
        create.body = safeLegs(body);
      } else this.add(s, id, op);
    });
  }
  select(ref: string) {
    return this.change((s) => {
      const id = s.aliases[ref] ?? ref;
      s.active = id;
      this.add(s, 'selection', { kind: 'select', selectedTripId: id });
    });
  }
  notice(body: Omit<CreateAnnouncementRequest, keyof MutationMeta>) {
    return this.change((s) => this.add(s, 'notice:' + uuid(), { kind: 'notice', body }));
  }
  terrace(body: UpsertTerraceRequest['terrace'], rev: number) {
    return this.change((s) => {
      const terraceId = s.aliases[body.terraceId] ?? body.terraceId;
      const id = 'terrace:' + terraceId;
      s.revisions[id] ??= rev;
      this.add(s, id, { kind: 'terrace', body: { ...body, terraceId } });
    });
  }
  remove(ref: string) {
    return this.change((s) => {
      const id = s.aliases[ref] ?? ref;
      if (!s.deleted.includes(id)) s.deleted.push(id);
      const create = s.pending.find((p) => p.id === id && p.kind === 'create');
      if (create && create.base === undefined) {
        forget(s, id);
        return;
      }
      this.add(s, id, { kind: 'delete' });
    });
  }
  apply(id: string) {
    return this.change((s) => {
      const p = s.pending.find((p) => p.id === id);
      if (p?.issue !== 'stale') return;
      s.revisions[id] = p.currentRev!;
      p.mutation = uuid();
      p.queued = this.now();
      delete p.base;
      delete p.issue;
      delete p.currentRev;
    });
  }
  async discard(id: string, api: ApiClient) {
    return navigator.locks.request('winterwise:drain:' + this.device, async () => {
      const before = await this.read();
      const trip = before.trips[id] && !id.startsWith('tmp_') ? await api.getTrip(id) : undefined;
      await this.change((s) => {
        const affected = new Set(before.pending.filter((p) => p.id === id).map((p) => p.mutation));
        if (s.pending.some((p) => p.id === id && !affected.has(p.mutation)))
          throw new Error('A new edit arrived. Review it first.');
        s.pending = s.pending.filter((p) => !affected.has(p.mutation));
        if (trip) {
          s.trips[id] = safeTrip(trip);
          s.revisions[id] = trip.rev;
        } else if (before.trips[id]) forget(s, id);
        if (id === 'selection') delete s.active;
        s.deleted = s.deleted.filter((d) => d !== id);
      });
    });
  }
  flush(api: ApiClient) {
    return navigator.locks.request('winterwise:drain:' + this.device, async () => {
      while (true) {
        const next = await this.change((s) => {
          const seen = new Set<string>();
          for (const p of s.pending) {
            if (seen.has(p.id)) continue;
            seen.add(p.id);
            if (!p.issue && this.now() - p.queued > 6 * day) p.issue = 'expired';
            if (p.issue || (p.kind === 'select' && p.selectedTripId.startsWith('tmp_'))) continue;
            p.base ??= s.revisions[p.id] ?? 0;
            return p;
          }
        });
        if (!next) return;
        let ack: Ack;
        try {
          ack = await send(api, next);
        } catch (error) {
          const status = (error as { status?: number }).status;
          if (status !== 410 && status !== 422) throw error;
          await this.change((s) => {
            const id = next.id;
            if (status === 410 && s.trips[id]) {
              if (s.deleted.includes(id)) forget(s, id);
              else {
                s.archived.push(id);
                s.pending = s.pending.filter(
                  (p) => p.id !== id && !(p.kind === 'select' && p.selectedTripId === id),
                );
                if (s.active === id) delete s.active;
              }
            } else {
              const p = s.pending.find((e) => e.mutation === next.mutation);
              if (p) p.issue = 'rejected';
            }
          });
          continue;
        }
        await this.change((s) => {
          const queued = s.pending.find((p) => p.mutation === next.mutation);
          if (!queued) return;
          if ('reason' in ack) {
            queued.issue = 'stale';
            queued.currentRev = ack.currentRev;
            return;
          }
          s.pending = s.pending.filter((p) => p !== queued);
          if ('deleted' in ack) {
            forget(s, next.id);
            return;
          }
          if ('trip' in ack) {
            const t = safeTrip(ack.trip);
            rewrite(s, next.id, t.tripId);
            s.trips[t.tripId] = {
              ...t,
              ...(s.pending.some((p) => p.id === t.tripId) ? s.trips[t.tripId] : {}),
              rev: t.rev,
              inputRevision: t.inputRevision,
              structuralRev: t.structuralRev,
              planRevision: t.planRevision,
            };
            s.revisions[t.tripId] = t.rev;
          } else {
            s.revisions[next.id] = ack.revision;
            if (s.trips[next.id]) s.trips[next.id].rev = ack.revision;
            if (next.kind === 'terrace') rewrite(s, next.body.terraceId, ack.id);
          }
        });
      }
    });
  }
}

export async function pollIfDue(device: string, hidden: boolean, now: number, poll: () => Promise<void>) {
  await navigator.locks.request('winterwise:poll:' + device, async () => {
    const due = await transact(
      'poll:' + device,
      () => ({ last: 0 }),
      (s) => {
        if (now >= s.last && now - s.last < (hidden ? 60000 : 15000)) return false;
        s.last = now;
        return true;
      },
    );
    if (due) await poll();
  });
}
