import type { ApiResponse, AuthConfig, DocumentStore } from '@winterwise/shared';
import { handleTrackerEvent, type TrackerHttpApiV2Event } from './handler';
import type { InternalTrackerEvent, SchedulerPort } from './ports';

export interface TrackerApiLambdaEnv {
  TABLE_NAME: string;
  ALLOWED_ORIGIN: string;
  JWT_SECRET: string;
  JWT_ISSUER?: string;
  JWT_AUDIENCE?: string;
  SERVER_KEY: string;
  SCHEDULER_GROUP_TRIPS: string;
  TRACKER_TICK_ARN: string;
}

export interface TrackerApiLambdaFactoryDeps {
  env: TrackerApiLambdaEnv;
  store: DocumentStore;
  scheduler: SchedulerPort;
  nowMs?: () => number;
}

/**
 * Env-validated AWS Lambda handler factory wiring handleTrackerEvent to DynamoDbDocumentStore
 * and SchedulerPort for HTTP API v2 and internal IAM invocations (matching services/tracker/template.yaml).
 */
export function createTrackerApiLambdaHandler(
  deps: TrackerApiLambdaFactoryDeps,
): (
  event: TrackerHttpApiV2Event | InternalTrackerEvent,
) => Promise<ApiResponse | { ok: boolean; action?: string; detail?: string }> {
  const { env } = deps;
  if (!env.TABLE_NAME?.trim()) {
    throw new Error('TABLE_NAME must be set');
  }
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters long');
  }
  if (!env.SERVER_KEY || env.SERVER_KEY.length < 16) {
    throw new Error('SERVER_KEY must be set and at least 16 characters long');
  }
  if (!env.SCHEDULER_GROUP_TRIPS?.trim()) {
    throw new Error('SCHEDULER_GROUP_TRIPS must be set');
  }
  if (!env.TRACKER_TICK_ARN?.trim()) {
    throw new Error('TRACKER_TICK_ARN must be set');
  }

  const auth: AuthConfig = {
    secret: env.JWT_SECRET,
    issuer: env.JWT_ISSUER ?? 'winterwise',
    audience: env.JWT_AUDIENCE ?? 'winterwise-app',
  };
  const allowedOrigins = env.ALLOWED_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return (event) =>
    handleTrackerEvent(event, {
      store: deps.store,
      auth,
      serverKey: env.SERVER_KEY,
      scheduler: deps.scheduler,
      tripScheduleGroup: env.SCHEDULER_GROUP_TRIPS.trim(),
      tickTargetArn: env.TRACKER_TICK_ARN.trim(),
      allowedOrigins,
      nowMs: deps.nowMs,
    });
}
