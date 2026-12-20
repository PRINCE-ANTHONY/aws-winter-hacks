import type { LegDef } from '@winterwise/contracts';
import type { RoadBoundsFetcher, RoadLegBounds } from './plan';

const DEFAULT_ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const DEFAULT_TIMEOUT_MS = 2000;

export interface GoogleRoutesClientOptions {
  apiKey: string;
  endpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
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
 * Ephemeral Google Routes v2 OPTIMISTIC / PESSIMISTIC fetcher (spec v3.7 §7.2, §11.5).
 * Returns ONLY in-memory { m, M } minutes and discards responses immediately.
 * Intentionally returns raw { m, M } even when M < m so route-api's plan.ts rejects
 * inverted bounds with HTTP 422 rather than silently treating them as unavailable (null).
 */
export function createGoogleRoutesBoundsFetcher(
  opts: GoogleRoutesClientOptions,
): RoadBoundsFetcher {
  return async (leg: LegDef, departureMs: number): Promise<RoadLegBounds | null> => {
    if (!opts.apiKey) return null;
    const origin = toWaypoint(leg.fromPlaceId, leg.fromCoord);
    const destination = toWaypoint(leg.toPlaceId, leg.toCoord);
    if (!origin || !destination) return null;

    const travelMode = toTravelMode(leg.mode);
    const [m, M] = await Promise.all([
      fetchSingleTrafficModel(opts, origin, destination, travelMode, departureMs, 'OPTIMISTIC'),
      fetchSingleTrafficModel(opts, origin, destination, travelMode, departureMs, 'PESSIMISTIC'),
    ]);
    if (m === null || M === null) return null;
    return { m, M };
  };
}
