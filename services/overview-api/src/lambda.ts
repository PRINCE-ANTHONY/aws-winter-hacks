import type { ApiResponse, AuthConfig, DocumentStore } from '@winterwise/shared';
import { routeOverviewHttp, type HttpApiV2Event } from './handler';
import { fetchOpenMeteoWeather } from './weather';
import type { DeletionHooks } from './deletion';

export interface OverviewLambdaEnv {
  TABLE_NAME: string;
  ALLOWED_ORIGIN: string;
  JWT_SECRET: string;
  JWT_ISSUER?: string;
  JWT_AUDIENCE?: string;
  DEFAULT_LAT?: string;
  DEFAULT_LON?: string;
}

export interface OverviewLambdaFactoryDeps {
  env: OverviewLambdaEnv;
  store: DocumentStore;
  deletionHooks?: DeletionHooks;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export function parseAuthConfigFromEnv(env: Pick<OverviewLambdaEnv, 'JWT_SECRET' | 'JWT_ISSUER' | 'JWT_AUDIENCE'>): AuthConfig {
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters long');
  }
  return {
    secret: env.JWT_SECRET,
    issuer: env.JWT_ISSUER ?? 'winterwise',
    audience: env.JWT_AUDIENCE ?? 'winterwise-app',
  };
}

/**
 * Wires routeOverviewHttp to DynamoDbDocumentStore + Open-Meteo scalar weather fetcher
 * for AWS Lambda HTTP API v2 deployment (matching root template.yaml).
 */
export function createOverviewLambdaHandler(
  deps: OverviewLambdaFactoryDeps,
): (event: HttpApiV2Event) => Promise<ApiResponse> {
  const auth = parseAuthConfigFromEnv(deps.env);
  const allowedOrigins = deps.env.ALLOWED_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const lat = Number(deps.env.DEFAULT_LAT ?? '12.9716');
  const lon = Number(deps.env.DEFAULT_LON ?? '77.5946');
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);

  return async (event: HttpApiV2Event): Promise<ApiResponse> => {
    const nowMs = deps.now?.() ?? Date.now();
    // Fetch once per invocation only for GET /v1/overview.
    let cachedWeather: Awaited<ReturnType<typeof fetchOpenMeteoWeather>> | null = null;
    const loadWeather = async () => {
      if (!hasCoords) return { snapshot: null, hourly: undefined };
      if (!cachedWeather) {
        cachedWeather = await fetchOpenMeteoWeather({ lat, lon, nowMs, fetchImpl: deps.fetchImpl });
      }
      return cachedWeather;
    };

    return routeOverviewHttp(event, {
      store: deps.store,
      auth,
      allowedOrigins,
      now: () => nowMs,
      deletionHooks: deps.deletionHooks,
      getWeather: async () => (await loadWeather()).snapshot,
      getHourlyWeather: async () => (await loadWeather()).hourly,
    });
  };
}

