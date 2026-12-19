import { describe, expect, it } from 'vitest';
import { CreateTripResponseSchema } from '@winterwise/contracts';
import { sunFactorSeries, sunSideRecommend } from '@winterwise/core';
import {
  InMemoryDocumentStore,
  SK,
  devicePk,
  sha256Hex,
  signAccessToken,
  type TxAction,
} from '@winterwise/shared';
import {
  handleCreateTrip,
  handleReplaceLegs,
} from '@winterwise/route-api';

const AUTH_CFG = {
  secret: 'edge-c2-test-hmac-secret-32-bytes-minimum',
  issuer: 'winterwise',
  audience: 'winterwise-app',
};

const NOW = Date.parse('2026-12-20T06:00:00+05:30');
const TARGET = Date.parse('2026-12-21T08:40:00+05:30');

describe('EDGE #13: H Cycle 1 sun engine integration (spec 10.1-10.2)', () => {
  it('switches entire window to cloud fallback labelled "fog not captured" if any DNI hour is missing', () => {
    const t0 = Date.parse('2026-12-20T09:00:00+05:30');
    const series = sunFactorSeries(
      [
        { timeMs: t0, dniWm2: 600, cloudCoverPct: 10 },
        { timeMs: t0 + 3_600_000, dniWm2: null, cloudCoverPct: 50 },
      ],
      12.9716,
      77.5946,
    );
    expect(series.source).toBe('cloud_fallback');
    expect(series.label.toLowerCase()).toContain('fog not captured');
    expect(series.points.every((p) => p.source === 'cloud_fallback')).toBe(true);
  });

  it('heading north with morning sun in the east recommends right for winter warmth', () => {
    const morning = Date.parse('2026-12-20T08:30:00+05:30');
    const res = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 20, lengthMeters: 5000, headingDeg: 0, timestampMs: morning }],
      lat: 12.9716,
      lon: 77.5946,
      hourly: [{ timeMs: Date.parse('2026-12-20T09:00:00+05:30'), dniWm2: 650, cloudCoverPct: 5 }],
      preference: 'winter_warmth',
    });
    expect(res.reason).toBe('ok');
    expect(res.side).toBe('right');
  });

  it('fires overcast gate when time-weighted average sunFactor <= 0.30', () => {
    const morning = Date.parse('2026-12-20T09:30:00+05:30');
    const res = sunSideRecommend({
      segments: [{ legId: 'l1', durationMin: 20, lengthMeters: 5000, headingDeg: 0, timestampMs: morning }],
      lat: 12.9716,
      lon: 77.5946,
      hourly: [{ timeMs: Date.parse('2026-12-20T10:00:00+05:30'), dniWm2: 50, cloudCoverPct: 90 }],
      preference: 'winter_warmth',
    });
    expect(res.reason).toBe('overcast');
    expect(res.side).toBe('none');
  });
});

describe('EDGE #18: worst-case full 24-leg replace fits within 54 DynamoDB actions (spec 6.3)', () => {
  it('replaces all 24 legs with 24 brand-new ids in exactly 54 actions', async () => {
    const baseStore = new InMemoryDocumentStore();
    let lastActionCount = 0;
    const spyStore = {
      get: baseStore.get.bind(baseStore),
      queryPrefix: baseStore.queryPrefix.bind(baseStore),
      async transactWrite(actions: TxAction[]) {
        lastActionCount = actions.length;
        return baseStore.transactWrite(actions);
      },
    };

    await baseStore.transactWrite([
      {
        kind: 'put',
        key: { pk: devicePk('d1'), sk: SK.PROFILE },
        itemType: 'PROFILE',
        item: { deviceId: 'd1', status: 'active', tokenVersion: 1, renewalDigest: sha256Hex('x') },
      },
    ]);
    const authHeader = `Bearer ${signAccessToken(AUTH_CFG, { deviceId: 'd1', tokenVersion: 1, issuedAtMs: NOW })}`;
    const leg = (legId: string, direction: 'outbound' | 'return', order: number) => ({
      legId,
      direction,
      order,
      mode: 'walk' as const,
      source: 'walk' as const,
      label: legId,
      scheduledDurationMin: 5,
    });

    const created = CreateTripResponseSchema.parse(
      JSON.parse(
        (
          await handleCreateTrip({
            store: spyStore,
            auth: AUTH_CFG,
            authHeader,
            nowMs: NOW,
            rawBody: JSON.stringify({
              clientMutationId: 'c1',
              name: 'Max Legs',
              timeZone: 'Asia/Kolkata',
              targetMs: TARGET,
              campusBufferMin: 10,
              outboundLegs: Array.from({ length: 12 }, (_, i) => leg(`old-o-${i}`, 'outbound', i)),
              returnLegs: Array.from({ length: 12 }, (_, i) => leg(`old-r-${i}`, 'return', i)),
              transfers: [],
            }),
          })
        ).body,
      ),
    ).trip;

    const rep = await handleReplaceLegs({
      store: spyStore,
      auth: AUTH_CFG,
      authHeader,
      nowMs: NOW,
      tripId: created.tripId,
      rawBody: JSON.stringify({
        clientMutationId: 'c2',
        baseRev: 0,
        outboundLegs: Array.from({ length: 12 }, (_, i) => leg(`new-o-${i}`, 'outbound', i)),
        returnLegs: Array.from({ length: 12 }, (_, i) => leg(`new-r-${i}`, 'return', i)),
        transfers: [],
      }),
    });
    expect(rep.statusCode).toBe(200);
    // 24 deletes + 24 puts + HEADER + pointer + PLAN + MUT# + TRACKSTATE check + PROFILE check = 54.
    expect(lastActionCount).toBeLessThanOrEqual(54);
    expect(lastActionCount).toBe(54);
  });
});

