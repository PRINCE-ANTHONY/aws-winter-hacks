import type { HourlyWeather, WeatherSnapshot } from '@winterwise/contracts';
import { getCorsHeaders, jsonResponse, type ApiResponse, type AuthConfig, type DocumentStore } from '@winterwise/shared';
import { handleCreateDevice, handleRefreshDevice } from './device';
import {
  handleCreateAnnouncement,
  handleDeleteAnnouncement,
  handleDeleteTerrace,
  handleGetOverview,
  handleListAnnouncements,
  handleListTerraces,
  handleUpdateAnnouncement,
  handleUpdateSelection,
  handleUpsertTerrace,
} from './overview';
import { handleDeleteDevice, handleGetDeletionStatus, type DeletionHooks } from './deletion';

export interface HttpApiV2Event {
  rawPath: string;
  rawQueryString?: string;
  headers?: Record<string, string | undefined>;
  body?: string;
  requestContext: {
    http: {
      method: string;
      sourceIp?: string;
    };
  };
}

export interface OverviewCoords {
  lat: number;
  lon: number;
}

export interface OverviewRouterDeps {
  store: DocumentStore;
  auth: AuthConfig;
  allowedOrigins: readonly string[];
  now?: () => number;
  deletionHooks?: DeletionHooks;
  /** Optional weather snapshot provider for GET /v1/overview (A REQ-2; optional ?lat=&lon= coords per Z handoff). */
  getWeather?: (tripId?: string, coords?: OverviewCoords) => Promise<WeatherSnapshot | null>;
  /** Optional preceding-hour UTC series provider for GET /v1/overview (H REQ-1; optional ?lat=&lon= coords). */
  getHourlyWeather?: (tripId?: string, coords?: OverviewCoords) => Promise<HourlyWeather[] | undefined>;
}

function parseCoordsQuery(params: URLSearchParams): OverviewCoords | undefined {
  const latRaw = params.get('lat');
  const lonRaw = params.get('lon');
  if (latRaw === null || lonRaw === null || latRaw.trim() === '' || lonRaw.trim() === '') return undefined;
  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return undefined;
  return { lat, lon };
}

function header(headers: Record<string, string | undefined> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

function withCors(res: ApiResponse, cors: Record<string, string>): ApiResponse {
  return { ...res, headers: { ...res.headers, ...cors } };
}

/**
 * Pure API Gateway HTTP API v2 router for overview-api (spec v3.7 §12).
 */
export async function routeOverviewHttp(event: HttpApiV2Event, deps: OverviewRouterDeps): Promise<ApiResponse> {
  const method = event.requestContext.http.method.toUpperCase();
  const path = event.rawPath;
  const origin = header(event.headers, 'origin');
  const cors = getCorsHeaders(origin, deps.allowedOrigins);
  if (method === 'OPTIONS') return withCors({ statusCode: 204, headers: {}, body: '' }, cors);

  const authHeader = header(event.headers, 'authorization');
  const sourceIp = event.requestContext.http.sourceIp ?? '0.0.0.0';
  const nowMs = deps.now?.() ?? Date.now();
  const ctx = { store: deps.store, auth: deps.auth, authHeader, nowMs };

  let res: ApiResponse;
  if (method === 'POST' && path === '/v1/device') {
    res = await handleCreateDevice({ store: deps.store, auth: deps.auth, sourceIp, nowMs });
  } else if (method === 'POST' && path === '/v1/device/refresh') {
    res = await handleRefreshDevice({ store: deps.store, auth: deps.auth, rawBody: event.body, nowMs });
  } else if (method === 'DELETE' && path === '/v1/device') {
    res = await handleDeleteDevice({ store: deps.store, auth: deps.auth, authHeader, rawBody: event.body, nowMs });
  } else if (method === 'GET' && path.startsWith('/v1/deletions/')) {
    const receiptId = decodeURIComponent(path.slice('/v1/deletions/'.length));
    res = await handleGetDeletionStatus({
      store: deps.store,
      auth: deps.auth,
      receiptId,
      sourceIp,
      nowMs,
      hooks: deps.deletionHooks,
    });
  } else if (method === 'PUT' && path === '/v1/device/selection') {
    res = await handleUpdateSelection({ ...ctx, rawBody: event.body });
  } else if (method === 'GET' && path === '/v1/overview') {
    const params = new URLSearchParams(event.rawQueryString ?? '');
    const tripId = params.get('tripId') ?? undefined;
    const coords = parseCoordsQuery(params);
    const weather = deps.getWeather ? await deps.getWeather(tripId, coords) : null;
    const hourlyWeather = deps.getHourlyWeather ? await deps.getHourlyWeather(tripId, coords) : undefined;
    res = await handleGetOverview({ ...ctx, tripId, weather, hourlyWeather });
  } else if (method === 'GET' && path === '/v1/announcements') {
    res = await handleListAnnouncements(ctx);
  } else if (method === 'POST' && path === '/v1/announcements') {
    res = await handleCreateAnnouncement({ ...ctx, rawBody: event.body });
  } else if (method === 'PUT' && path.startsWith('/v1/announcements/')) {
    const id = decodeURIComponent(path.slice('/v1/announcements/'.length));
    res = await handleUpdateAnnouncement({ ...ctx, id, rawBody: event.body });
  } else if (method === 'DELETE' && path.startsWith('/v1/announcements/')) {
    const id = decodeURIComponent(path.slice('/v1/announcements/'.length));
    res = await handleDeleteAnnouncement({ ...ctx, id });
  } else if (method === 'GET' && path === '/v1/terrace') {
    res = await handleListTerraces(ctx);
  } else if (method === 'PUT' && path === '/v1/terrace') {
    res = await handleUpsertTerrace({ ...ctx, rawBody: event.body });
  } else if (method === 'DELETE' && path.startsWith('/v1/terrace/')) {
    const id = decodeURIComponent(path.slice('/v1/terrace/'.length));
    res = await handleDeleteTerrace({ ...ctx, id });
  } else {
    res = jsonResponse(404, { error: { code: 'NOT_FOUND', message: `No route for ${method} ${path}` } });
  }

  return withCors(res, cors);
}

