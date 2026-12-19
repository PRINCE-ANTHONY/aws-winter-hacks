import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ComputePlanResponseSchema,
  CreateDeviceResponseSchema,
  CreateTripResponseSchema,
  DeleteDeviceResponseSchema,
  DeletionStatusResponseSchema,
  ListAnnouncementsResponseSchema,
  ListTerracesResponseSchema,
  ListTripsResponseSchema,
  OverviewResponseSchema,
  createApiClient,
} from '@winterwise/contracts';
import { plan20000840, weatherFog } from '@winterwise/contracts/fixtures';
import { createMockServer } from '../../apps/web/src/mocks/server';

const NOW = plan20000840.nowMs;
const BASE_URL = 'https://mock.winterwise.test';
const server = createMockServer({ baseUrl: BASE_URL, now: () => NOW });

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterAll(() => {
  server.close();
});

describe('MSW mock contract verification against shared Zod schemas (CONTRACT_VERSION 1.2.0)', () => {
  it('validates A MSW handlers via P createApiClient including DELETE /device auth header (A REQ-1)', async () => {
    let token: string | null = null;
    const client = createApiClient({
      baseUrl: BASE_URL,
      getToken: () => token,
    });

    const dev = CreateDeviceResponseSchema.parse(await client.createDevice());
    token = dev.accessToken;

    const createdTrip = CreateTripResponseSchema.parse(
      await client.createTrip({
        clientMutationId: 'msw-trip-1',
        name: 'MSW Campus Run',
        timeZone: 'Asia/Kolkata',
        targetMs: plan20000840.targetMs,
        campusBufferMin: 10,
        marginMin: 0,
        outboundLegs: plan20000840.legs,
        returnLegs: [],
        transfers: [],
      }),
    );

    const trips = ListTripsResponseSchema.parse(await client.listTrips());
    expect(trips.items.length).toBeGreaterThanOrEqual(1);

    const plan = ComputePlanResponseSchema.parse(
      await client.computePlan({
        tripId: createdTrip.trip.tripId,
        direction: 'outbound',
        threshold: 0.95,
        weatherSnapshot: { ...weatherFog.snapshot, fetchedAtMs: NOW },
      }),
    );
    expect(plan.signedScenario.length).toBeGreaterThan(0);

    const overview = OverviewResponseSchema.parse(await client.getOverview(createdTrip.trip.tripId));
    expect(overview.resolvedTrip?.tripId).toBe(createdTrip.trip.tripId);

    ListAnnouncementsResponseSchema.parse(await client.listAnnouncements());
    ListTerracesResponseSchema.parse(await client.listTerraces());

    const receiptId = '00112233445566778899aabbccddeeff';
    const del = DeleteDeviceResponseSchema.parse(await client.deleteDevice({ receiptId }));
    expect(del.receiptId).toBe(receiptId);

    // Clear token to prove GET /deletions/{receiptId} works post-revocation without Bearer auth
    token = null;
    const status = DeletionStatusResponseSchema.parse(await client.getDeletionStatus(receiptId));
    expect(['deleting', 'complete']).toContain(status.status);
  });
});
