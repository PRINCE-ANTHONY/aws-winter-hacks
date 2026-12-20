import type { LegDef } from '@winterwise/contracts';
import type { DocumentStore } from '@winterwise/shared';
import type {
  DeliveryPort,
  LiveFeedPort,
  RoutesEstimate,
  RoutesFetcherPort,
  TrackerApiInvokerPort,
  TrackerTickEvent,
  TrackerTickResult,
} from './ports';
import { createTrackerGoogleRoutesFetcher } from './routes-client';
import { handleTrackerTick } from './tick';

const DEFAULT_CACHE_MAX_AGE_MS = 300_000;

export interface TrackerTickLambdaEnv {
  TABLE_NAME: string;
  SERVER_KEY: string;
  ROUTES_CACHE_MAX_AGE_MS?: string;
  GOOGLE_ROUTES_API_KEY?: string;
}

export interface TrackerTickLambdaFactoryDeps {
  env: TrackerTickLambdaEnv;
  store: DocumentStore;
  liveFeed: LiveFeedPort;
  delivery: DeliveryPort;
  trackerApi: TrackerApiInvokerPort;
  routes?: RoutesFetcherPort;
  resolveLeg?: (legId: string) => LegDef | undefined;
  routesMemoryCache?: Map<string, RoutesEstimate>;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  workerId?: () => string;
}

function parseCacheMaxAgeMs(raw?: string): number {
  if (!raw) return DEFAULT_CACHE_MAX_AGE_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CACHE_MAX_AGE_MS;
}

/**
 * Env-validated AWS Lambda handler factory for tracker-tick (spec v3.7 §5.1, §9.1, §11.5).
 * Keeps Routes estimates strictly in memory inside routesMemoryCache for the container lifetime.
 */
export function createTrackerTickLambdaHandler(
  deps: TrackerTickLambdaFactoryDeps,
): (event: TrackerTickEvent) => Promise<TrackerTickResult> {
  const { env } = deps;
  if (!env.TABLE_NAME?.trim()) {
    throw new Error('TABLE_NAME must be set');
  }
  if (!env.SERVER_KEY || env.SERVER_KEY.length < 16) {
    throw new Error('SERVER_KEY must be set and at least 16 characters long');
  }

  const routesCacheMaxAgeMs = parseCacheMaxAgeMs(env.ROUTES_CACHE_MAX_AGE_MS);
  const routesMemoryCache = deps.routesMemoryCache ?? new Map<string, RoutesEstimate>();
  const routes: RoutesFetcherPort =
    deps.routes ??
    (env.GOOGLE_ROUTES_API_KEY && deps.resolveLeg
      ? createTrackerGoogleRoutesFetcher({
          apiKey: env.GOOGLE_ROUTES_API_KEY,
          resolveLeg: deps.resolveLeg,
          fetchImpl: deps.fetchImpl,
          nowMs: deps.nowMs,
        })
      : { fetchRoadLeg: async () => null });

  return (event) =>
    handleTrackerTick(
      {
        store: deps.store,
        serverKey: env.SERVER_KEY,
        routes,
        liveFeed: deps.liveFeed,
        delivery: deps.delivery,
        trackerApi: deps.trackerApi,
        routesMemoryCache,
        routesCacheMaxAgeMs,
        nowMs: deps.nowMs,
        workerId: deps.workerId,
      },
      event,
    );
}
