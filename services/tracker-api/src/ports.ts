import type { AuthConfig, DocumentStore } from '@winterwise/shared';

export interface ScheduleTargetInput {
  deviceId: string;
  tripId: string;
  generation: number;
}

export interface ScheduleRecord {
  name: string;
  groupName: string;
  targetArn: string;
  input: ScheduleTargetInput;
  endDateMs: number;
  maximumRetryAttempts: 0;
  flexibleTimeWindowMode: 'OFF';
}

export interface SchedulerPort {
  create(record: ScheduleRecord): Promise<{ created: boolean }>;
  get(groupName: string, name: string): Promise<ScheduleRecord | null>;
  delete(groupName: string, name: string): Promise<void>;
}

/**
 * In-memory SchedulerPort for unit and race tests (matches EventBridge Scheduler semantics).
 */
export class InMemoryScheduler implements SchedulerPort {
  readonly schedules = new Map<string, ScheduleRecord>();
  private readonly key = (groupName: string, name: string) => `${groupName}::${name}`;

  async create(record: ScheduleRecord): Promise<{ created: boolean }> {
    const k = this.key(record.groupName, record.name);
    if (this.schedules.has(k)) {
      return { created: false };
    }
    this.schedules.set(k, structuredClone(record));
    return { created: true };
  }

  async get(groupName: string, name: string): Promise<ScheduleRecord | null> {
    const found = this.schedules.get(this.key(groupName, name));
    return found ? structuredClone(found) : null;
  }

  async delete(groupName: string, name: string): Promise<void> {
    this.schedules.delete(this.key(groupName, name));
  }

  listByGroup(groupName: string): ScheduleRecord[] {
    const out: ScheduleRecord[] = [];
    for (const r of this.schedules.values()) {
      if (r.groupName === groupName && r.name.startsWith('w-')) {
        out.push(structuredClone(r));
      }
    }
    return out;
  }
}

export interface TrackerApiDeps {
  store: DocumentStore;
  auth: AuthConfig;
  serverKey: string;
  scheduler: SchedulerPort;
  tripScheduleGroup: string;
  tickTargetArn: string;
  nowMs?: () => number;
  allowedOrigins?: readonly string[];
}

export type InternalTrackerEvent =
  | { internal: true; op: 'stop'; deviceId: string; tripId: string; generation: number; reason: string }
  | { internal: true; op: 'endTrip'; deviceId: string; tripId: string; generation: number; reason: string }
  | { internal: true; op: 'recreate'; deviceId: string; tripId: string; generation: number }
  | {
      internal: true;
      op: 'reconcile';
      action: 'stop_orphan' | 'recreate_schedule' | 'fail_run' | 'repair_slot';
      scheduleName?: string;
      deviceId?: string;
      tripId?: string;
      generation?: number;
      slotId?: number;
    }
  | { internal: true; op: 'eraseTrip'; deviceId: string; tripId: string }
  | { internal: true; op: 'eraseDevice'; deviceId: string };
