import { SK, slotPk, tripPk, type DocumentStore } from '@winterwise/shared';

export { trackerSweepAllowList } from './allowlist';
export {
  createTrackerSweepLambdaHandler,
  type TrackerSweepLambdaEnv,
  type TrackerSweepLambdaFactoryDeps,
} from './lambda';
export {
  createLambdaReconcileInvoker,
  createSweepSchedulerReader,
  type SweepLambdaClientLike,
  type SweepSchedulerClientLike,
} from './aws-adapters';

export interface SweepScheduleSummary {
  readonly name: string;
  readonly groupName: string;
  readonly input: { readonly deviceId: string; readonly tripId: string; readonly generation: number };
}

export interface SweepSchedulerReader {
  /** Lists ONLY the winterwise-trips group (names w-*). Never lists winterwise-maint. */
  listTripSchedules(groupName: string): Promise<SweepScheduleSummary[]>;
}

export interface ReconcileAction {
  readonly internal: true;
  readonly op: 'reconcile';
  readonly action: 'stop_orphan' | 'recreate_schedule' | 'fail_run' | 'repair_slot';
  readonly scheduleName?: string;
  readonly deviceId?: string;
  readonly tripId?: string;
  readonly generation?: number;
  readonly slotId?: number;
}

export interface ReconcileInvoker {
  invokeReconcile(event: ReconcileAction): Promise<void>;
}

export interface ActiveRunRef {
  readonly deviceId: string;
  readonly tripId: string;
  readonly generation: number;
}

export interface TrackerSweepDeps {
  readonly store: DocumentStore;
  readonly scheduler: SweepSchedulerReader;
  readonly reconciler: ReconcileInvoker;
  readonly tripScheduleGroup: string;
  readonly maintScheduleGroup: string;
  readonly knownRuns: readonly ActiveRunRef[];
  readonly nowMs?: () => number;
  readonly stuckGraceMs?: number;
}

const DEFAULT_STUCK_GRACE_MS = 5 * 60_000;
const SLOT_IDS = [1, 2, 3, 4, 5] as const;

/**
 * Spec 5.1, 5.3, 9.3 read-only daily sweep:
 * - Zero write permissions; NEVER lists or touches winterwise-maint.
 * - Compares schedules (winterwise-trips w-*), RUN, WORK#RUN, and SLOT rows in both directions.
 * - Invokes tracker-api reconcile for every discrepancy; reconcile re-reads and re-validates.
 */
export async function runTrackerSweep(
  deps: TrackerSweepDeps,
): Promise<{ invoked: ReconcileAction[] }> {
  if (deps.tripScheduleGroup === deps.maintScheduleGroup) {
    throw new Error('SWEEP_GUARD: tripScheduleGroup must never equal maintScheduleGroup');
  }
  const now = deps.nowMs ? deps.nowMs() : Date.now();
  const stuckGraceMs = deps.stuckGraceMs ?? DEFAULT_STUCK_GRACE_MS;
  const invoked: ReconcileAction[] = [];

  const schedules = (await deps.scheduler.listTripSchedules(deps.tripScheduleGroup)).filter(
    (s) => s.groupName === deps.tripScheduleGroup && s.name.startsWith('w-'),
  );
  const schedByRunKey = new Map<string, SweepScheduleSummary>();
  const runKey = (deviceId: string, tripId: string, generation: number) =>
    `${deviceId}#${tripId}#${generation}`;

  // Direction 1: schedules -> RUN (detect orphan schedules)
  for (const sched of schedules) {
    schedByRunKey.set(runKey(sched.input.deviceId, sched.input.tripId, sched.input.generation), sched);
    const run = await deps.store.get(
      { pk: tripPk(sched.input.deviceId, sched.input.tripId), sk: SK.RUN },
      { consistentRead: true },
    );
    const valid =
      run &&
      run.owner === sched.input.deviceId &&
      run.generation === sched.input.generation &&
      (run.state === 'ACTIVE' || run.state === 'STARTING');
    if (!valid) {
      const action: ReconcileAction = {
        internal: true,
        op: 'reconcile',
        action: 'stop_orphan',
        scheduleName: sched.name,
      };
      await deps.reconciler.invokeReconcile(action);
      invoked.push(action);
    }
  }

  // Direction 2: RUN -> schedules (missing schedule or stuck STARTING/STOPPING)
  for (const ref of deps.knownRuns) {
    const run = await deps.store.get(
      { pk: tripPk(ref.deviceId, ref.tripId), sk: SK.RUN },
      { consistentRead: true },
    );
    if (!run || run.generation !== ref.generation) continue;

    if (run.state === 'ACTIVE' && !schedByRunKey.has(runKey(ref.deviceId, ref.tripId, ref.generation))) {
      const action: ReconcileAction = {
        internal: true,
        op: 'reconcile',
        action: 'recreate_schedule',
        deviceId: ref.deviceId,
        tripId: ref.tripId,
        generation: ref.generation,
      };
      await deps.reconciler.invokeReconcile(action);
      invoked.push(action);
    } else if (
      (run.state === 'STARTING' || run.state === 'STOPPING') &&
      now - Number(run.updatedAtMs ?? run.createdAtMs ?? now) > stuckGraceMs
    ) {
      const action: ReconcileAction = {
        internal: true,
        op: 'reconcile',
        action: 'fail_run',
        deviceId: ref.deviceId,
        tripId: ref.tripId,
        generation: ref.generation,
      };
      await deps.reconciler.invokeReconcile(action);
      invoked.push(action);
    }
  }

  // Slot consistency check (1..5)
  for (const slotId of SLOT_IDS) {
    const slotRow = await deps.store.get({ pk: slotPk(slotId), sk: 'STATE' }, { consistentRead: true });
    if (!slotRow || slotRow.state === 'free') continue;
    const owner = String(slotRow.owner ?? '');
    const tripId = String(slotRow.tripId ?? '');
    const gen = Number(slotRow.generation ?? -1);
    const run =
      owner && tripId
        ? await deps.store.get({ pk: tripPk(owner, tripId), sk: SK.RUN }, { consistentRead: true })
        : null;
    const stillOwned =
      run && run.generation === gen && (run.state === 'ACTIVE' || run.state === 'STARTING');
    if (!stillOwned) {
      const action: ReconcileAction = {
        internal: true,
        op: 'reconcile',
        action: 'repair_slot',
        slotId,
        deviceId: owner || undefined,
        tripId: tripId || undefined,
        generation: gen >= 0 ? gen : undefined,
      };
      await deps.reconciler.invokeReconcile(action);
      invoked.push(action);
    }
  }

  return { invoked };
}
