import type { DocumentStore } from '@winterwise/shared';
import {
  runTrackerSweep,
  type ActiveRunRef,
  type ReconcileAction,
  type ReconcileInvoker,
  type SweepSchedulerReader,
} from './index';

export interface TrackerSweepLambdaEnv {
  TABLE_NAME: string;
  SCHEDULER_GROUP_TRIPS: string;
  SCHEDULER_GROUP_MAINT: string;
  STUCK_GRACE_MS?: string;
}

export interface TrackerSweepLambdaFactoryDeps {
  env: TrackerSweepLambdaEnv;
  store: DocumentStore;
  scheduler: SweepSchedulerReader;
  reconciler: ReconcileInvoker;
  loadKnownRuns: () => Promise<readonly ActiveRunRef[]>;
  nowMs?: () => number;
}

function parseStuckGraceMs(raw?: string): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Env-validated AWS Lambda handler factory for the read-only daily tracker-sweep (spec v3.7 §5.1, §9.3).
 * Refuses to construct when tripScheduleGroup equals maintScheduleGroup or required env vars are missing.
 */
export function createTrackerSweepLambdaHandler(
  deps: TrackerSweepLambdaFactoryDeps,
): () => Promise<{ invoked: ReconcileAction[] }> {
  const { env } = deps;
  if (!env.TABLE_NAME?.trim()) {
    throw new Error('TABLE_NAME must be set');
  }
  const tripScheduleGroup = env.SCHEDULER_GROUP_TRIPS?.trim();
  const maintScheduleGroup = env.SCHEDULER_GROUP_MAINT?.trim();
  if (!tripScheduleGroup) {
    throw new Error('SCHEDULER_GROUP_TRIPS must be set');
  }
  if (!maintScheduleGroup) {
    throw new Error('SCHEDULER_GROUP_MAINT must be set');
  }
  if (tripScheduleGroup === maintScheduleGroup) {
    throw new Error('SWEEP_GUARD: tripScheduleGroup must never equal maintScheduleGroup');
  }

  const stuckGraceMs = parseStuckGraceMs(env.STUCK_GRACE_MS);

  return async () => {
    const knownRuns = await deps.loadKnownRuns();
    return runTrackerSweep({
      store: deps.store,
      scheduler: deps.scheduler,
      reconciler: deps.reconciler,
      tripScheduleGroup,
      maintScheduleGroup,
      knownRuns,
      stuckGraceMs,
      nowMs: deps.nowMs,
    });
  };
}
