import type { LegDef } from '@winterwise/contracts';
import type { RoadBoundsFetcher, RoadLegBounds } from './plan';

const DEFAULT_ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const DEFAULT_TIMEOUT_MS = 2000;
export const DEFAULT_ROUTES_CACHE_TTL_MS = 10 * 60_000;
export const MAX_WALK_DISTANCE_KM = 4;
const DEPARTURE_BUCKET_MS = 5 * 60_000;

export interface GoogleRoutesClientOptions {
  apiKey: string;
  endpoint?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
  /** Optional hook invoked when Google Routes responds with HTTP 429 (100/day free cap). */
  onQuotaExhausted?: (legId: string) => void;
}

function toWaypoint(placeId?: string, coord?: { lat: number; lon: number }): Record<string, unknown> | null {
  if (placeId) return { placeId };
  if (coord) return { location: { latLng: { latitude: coord.lat, longitude: coord.lon } } };
  return null;
}

function toTravelMode(mode: LegDef['mode']): 'DRIVE' | 'TWO_WHEELER' | 'WALK' {
  if (mode === 'walk') return 'WALK';
  if (mode === 'two_wheeler') return 'TWO_WHEELER';
  return 'DRIVE';
}

export function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLon / 2);
  const h = s1 * s1 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * s2 * s2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function parseGoogleDurationMinutes(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)s$/.exec(raw.trim());
  if (!match) return null;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return seconds / 60;
}

async function fetchSingleTrafficModel(
  opts: GoogleRoutesClientOptions,
  legId: string,
  origin: Record<string, unknown>,
  destination: Record<string, unknown>,
  travelMode: 'DRIVE' | 'TWO_WHEELER' | 'WALK',
  departureMs: number,
  trafficModel: 'OPTIMISTIC' | 'PESSIMISTIC',
): Promise<number | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const endpoint = opts.endpoint ?? DEFAULT_ROUTES_URL;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body: Record<string, unknown> = {
      origin,
      destination,
      travelMode,
      departureTime: new Date(departureMs).toISOString(),
    };
    if (travelMode !== 'WALK') {
      body.routingPreference = 'TRAFFIC_AWARE_OPTIMAL';
      body.trafficModel = trafficModel;
    }

    const res = await fetchImpl(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': opts.apiKey,
        // Spec §11.5: request ONLY scalar duration — never polylines, geometry, or steps.
        'X-Goog-FieldMask': 'routes.duration',
      },
      body: JSON.stringify(body),
    });
    if (res.status === 429) {
      opts.onQuotaExhausted?.(legId);
      return null;
    }
    if (!res.ok) return null;

    const json = (await res.json()) as { routes?: Array<{ duration?: unknown }> };
    return parseGoogleDurationMinutes(json.routes?.[0]?.duration);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ephemeral Google Routes v2 OPTIMISTIC / PESSIMISTIC fetcher (spec v3.7 §7.2, §11.5; Z handoff):
 *  - Returns ONLY in-memory { m, M } minutes and discards responses immediately.
 *  - Intentionally returns raw { m, M } even when M < m so route-api's plan.ts rejects
 *    inverted bounds with HTTP 422 rather than silently treating them as unavailable (null).
 *  - Caches { m, M } strictly in memory (default 10 min) to protect free 100/day Routes quota.
 *  - Enforces a 4 km walk cap when both coordinates are available.
 *  - Fires optional onQuotaExhausted hook on HTTP 429 without retrying or persisting.
 */
export function createGoogleRoutesBoundsFetcher(
  opts: GoogleRoutesClientOptions,
): RoadBoundsFetcher {
  const cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_ROUTES_CACHE_TTL_MS;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, { value: RoadLegBounds; expiresAtMs: number }>();

  return async (leg: LegDef, departureMs: number): Promise<RoadLegBounds | null> => {
    if (!opts.apiKey) return null;
    const origin = toWaypoint(leg.fromPlaceId, leg.fromCoord);
    const destination = toWaypoint(leg.toPlaceId, leg.toCoord);
    if (!origin || !destination) return null;

    const travelMode = toTravelMode(leg.mode);
    // Walk cap (Z handoff): skip > 4 km walks before spending API quota.
    if (travelMode === 'WALK' && leg.fromCoord && leg.toCoord) {
      if (haversineKm(leg.fromCoord, leg.toCoord) > MAX_WALK_DISTANCE_KM) {
        return null;
      }
    }

    const bucket = Math.floor(departureMs / DEPARTURE_BUCKET_MS);
    const cacheKey = `${travelMode}|${leg.fromPlaceId ?? ''}|${leg.fromCoord?.lat ?? ''},${leg.fromCoord?.lon ?? ''}|${leg.toPlaceId ?? ''}|${leg.toCoord?.lat ?? ''},${leg.toCoord?.lon ?? ''}|${bucket}`;
    const nowMs = now();
    if (cacheTtlMs > 0) {
      const hit = cache.get(cacheKey);
      if (hit && hit.expiresAtMs > nowMs) return hit.value;
      if (hit) cache.delete(cacheKey);
    }

    const [m, M] = await Promise.all([
      fetchSingleTrafficModel(opts, leg.legId, origin, destination, travelMode, departureMs, 'OPTIMISTIC'),
      fetchSingleTrafficModel(opts, leg.legId, origin, destination, travelMode, departureMs, 'PESSIMISTIC'),
    ]);
    if (m === null || M === null) return null;
    const result: RoadLegBounds = { m, M };
    if (cacheTtlMs > 0 && M >= m) {
      cache.set(cacheKey, { value: result, expiresAtMs: nowMs + cacheTtlMs });
    }
    return result;
  };
}
