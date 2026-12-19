// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { cleanup, render, fireEvent, screen, waitFor } from '@testing-library/react';
import { type ApiClient, type Trip, type Plan, createApiClient } from '@winterwise/contracts';
import { plan20000840, weatherClear } from '@winterwise/contracts/fixtures';
import { TripEditor } from '../src/trips/TripEditor';
import { freshness, Planner } from '../src/overview/Overview';
import { compareNotices, speechAvailable } from '../src/notices/Notices';
import { deleteAndCheck, renewPush } from '../src/deletion/device';
import { Privacy } from '../src/deletion/Privacy';
import { replay } from '../src/shell/replay';

const now = plan20000840.nowMs;
const trip: Trip = {
  tripId: '1',
  owner: 'dev',
  createdAtMs: now,
  expireAt: now + 9e8,
  rev: 1,
  structuralRev: 1,
  inputRevision: 1,
  planRevision: 1,
  name: 'Bus',
  timeZone: 'Asia/Kolkata',
  targetMs: plan20000840.targetMs,
  marginMin: 0,
  campusBufferMin: 10,
  outboundLegs: plan20000840.legs,
  returnLegs: [],
  transfers: [],
};
const plan: Plan = {
  tripId: '1',
  planRevision: 1,
  inputRevision: 1,
  direction: 'outbound',
  dataTimeMs: now,
  manualChoice: false,
  qualityLabel: 'Synthetic',
  modelVersion: 'test',
  w: 0.2,
  wQuality: 'full',
  seed: 'test',
  legFetchTimesMs: {},
  approximate: false,
  converged: true,
};
const weather = { ...weatherClear.snapshot, visibilityMetres: 800, pm25: 5, fetchedAtMs: now };
const client = (extra: Partial<ApiClient>) => ({
  ...createApiClient({ baseUrl: 'https://example.test' }),
  ...extra,
});
afterEach(cleanup);
it('disables only the outbound list during tracking and preserves the user edits', async () => {
  const save = vi.fn();
  render(<TripEditor trip={trip} tracking terraces={[]} save={save} />);
  expect(screen.getByRole('group', { name: 'Outbound' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('group', { name: 'Return' }).hasAttribute('disabled')).toBe(false);
  fireEvent.change(screen.getByLabelText('Trip name'), { target: { value: 'Edited' } });
  fireEvent.click(screen.getByText('Save trip'));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Edited', targetMs: trip.targetMs })),
  );
});
it('tests freshness boundaries and missing weather separately', () => {
  const check = (p: Plan = plan, w: typeof weather | null = weather, at = now) => freshness(trip, p, w, at);
  expect(check()).toEqual([]);
  expect(check(plan, weather, now + 3599999)).toEqual([]);
  expect(check(plan, weather, now + 3600001)).toContain('Plan is over 60 minutes old');
  expect(check({ ...plan, inputRevision: 0 })).toContain('Trip inputs changed');
  expect(check({ ...plan, tripDate: '2000-01-01' })).toContain('Trip date changed');
  expect(check(plan, { ...weather, visibilityMetres: 300 })).toContain('Conditions changed');
  expect(check(plan, null)).toEqual(['Weather quality changed']);
});
it('commits both expected revisions and shows a replan conflict', async () => {
  const commitChoice = vi.fn().mockRejectedValue({ status: 409 });
  const api = client({
    computePlan: vi
      .fn()
      .mockResolvedValue({
        tripId: '1',
        inputRevision: 1,
        planRevision: 1,
        chosenDepartureMs: now + 600000,
        signedScenario: 'memory',
        label: 'Estimate',
        outcome: 'OK',
      }),
    commitChoice,
  });
  render(<Planner api={api} trip={trip} weather={weather} reload={() => {}} />);
  fireEvent.click(screen.getByText('Plan again'));
  fireEvent.click(await screen.findByText('Use departure'));
  expect(await screen.findByText(/plan changed/i)).toBeTruthy();
  expect(commitChoice).toHaveBeenCalledWith(
    '1',
    expect.objectContaining({ expectedInputRevision: 1, expectedPlanRevision: 1, signedScenario: 'memory' }),
  );
});
it('labels conflicts without making claims on missing comparisons or speech support', () => {
  expect(compareNotices({ possibleConflictIds: ['x'], comparisonStatus: 'ok' })).toMatch(
    /possible conflict/i,
  );
  expect(compareNotices({ possibleConflictIds: [], comparisonStatus: 'unavailable' })).toMatch(
    /comparison unavailable/i,
  );
  expect(speechAvailable()).toBe(false);
});
it('persists before sending and reuses one receipt after a lost ack and 404', async () => {
  const steps: string[] = [];
  const api = client({
    deleteDevice: vi.fn().mockImplementation(async ({ receiptId }) => {
      steps.push(receiptId);
      throw new TypeError('lost');
    }),
    getDeletionStatus: vi
      .fn()
      .mockRejectedValueOnce({ status: 404 })
      .mockResolvedValue({ status: 'complete' }),
  });
  let saved = '';
  const save = async (id: string) => {
    saved = id;
    steps.push('saved');
  };
  await deleteAndCheck(api, '', save);
  expect(saved).toMatch(/^[0-9a-f]{32}$/);
  expect(steps).toEqual(['saved', saved, saved]);
  expect((await deleteAndCheck(api, saved, save)).status).toBe('complete');
  expect(steps).toHaveLength(3);
});
it('renews a subscribed endpoint weekly only after successful registration', async () => {
  const send = vi.fn().mockResolvedValue({ id: 'p', subscribed: true });
  const api = client({ subscribePush: send });
  const subscription = { endpoint: 'https://test.invalid', keys: { auth: 'a', p256dh: 'b' } };
  expect(await renewPush(api, subscription, now, now + 7 * 86400000 - 1)).toBe(now);
  expect(await renewPush(api, subscription, now, now + 7 * 86400000)).toBe(now + 7 * 86400000);
  expect(send).toHaveBeenCalledTimes(1);
});
it('labels both synthetic Replay scenarios', () => {
  for (const item of replay) {
    expect(item.label).toMatch(/synthetic/i);
    expect(item.tracks.length).toBeGreaterThan(0);
  }
  expect(replay).toHaveLength(2);
});
it('polls deletion status once immediately after initiating deletion when complete', async () => {
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal('indexedDB', new IDBFactory());
  const getDeletionStatus = vi.fn().mockResolvedValue({ status: 'complete', step: 8 });
  const deleteDevice = vi.fn().mockResolvedValue({ receiptId: 'r' });
  const api = client({ deleteDevice, getDeletionStatus });
  let active = '';
  const view = render(<Privacy api={api} device="dev" receipt={active} begin={(id) => (active = id)} mock={false} />);
  fireEvent.click(screen.getByText('Delete device'));
  await waitFor(() => expect(getDeletionStatus).toHaveBeenCalledTimes(1));
  view.rerender(<Privacy api={api} device="dev" receipt={active} begin={(id) => (active = id)} mock={false} />);
  await waitFor(() => expect(screen.getByText('Device deletion complete.')).toBeTruthy());
  expect(getDeletionStatus).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});
