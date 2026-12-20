import type { ApiResponse, AuthConfig, DocumentStore } from '@winterwise/shared';
import { routeTripsHttp, type RouteHttpApiV2Event } from './handler';
import { createGoogleRoutesBoundsFetcher } from './routes-client';

export interface RouteLambdaEnv {
  TABLE_NAME: string;
  ALLOWED_ORIGIN: string;
  JWT_SECRET: string;
  JWT_ISSUER?: string;
  JWT_AUDIENCE?: string;
  GOOGLE_ROUTES_API_KEY?: string;
}

export interface RouteLambdaFactoryDeps {
  env: RouteLambdaEnv;
  store: DocumentStore;
  invokeTrackerEraseTrip?: (deviceId: string, tripId: string) => Promise<void>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Wires routeTripsHttp to DynamoDbDocumentStore + ephemeral Google Routes v2 bounds fetcher
 * for AWS Lambda HTTP API v2 deployment (matching root template.yaml).
 */
export function createRouteLambdaHandler(
  deps: RouteLambdaFactoryDeps,
): (event: RouteHttpApiV2Event) => Promise<ApiResponse> {
  if (!deps.env.JWT_SECRET || deps.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters long');
  }
  const auth: AuthConfig = {
    secret: deps.env.JWT_SECRET,
    issuer: deps.env.JWT_ISSUER ?? 'winterwise',
    audience: deps.env.JWT_AUDIENCE ?? 'winterwise-app',
  };
  const allowedOrigins = deps.env.ALLOWED_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const fetchRoadBounds = deps.env.GOOGLE_ROUTES_API_KEY
    ? createGoogleRoutesBoundsFetcher({
        apiKey: deps.env.GOOGLE_ROUTES_API_KEY,
        fetchImpl: deps.fetchImpl,
      })
    : undefined;

  return (event: RouteHttpApiV2Event) =>
    routeTripsHttp(event, {
      store: deps.store,
      auth,
      allowedOrigins,
      now: deps.now,
      fetchRoadBounds,
      invokeTrackerEraseTrip: deps.invokeTrackerEraseTrip,
    });
}

