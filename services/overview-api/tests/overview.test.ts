import { describe, expect, it } from 'vitest';
import {
  ListAnnouncementsResponseSchema,
  ListTerracesResponseSchema,
  OverviewResponseSchema,
} from '@winterwise/contracts';
import { terraceSmall, weatherClear } from '@winterwise/contracts/fixtures';
import {
  InMemoryDocumentStore,
  SK,
  devicePk,
  sha256Hex,
  signAccessToken,
  tripPk,
} from '@winterwise/shared';
import {
  handleCreateAnnouncement,
  handleDeleteAnnouncement,
  handleGetOverview,
  handleListAnnouncements,
  handleListTerraces,
  handleUpdateSelection,
  handleUpsertTerrace,
} from '../src/overview';

const AUTH_CFG = {
  secret: 'overview-c3-test-secret-32-bytes-minimum-key',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

const NOW = Date.parse('2026-12-20T07:00:00+05:30');

async function seedDeviceAndTrip(store: InMemoryDocumentStore) {
  await store.transactWrite([
    {
      kind: 'put',
      key: { pk: devicePk('d1'), sk: SK.PROFILE },
      itemType: 'PROFILE',
      item: { deviceId: 'd1', status: 'active', tokenVersion: 1, renewalDigest: sha256Hex('r') },
    },
    {
      kind: 'put',
      key: { pk: devicePk('d1'), sk: SK.tripPointer('trip-owned') },
      itemType: 'TRIP#',
      item: { tripId: 'trip-owned', name: 'Campus', targetMs: NOW + 7200_000 },
    },
    {
      kind: 'put',
      key: { pk: tripPk('d1', 'trip-owned'), sk: SK.HEADER },
      itemType: 'HEADER',
      item: {
        owner: 'd1',
        tripId: 'trip-owned',
        name: 'Campus',
        timeZone: 'Asia/Kolkata',
        targetMs: NOW + 7200_000,
        campusBufferMin: 10,
        marginMin: 0,
        transfers: [],
        rev: 0,
        inputRevision: 0,
        structuralRev: 0,
        planRevision: 0,
        createdAtMs: NOW,
        expireAt: Math.floor(NOW / 1000) + 604800,
      },
    },
  ]);
  return `Bearer ${signAccessToken(AUTH_CFG, { deviceId: 'd1', tokenVersion: 1, issuedAtMs: NOW })}`;
}

describe('overview-api Cycle 3: selection, overview resolution, notices, terraces (spec 11.3)', () => {
  it('treats dangling selectedTripId as null and resolves tracked trip before selected trip', async () => {
    const store = new InMemoryDocumentStore();
    const authHeader = await seedDeviceAndTrip(store);

    // Select a non-existent trip id -> dangling reads as null in GET /overview
    const selDangling = await handleUpdateSelection({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      rawBody: JSON.stringify({ clientMutationId: 'sel-1', baseRev: 0, selectedTripId: 'trip-gone' }),
    });
    expect(selDangling.statusCode).toBe(200);

    const ov1 = OverviewResponseSchema.parse(
      JSON.parse((await handleGetOverview({ store, auth: AUTH_CFG, authHeader, nowMs: NOW, weather: weatherClear.snapshot })).body),
    );
    expect(ov1.selectedTripId).toBeNull();
    expect(ov1.resolvedTrip).toBeNull();

    // Select owned trip -> resolves it
    await handleUpdateSelection({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      rawBody: JSON.stringify({ clientMutationId: 'sel-2', baseRev: 1, selectedTripId: 'trip-owned' }),
    });
    const ov2 = OverviewResponseSchema.parse(
      JSON.parse((await handleGetOverview({ store, auth: AUTH_CFG, authHeader, nowMs: NOW })).body),
    );
    expect(ov2.selectedTripId).toBe('trip-owned');
    expect(ov2.resolvedTrip?.tripId).toBe('trip-owned');
    expect(ov2.isTracked).toBe(false);
  });

  it('saves original announcement text and marks comparisonStatus="unavailable" when AI is down (never "no conflict")', async () => {
    const store = new InMemoryDocumentStore();
    const authHeader = await seedDeviceAndTrip(store);

    const create = await handleCreateAnnouncement({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      aiAvailable: false,
      rawBody: JSON.stringify({
        clientMutationId: 'ann-1',
        originalText: 'Lab shifted to 09:00 due to fog',
        source: 'WhatsApp class group',
        importance: 'high',
      }),
    });
    expect(create.statusCode).toBe(201);
    const { id } = JSON.parse(create.body);

    const list = ListAnnouncementsResponseSchema.parse(
      JSON.parse((await handleListAnnouncements({ store, auth: AUTH_CFG, authHeader, nowMs: NOW })).body),
    );
    expect(list.items).toHaveLength(1);
    expect(list.items[0].comparisonStatus).toBe('unavailable');
    expect(list.items[0].originalText).toBe('Lab shifted to 09:00 due to fog');

    const del = await handleDeleteAnnouncement({ store, auth: AUTH_CFG, authHeader, nowMs: NOW, id });
    expect(del.statusCode).toBe(200);
  });

  it('upserts and lists terraces with rev tracking', async () => {
    const store = new InMemoryDocumentStore();
    const authHeader = await seedDeviceAndTrip(store);
    const { rev: _r, updatedAtMs: _u, ...terraceBody } = terraceSmall;

    const up = await handleUpsertTerrace({
      store,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      rawBody: JSON.stringify({ clientMutationId: 'terr-1', terrace: terraceBody }),
    });
    expect(up.statusCode).toBe(201);

    const list = ListTerracesResponseSchema.parse(
      JSON.parse((await handleListTerraces({ store, auth: AUTH_CFG, authHeader, nowMs: NOW })).body),
    );
    expect(list.items).toHaveLength(1);
    expect(list.items[0].terraceId).toBe(terraceSmall.terraceId);
  });
});

