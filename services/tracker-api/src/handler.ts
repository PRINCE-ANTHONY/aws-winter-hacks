import { getCorsHeaders, jsonResponse, type ApiResponse } from '@winterwise/shared';
import { handleInternalOp } from './handlers';
import type { InternalTrackerEvent, TrackerApiDeps } from './ports';
import { routeTrackerRequest } from './router';

export interface TrackerHttpApiV2Event {
  rawPath: string;
  headers?: Record<string, string | undefined>;
  body?: string;
  requestContext: {
    http: {
      method: string;
    };
  };
}

function getHeader(headers: Record<string, string | undefined> | undefined, name: string): string | undefined {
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

function isInternalEvent(event: unknown): event is InternalTrackerEvent {
  return (
    typeof event === 'object' &&
    event !== null &&
    (event as Record<string, unknown>).internal === true &&
    typeof (event as Record<string, unknown>).op === 'string' &&
    !('rawPath' in event) &&
    !('requestContext' in event)
  );
}

/**
 * Pure Lambda handler adapter matching API Gateway HTTP API v2 events and internal IAM invoke events
 * (spec v3.7 §5.2 & §12). Strictly rejects events mixing HTTP fields with internal operations.
 */
export async function handleTrackerEvent(
  event: TrackerHttpApiV2Event | InternalTrackerEvent,
  deps: TrackerApiDeps,
): Promise<ApiResponse | { ok: boolean; action?: string; detail?: string }> {
  if (isInternalEvent(event)) {
    return handleInternalOp(deps, event);
  }

  const httpEvent = event as Partial<TrackerHttpApiV2Event>;
  const origin = getHeader(httpEvent.headers, 'origin');
  const cors = getCorsHeaders(origin, deps.allowedOrigins ?? []);
  const method = httpEvent.requestContext?.http?.method;
  if (typeof method !== 'string' || typeof httpEvent.rawPath !== 'string') {
    return withCors(jsonResponse(400, { code: 'BAD_REQUEST', message: 'Invalid tracker event' }), cors);
  }
  const upperMethod = method.toUpperCase();

  if (upperMethod === 'OPTIONS') {
    return withCors({ statusCode: 204, headers: {}, body: '' }, cors);
  }

  const res = await routeTrackerRequest(deps, {
    method: upperMethod,
    path: httpEvent.rawPath,
    authorization: getHeader(httpEvent.headers, 'authorization'),
    rawBody: httpEvent.body,
  });

  return withCors(res, cors);
}
