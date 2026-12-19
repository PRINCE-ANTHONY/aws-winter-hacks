import { getCorsHeaders, jsonResponse, type ApiResponse, type AuthConfig, type DocumentStore } from '@winterwise/shared';
import {
  handleCreateTrip,
  handleDeleteTrip,
  handleDuplicateTrip,
  handleGetTrip,
  handleListTrips,
  handleReplaceLegs,
  handleUpdateTrip,
} from './trips';
import { handleCommitChoice, handleComputePlan, handleGetPlan, handleGetTripTraffic, type RoadBoundsFetcher } from './plan';

export interface RouteHttpApiV2Event {
  rawPath: string;
  headers?: Record<string, string | undefined>;
  body?: string;
  requestContext: {
    http: {
      method: string;
    };
  };
}

export interface RouteRouterDeps {
  store: DocumentStore;
  auth: AuthConfig;
  allowedOrigins: readonly string[];
  now?: () => number;
  fetchRoadBounds?: RoadBoundsFetcher;
  invokeTrackerEraseTrip?: (deviceId: string, tripId: string) => Promise<void>;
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
 * Pure API Gateway HTTP API v2 router for route-api (spec v3.7 §12).
 */
export async function routeTripsHttp(event: RouteHttpApiV2Event, deps: RouteRouterDeps): Promise<ApiResponse> {
  const method = event.requestContext.http.method.toUpperCase();
  const path = event.rawPath;
  const origin = header(event.headers, 'origin');
  const cors = getCorsHeaders(origin, deps.allowedOrigins);
  if (method === 'OPTIONS') return withCors({ statusCode: 204, headers: {}, body: '' }, cors);

  const authHeader = header(event.headers, 'authorization');
  const nowMs = deps.now?.() ?? Date.now();
  const ctx = { store: deps.store, auth: deps.auth, authHeader, nowMs };

  let res: ApiResponse;
  const tripSub = /^\/v1\/trips\/([^/]+)(?:\/(legs|duplicate|traffic|choice|plan))?$/.exec(path);

  if (method === 'GET' && path === '/v1/trips') {
    res = await handleListTrips(ctx);
  } else if (method === 'POST' && path === '/v1/trips') {
    res = await handleCreateTrip({ ...ctx, rawBody: event.body });
  } else if (method === 'POST' && path === '/v1/fogbudget/plan') {
    res = await handleComputePlan({ ...ctx, rawBody: event.body, fetchRoadBounds: deps.fetchRoadBounds });
  } else if (tripSub) {
    const tripId = decodeURIComponent(tripSub[1]);
    const sub = tripSub[2];
    if (!sub && method === 'GET') {
      res = await handleGetTrip({ ...ctx, tripId });
    } else if (!sub && method === 'PUT') {
      res = await handleUpdateTrip({ ...ctx, tripId, rawBody: event.body });
    } else if (!sub && method === 'DELETE') {
      res = await handleDeleteTrip({
        ...ctx,
        tripId,
        invokeTrackerEraseTrip: deps.invokeTrackerEraseTrip ?? (async () => undefined),
      });
    } else if (sub === 'legs' && method === 'PUT') {
      res = await handleReplaceLegs({ ...ctx, tripId, rawBody: event.body });
    } else if (sub === 'duplicate' && method === 'POST') {
      res = await handleDuplicateTrip({ ...ctx, tripId, rawBody: event.body });
    } else if (sub === 'traffic' && method === 'GET') {
      res = await handleGetTripTraffic({ ...ctx, tripId });
    } else if (sub === 'choice' && method === 'PUT') {
      res = await handleCommitChoice({ ...ctx, tripId, rawBody: event.body });
    } else if (sub === 'plan' && method === 'GET') {
      res = await handleGetPlan({ ...ctx, tripId });
    } else {
      res = jsonResponse(404, { error: { code: 'NOT_FOUND', message: `No route for ${method} ${path}` } });
    }
  } else {
    res = jsonResponse(404, { error: { code: 'NOT_FOUND', message: `No route for ${method} ${path}` } });
  }

  return withCors(res, cors);
}

