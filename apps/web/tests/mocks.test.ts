import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as c from '@winterwise/contracts';
import { plan20000840, terraceSmall, weatherClear } from '@winterwise/contracts/fixtures';
import { createMockServer } from '../src/mocks/server';
import { createHandlers } from '../src/mocks/handlers';

const baseUrl = 'https://test.invalid';
const day = 86_400_000;
let clock = plan20000840.nowMs;
const server = createMockServer();
const client = (token?: string) => c.createApiClient({ baseUrl, getToken: () => token ?? null });
let credentials: c.CreateDeviceResponse;
let api: c.ApiClient;
let trip: c.Trip;

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());
beforeEach(async () => {
  clock = plan20000840.nowMs;
  server.resetHandlers(...createHandlers({ now: () => clock }));
  credentials = c.CreateDeviceResponseSchema.parse(await client().createDevice());
  api = client(credentials.accessToken);
  const overview = c.OverviewResponseSchema.parse(await api.getOverview());
  trip = overview.resolvedTrip!;
});

describe('contract-generated MSW handlers', () => {
  it('covers every implemented client method with an isolated synthetic device', async () => {
    expect(createHandlers()).toHaveLength(Object.keys(api).length);
    expect(trip.owner).toBe(credentials.deviceId);
    expect(trip.outboundLegs).toEqual(plan20000840.legs);
    expect((await api.getOverview()).weather?.fetchedAtMs).toBe(clock);
    expect((await api.getOverview()).hourlyWeather).toEqual(weatherClear.hourly);
    const second = client((await api.createDevice()).accessToken);
    await expect(second.getTrip(trip.tripId)).rejects.toMatchObject({ status: 404 });
    await expect(client().getOverview()).rejects.toMatchObject({ status: 401 });
    await expect(client('unknown').getOverview()).rejects.toMatchObject({ status: 401 });
    await expect(client().deleteDevice({ receiptId: '0'.repeat(32) })).rejects.toMatchObject({ status: 401 });
    await expect(
      api.updateTrip(trip.tripId, { clientMutationId: 'a', baseRev: 0, name: '' }),
    ).rejects.toMatchObject({ status: 422, envelope: { error: { code: 'UNPROCESSABLE_ENTITY' } } });
    const bad = await fetch(baseUrl + '/v1/device/refresh', { method: 'POST', body: '{' });
    expect(bad.status).toBe(400);
    expect(c.ErrorEnvelopeSchema.safeParse(await bad.json()).success).toBe(true);
  });

  it.each([403, 429, 503] as const)(
    'injects a contract error for status %i without changing the client',
    async (status) => {
      server.resetHandlers(...createHandlers({ failures: { getOverview: status } }));
      const user = await api.createDevice();
      await expect(client(user.accessToken).getOverview()).rejects.toMatchObject({
        status,
        envelope: { error: { code: expect.any(String), message: expect.any(String) } },
      });
    },
  );

  it('models retry-safe renewal and the exact day 20, 30 and 44 boundaries', async () => {
    const refresh = { ...credentials, newRenewalCredential: 'a'.repeat(64) };
    const other = await api.createDevice();
    clock += 20 * day - 1;
    await expect(api.refreshDevice(refresh)).rejects.toMatchObject({ status: 401 });
    clock++;
    const renewed = await api.refreshDevice(refresh);
    expect(await api.refreshDevice(refresh)).toEqual(renewed);
    await expect(
      api.refreshDevice({ ...refresh, newRenewalCredential: 'b'.repeat(64) }),
    ).rejects.toMatchObject({ status: 401 });
    expect((await client(renewed.accessToken).getOverview()).resolvedTrip).toEqual(trip);
    clock += 10 * day;
    await expect(client(other.accessToken).getOverview()).rejects.toMatchObject({ status: 401 });
    clock += 14 * day;
    await expect(api.refreshDevice({ ...other, newRenewalCredential: 'b'.repeat(64) })).rejects.toMatchObject(
      { status: 401 },
    );
  });

  it('revokes a deleted device and exposes the receipt without a bearer token', async () => {
    const receiptId = '1'.repeat(32);
    await expect(client().getDeletionStatus(receiptId)).rejects.toMatchObject({ status: 404 });
    const res = await fetch(baseUrl + '/v1/device', {
      method: 'DELETE',
      body: JSON.stringify({ receiptId }),
      headers: { authorization: 'Bearer ' + credentials.accessToken, 'content-type': 'application/json' },
    });
    expect(res.status).toBe(202);
    expect(c.DeleteDeviceResponseSchema.parse(await res.json()).receiptId).toBe(receiptId);
    await expect(api.getOverview()).rejects.toMatchObject({ status: 401 });
    expect(await client().getDeletionStatus(receiptId)).toMatchObject({ receiptId, status: 'complete' });
  });

  it('replays a create and update before checking rev, rejects key reuse and reports stale writes', async () => {
    const body = c.CreateTripRequestSchema.parse({ ...trip, clientMutationId: 'create' });
    const { trip: t } = await api.createTrip(body);
    expect(await api.createTrip(body)).toMatchObject({ trip: t, replayed: true });
    expect((await api.listTrips()).items).toHaveLength(2);
    const update = { baseRev: t.rev, name: 'Lab', clientMutationId: 'update' };
    expect(await api.updateTrip(t.tripId, update)).toMatchObject({ applied: true, revision: t.rev + 1 });
    expect(await api.updateTrip(t.tripId, update)).toEqual({
      replayed: true,
      id: t.tripId,
      revision: t.rev + 1,
    });
    await expect(api.updateTrip(t.tripId, { ...update, name: 'Changed' })).rejects.toMatchObject({
      status: 409,
    });
    expect(await api.updateTrip(t.tripId, { ...update, clientMutationId: 'next' })).toEqual({
      applied: false,
      reason: 'stale',
      currentRev: t.rev + 1,
    });
    expect((await api.getTrip(t.tripId)).name).toBe('Lab');
    const duplicate = await api.duplicateTrip(t.tripId, { newTargetMs: t.targetMs + day });
    expect(duplicate.trip.tripId).not.toBe(t.tripId);
    expect((await api.getTripTraffic(t.tripId)).summaryDurationMin).toBeNull();
    await api.updateSelection({ baseRev: 0, clientMutationId: 'select', selectedTripId: t.tripId });
    expect((await api.getOverview()).resolvedTrip?.tripId).toBe(t.tripId);
    await api.deleteTrip(t.tripId);
    expect((await api.getOverview()).resolvedTrip).toBeNull();
    await expect(api.updateTrip(t.tripId, { ...update, clientMutationId: 'gone' })).rejects.toMatchObject({
      status: 410,
    });
  });

  it('keeps plan revisions and 10-minute scenarios independent', async () => {
    const tripId = trip.tripId;
    const weatherSnapshot = (await api.getOverview()).weather!;
    const plan = await api.computePlan({ tripId, threshold: 0.95, direction: 'outbound', weatherSnapshot });
    const body = {
      expectedInputRevision: trip.inputRevision,
      expectedPlanRevision: trip.planRevision,
      chosenDepartureMs: plan.chosenDepartureMs!,
      signedScenario: plan.signedScenario,
      clientMutationId: 'choose',
      manualChoice: false,
    };
    const chosen = await api.commitChoice(tripId, body);
    expect((await api.getPlan(tripId)).plan).toEqual(chosen.plan);
    expect(await api.commitChoice(tripId, body)).toMatchObject({ replayed: true });
    await expect(api.commitChoice(tripId, { ...body, clientMutationId: 'stale' })).rejects.toMatchObject({
      status: 409,
    });
    clock = plan.scenarioExpiresAtMs;
    await expect(
      api.commitChoice(tripId, {
        ...body,
        expectedPlanRevision: chosen.plan.planRevision,
        clientMutationId: 'expired',
      }),
    ).rejects.toMatchObject({ status: 409, envelope: { error: { code: 'REPLAN_REQUIRED' } } });
  });

  it('serves tracker, progress, push and leg routes with shared response schemas', async () => {
    const id = trip.tripId;
    const chosen = await api.commitChoice(id, {
      expectedInputRevision: trip.inputRevision,
      expectedPlanRevision: trip.planRevision,
      clientMutationId: 'manual',
      chosenDepartureMs: clock + 60_000,
      manualChoice: true,
    });
    await api.startFogMode(id, {
      expectedInputRevision: trip.inputRevision,
      expectedPlanRevision: chosen.plan.planRevision,
    });
    const legId = trip.outboundLegs[0].legId;
    await api.updateProgress(id, {
      clientMutationId: 'p',
      baseRev: 0,
      eventTimeMs: clock,
      legId,
      source: 'manual',
    });
    await api.reportLegDelay(id, legId, {
      clientMutationId: 'd',
      baseRev: 0,
      eventTimeMs: clock,
      reportedLateMin: 10,
    });
    expect((await api.getFogModeStatus(id)).tracks[0].manual?.reportedLateMin).toBe(10);
    const legs = {
      clientMutationId: 'leg',
      baseRev: trip.rev,
      outboundLegs: [],
      returnLegs: [],
      transfers: [],
    };
    await expect(api.replaceLegs(id, legs)).rejects.toMatchObject({ status: 422 });
    const change = await api.switchFogMode(id, { confirmed: true, alternativeId: 'test', stopIds: [] });
    expect((await api.undoFogMode(id)).epoch).toBeGreaterThan(change.epoch);
    expect((await api.stopFogMode(id)).stopped).toBe(true);
    expect(await api.replaceLegs(id, legs)).toMatchObject({ applied: true });
    const push = await api.subscribePush({ endpoint: baseUrl, keys: { p256dh: 'mock', auth: 'mock' } });
    expect(await api.deletePushSubscription(push.id)).toEqual({ deleted: true });
  });

  it('makes notice, terrace and draft flows available to consumers', async () => {
    const notice = {
      originalText: '<lab>',
      source: 'fixture',
      clientMutationId: 'n',
      importance: 'normal' as const,
    };
    await api.createAnnouncement(notice);
    const [saved] = (await api.listAnnouncements()).items;
    expect(saved.originalText).toBe(notice.originalText);
    await api.updateAnnouncement(saved.id, { clientMutationId: 'u', baseRev: saved.rev, userNotes: 'Lab' });
    expect((await api.listAnnouncements()).items[0].userNotes).toBe('Lab');
    await api.deleteAnnouncement(saved.id);
    expect((await api.listAnnouncements()).items).toHaveLength(0);
    await api.upsertTerrace({ clientMutationId: 't', terrace: terraceSmall });
    expect((await api.listTerraces()).items[0].name).toBe(terraceSmall.name);
    expect(await api.deleteTerrace(terraceSmall.terraceId)).toEqual({ deleted: true });
    const { draftId } = await api.createVoiceUploadUrl({ contentType: 'audio/webm', sizeBytes: 2048 });
    expect((await api.getAnnouncementDraft(draftId)).draftId).toBe(draftId);
    expect(
      (await api.confirmAnnouncementDraft(draftId, { ...notice, clientMutationId: 'confirm' })).originalText,
    ).toBe(notice.originalText);
  });
});
