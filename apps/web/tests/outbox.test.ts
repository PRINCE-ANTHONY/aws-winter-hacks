import { beforeEach, it, expect, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createApiClient, type ApiClient, type Trip } from '@winterwise/contracts';
import { plan20000840 } from '@winterwise/contracts/fixtures';
import { Outbox, type Draft, pollIfDue } from '../src/sync/outbox';
import { instant, validateTrip } from '../src/trips/editor';

const day = 86400000;
let clock = plan20000840.nowMs;
const draft: Draft = {
  name: 'School',
  timeZone: 'Asia/Kolkata',
  targetMs: plan20000840.targetMs,
  marginMin: 0,
  campusBufferMin: 10,
  outboundLegs: plan20000840.legs,
  returnLegs: [],
  transfers: [],
};
const trip: Trip = {
  ...draft,
  tripId: 'trip',
  owner: 'dev',
  createdAtMs: clock,
  expireAt: clock + 8 * day,
  rev: 7,
  inputRevision: 1,
  planRevision: 0,
  structuralRev: 1,
};
const api = (overrides: Partial<ApiClient>) => ({
  ...createApiClient({ baseUrl: 'https://test.invalid' }),
  ...overrides,
});
function queue() {
  return new Outbox('dev', () => clock);
}
beforeEach(async () => {
  clock = plan20000840.nowMs;
  vi.stubGlobal('indexedDB', new IDBFactory());
  const locks = new Map<string, Promise<unknown>>();
  vi.stubGlobal('navigator', {
    locks: {
      request: (key: string, fn: () => Promise<unknown>) => {
        const p = (locks.get(key) ?? Promise.resolve()).then(fn);
        locks.set(
          key,
          p.catch(() => null),
        );
        return p;
      },
    },
  });
  await queue().remember([trip]);
});

it('persists the first send, retries identically after lost ACK, rebases the next edit across tabs and clock correction', async () => {
  const q = queue();
  const write = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('lost'))
    .mockResolvedValueOnce({ replayed: true, id: 'trip', revision: 8 })
    .mockResolvedValueOnce({ applied: true, id: 'trip', revision: 9 });
  const client = api({ updateTrip: write });
  await q.edit('trip', { name: 'A' });
  clock += day;
  await queue().edit('trip', { name: 'B' });
  await expect(q.flush(client)).rejects.toThrow('lost');
  clock -= day;
  await Promise.all([queue().flush(client), q.flush(client)]);
  expect(write).toHaveBeenCalledTimes(3);
  expect(write.mock.calls[1]).toEqual(write.mock.calls[0]);
  expect(write.mock.calls.map((call) => call[1].baseRev)).toEqual([7, 7, 8]);
  expect((await q.read()).trips.trip).toMatchObject({ rev: 9, name: 'B' });
});

it('keeps stale local edits, blocks later writes and offers apply on top or discard', async () => {
  const q = queue();
  const write = vi
    .fn()
    .mockResolvedValueOnce({ applied: false, reason: 'stale', currentRev: 11 })
    .mockResolvedValueOnce({ applied: true, id: 'trip', revision: 12 })
    .mockResolvedValueOnce({ applied: true, id: 'trip', revision: 13 });
  const client = api({ updateTrip: write, getTrip: async () => trip });
  await q.edit('trip', { name: 'New' });
  await q.edit('trip', { marginMin: 5 });
  await q.flush(client);
  await q.remember([trip]);
  expect((await q.read()).trips.trip.name).toBe('New');
  expect(write).toHaveBeenCalledTimes(1);
  await q.apply('trip');
  await q.flush(client);
  expect(write.mock.calls[1][1].clientMutationId).not.toBe(write.mock.calls[0][1].clientMutationId);
  expect(write.mock.calls.slice(1).map((c) => c[1].baseRev)).toEqual([11, 12]);
  await q.edit('trip', { name: 'Ancient' });
  clock += 6 * day + 1;
  await q.flush(client);
  expect((await q.read()).pending[0].issue).toBe('expired');
  expect(write).toHaveBeenCalledTimes(3);
  await q.discard('trip', client);
  expect((await q.read()).trips.trip.name).toBe('School');
});

it('folds unsent legs into create and rewrites the selected, active, and in-flight references only', async () => {
  const q = queue();
  const tmp = await q.create({ ...draft, outboundLegs: [] });
  await q.legs(tmp, { outboundLegs: draft.outboundLegs, returnLegs: [], transfers: [] });
  await q.select(tmp);
  const write = vi.fn().mockResolvedValue({ applied: true, id: 'real', revision: 2 });
  const selection = vi.fn().mockResolvedValue({ applied: true, id: 'dev', revision: 1 });
  const create = vi.fn(async (body: any) => {
    await queue().edit(tmp, { name: 'New name' });
    return { trip: { ...trip, tripId: 'real', rev: 1 } };
  });
  await q.flush(api({ createTrip: create, updateTrip: write, updateSelection: selection }));
  expect(create.mock.calls[0][0].outboundLegs).toHaveLength(3);
  expect(write.mock.calls[0][0]).toBe('real');
  expect(selection.mock.calls[0][0].selectedTripId).toBe('real');
  const state = await q.read();
  expect(state.active).toBe('real');
  expect(state.trips.real.name).toBe('New name');
  expect(state.trips[tmp]).toBeUndefined();
});

it('rewrites temporary terrace IDs across revisions, queued terrace edits, and trip references', async () => {
  const q = queue();
  const baseTerrace = {
    terraceId: 'tmp_terrace',
    name: 'Roof',
    lat: 12.97,
    lon: 77.59,
    rotationDeg: 0,
    widthMeters: 10,
    depthMeters: 10,
    gridStepMeters: 1,
    boxes: [],
  };
  await q.terrace(baseTerrace, 0);
  await q.terrace({ ...baseTerrace, name: 'Roof v2' }, 0);
  await q.edit('trip', { terraceId: 'tmp_terrace' });
  const upsertTerrace = vi
    .fn()
    .mockResolvedValueOnce({ applied: true, id: 'terr-real', revision: 1 })
    .mockResolvedValueOnce({ applied: true, id: 'terr-real', revision: 2 });
  const updateTrip = vi.fn().mockResolvedValue({ applied: true, id: 'trip', revision: 8 });
  await q.flush(api({ upsertTerrace, updateTrip }));
  expect(upsertTerrace.mock.calls.map((c) => [c[0].terrace.terraceId, c[0].baseRev])).toEqual([
    ['tmp_terrace', 0],
    ['terr-real', 1],
  ]);
  expect(updateTrip.mock.calls[0][1].terraceId).toBe('terr-real');
  const s = await q.read();
  expect(s.revisions['terrace:tmp_terrace']).toBeUndefined();
  expect(s.revisions['terrace:terr-real']).toBe(2);
  expect(s.trips.trip.terraceId).toBe('terr-real');
});

it.each([true, false])('distinguishes my deletion (%s) from expiration after a restart', async (mine) => {
  const q = queue();
  if (mine) await q.remove('trip');
  else await q.edit('trip', { name: 'Keep' });
  const gone = vi.fn().mockRejectedValue({ status: 410 });
  await queue().flush(api({ updateTrip: gone, deleteTrip: gone }));
  const s = await q.read();
  expect(!!s.trips.trip).toBe(!mine);
  expect(s.archived.includes('trip')).toBe(!mine);
  expect(s.pending).toHaveLength(0);
});

it('prevents ephemeral road values from entering durable storage', async () => {
  const leg = { ...draft.outboundLegs[0], ephemeralM: 2, ephemeralMaxM: 7 };
  await queue().create({ ...draft, outboundLegs: [leg] });
  expect(JSON.stringify(await queue().read())).not.toContain('ephemeral');
});

it('elects one polling tab even after handoff and limits hidden and visible rates', async () => {
  const poll = vi.fn(async () => {});
  for (let i = 0; i < 240; i++) {
    await Promise.all([pollIfDue('dev', false, clock, poll), pollIfDue('dev', false, clock, poll)]);
    clock += 15000;
  }
  expect(poll).toHaveBeenCalledTimes(240);
  clock += 60000;
  await pollIfDue('dev', true, clock, poll);
  await pollIfDue('dev', true, clock + 59999, poll);
  expect(poll).toHaveBeenCalledTimes(241);
});

it('validates the trip zone, return time and per-direction limits', () => {
  expect(instant('2026-12-21T08:40', 'Asia/Kolkata')).toBe(draft.targetMs);
  expect(() => instant('2026-03-08T10:00', 'America/New_York')).toThrow();
  expect(() => validateTrip({ ...draft, expectedReturnMs: draft.targetMs - 1 })).toThrow();
  expect(() => validateTrip({ ...draft, outboundLegs: Array(13).fill(draft.outboundLegs[0]) })).toThrow();
  expect(() =>
    validateTrip({
      ...draft,
      outboundLegs: Array.from({ length: 7 }, (_, order) => ({
        ...draft.outboundLegs[0],
        legId: String(order),
        order,
        source: 'road_drive',
      })),
    }),
  ).toThrow();
});
