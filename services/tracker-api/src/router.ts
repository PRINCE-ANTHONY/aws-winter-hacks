import { HttpError, errorResponse, type ApiResponse } from '@winterwise/shared';
import {
  handleDeletePushSubscription,
  handleGetFogModeStatus,
  handleReportLegDelay,
  handleStartFogMode,
  handleStopFogMode,
  handleSubscribePush,
  handleSwitchFogMode,
  handleUndoFogMode,
  handleUpdateProgress,
} from './handlers';
import type { TrackerApiDeps } from './ports';

export interface TrackerHttpRequest {
  method: string;
  path: string;
  authorization?: string;
  rawBody?: string;
}

const decode = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, 'BAD_REQUEST', 'Invalid path encoding');
  }
};

/**
 * Dispatches all 9 tracker HTTP routes under /v1 (spec section 12).
 * Privileged internal operations are intentionally NOT reachable over HTTP (spec 5.2).
 */
export async function routeTrackerRequest(
  deps: TrackerApiDeps,
  req: TrackerHttpRequest,
): Promise<ApiResponse> {
  try {
    const method = req.method.toUpperCase();
    const path = req.path.split('?')[0].replace(/\/+$/, '') || '/';

    let m: RegExpExecArray | null;

    if (method === 'POST' && (m = /^\/v1\/fogmode\/([^/]+)\/start$/.exec(path))) {
      return handleStartFogMode(deps, { authorization: req.authorization, tripId: decode(m[1]), rawBody: req.rawBody });
    }
    if (method === 'POST' && (m = /^\/v1\/fogmode\/([^/]+)\/stop$/.exec(path))) {
      return handleStopFogMode(deps, { authorization: req.authorization, tripId: decode(m[1]) });
    }
    if (method === 'POST' && (m = /^\/v1\/fogmode\/([^/]+)\/switch$/.exec(path))) {
      return handleSwitchFogMode(deps, { authorization: req.authorization, tripId: decode(m[1]), rawBody: req.rawBody });
    }
    if (method === 'POST' && (m = /^\/v1\/fogmode\/([^/]+)\/undo$/.exec(path))) {
      return handleUndoFogMode(deps, { authorization: req.authorization, tripId: decode(m[1]) });
    }
    if (method === 'GET' && (m = /^\/v1\/fogmode\/([^/]+)\/status$/.exec(path))) {
      return handleGetFogModeStatus(deps, { authorization: req.authorization, tripId: decode(m[1]) });
    }
    if (method === 'PUT' && (m = /^\/v1\/trips\/([^/]+)\/progress$/.exec(path))) {
      return handleUpdateProgress(deps, { authorization: req.authorization, tripId: decode(m[1]), rawBody: req.rawBody });
    }
    if (method === 'POST' && (m = /^\/v1\/trips\/([^/]+)\/legs\/([^/]+)\/report$/.exec(path))) {
      return handleReportLegDelay(deps, {
        authorization: req.authorization,
        tripId: decode(m[1]),
        legId: decode(m[2]),
        rawBody: req.rawBody,
      });
    }
    if (method === 'POST' && path === '/v1/push/subscribe') {
      return handleSubscribePush(deps, { authorization: req.authorization, rawBody: req.rawBody });
    }
    if (method === 'DELETE' && (m = /^\/v1\/push\/([^/]+)$/.exec(path))) {
      return handleDeletePushSubscription(deps, { authorization: req.authorization, id: decode(m[1]) });
    }

    throw new HttpError(404, 'NOT_FOUND', `Route not found: ${method} ${path}`);
  } catch (err) {
    return errorResponse(err);
  }
}
