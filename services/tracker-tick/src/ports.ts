import type { LiveTrackMap } from '@winterwise/contracts';
import type { DocumentStore } from '@winterwise/shared';

export interface RoutesEstimate {
  readonly mMin: number;
  readonly maxMin: number;
  readonly fetchedAtMs: number;
}

export interface RoutesFetcherPort {
  fetchRoadLeg(legId: string, requestTimeMs: number): Promise<RoutesEstimate | null>;
}

export interface LiveFeedPort {
  fetchLegStatus(legId: string, nowMs: number): Promise<LiveTrackMap | null>;
}

export type DeliveryOutcome =
  | { readonly status: 'sent' }
  | { readonly status: 'gone'; readonly statusCode: 404 | 410 }
  | { readonly status: 'failed'; readonly error: string };

export interface DeliveryPort {
  sendWebPush(params: {
    subscriptionId: string;
    endpoint: string;
    keys: { p256dh: string; auth: string };
    alertId: string;
    band: string;
    tripId: string;
  }): Promise<DeliveryOutcome>;
  publishSns(params: { alertId: string; band: string; tripId: string }): Promise<DeliveryOutcome>;
}

export interface TrackerApiInvokerPort {
  stop(params: { deviceId: string; tripId: string; generation: number; reason: string }): Promise<void>;
  endTrip(params: { deviceId: string; tripId: string; generation: number; reason: string }): Promise<void>;
}

export interface TrackerTickDeps {
  store: DocumentStore;
  serverKey: string;
  routes: RoutesFetcherPort;
  liveFeed: LiveFeedPort;
  delivery: DeliveryPort;
  trackerApi: TrackerApiInvokerPort;
  /** In-memory only (spec 9.1 & 11.5); never persisted to DynamoDB or disk. */
  routesMemoryCache?: Map<string, RoutesEstimate>;
  routesCacheMaxAgeMs?: number;
  tickBudgetMs?: number;
  nowMs?: () => number;
  workerId?: () => string;
}

export type TrackerTickEvent =
  | { kind: 'maintenance' }
  | {
      deviceId: string;
      tripId: string;
      generation: number;
      'aws.scheduler.scheduled-time'?: string;
      scheduledTimeMs?: number;
    };

export interface TrackerTickResult {
  readonly mode: 'maintenance' | 'tick';
  readonly outcome:
    | 'drained'
    | 'ignored_stale_event'
    | 'skipped_not_active'
    | 'skipped_lease_busy'
    | 'skipped_watermark'
    | 'committed'
    | 'recomputed_and_committed'
    | 'ended_trip'
    | 'stopped_guard_failure'
    | 'guard_retry_exhausted';
  readonly deliveredCount: number;
  readonly alertId?: string;
  readonly p?: number;
  readonly bandOnly?: boolean;
  readonly failStreak?: number;
}
