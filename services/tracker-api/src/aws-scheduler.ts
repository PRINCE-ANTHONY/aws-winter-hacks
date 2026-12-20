import type { ScheduleRecord, ScheduleTargetInput, SchedulerPort } from './ports';

const MAX_SCHEDULE_NAME_LENGTH = 46;

/**
 * Minimal structural subset of @aws-sdk/client-scheduler for zero-dependency deployment
 * wiring (matching services/shared/src/dynamodb-store.ts).
 */
export interface EventBridgeSchedulerClientLike {
  createSchedule(input: {
    Name: string;
    GroupName: string;
    ScheduleExpression: string;
    FlexibleTimeWindow: { Mode: 'OFF' };
    EndDate: Date;
    Target: {
      Arn: string;
      RoleArn: string;
      Input: string;
      RetryPolicy: { MaximumRetryAttempts: 0 };
      DeadLetterConfig?: { Arn: string };
    };
  }): Promise<unknown>;

  getSchedule(input: { Name: string; GroupName: string }): Promise<{
    Name?: string;
    GroupName?: string;
    EndDate?: Date | string;
    FlexibleTimeWindow?: { Mode?: string };
    Target?: {
      Arn?: string;
      Input?: string;
      RetryPolicy?: { MaximumRetryAttempts?: number };
    };
  }>;

  deleteSchedule(input: { Name: string; GroupName: string }): Promise<unknown>;
}

export interface EventBridgeSchedulerAdapterOptions {
  client: EventBridgeSchedulerClientLike;
  allowedTripGroup: string;
  roleArn: string;
  dlqArn?: string;
}

function isErrorNamed(err: unknown, name: string): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === name;
}

function parseTargetInput(raw: string | undefined): ScheduleTargetInput | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ScheduleTargetInput>;
    if (
      typeof parsed.deviceId === 'string' &&
      typeof parsed.tripId === 'string' &&
      typeof parsed.generation === 'number'
    ) {
      return {
        deviceId: parsed.deviceId,
        tripId: parsed.tripId,
        generation: parsed.generation,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Production EventBridge Scheduler adapter implementing SchedulerPort (spec v3.7 §5.1, §9.1).
 * Restricts all operations to allowedTripGroup and `w-*` schedule names <= 46 characters.
 */
export class EventBridgeSchedulerAdapter implements SchedulerPort {
  private readonly opts: EventBridgeSchedulerAdapterOptions;

  constructor(opts: EventBridgeSchedulerAdapterOptions) {
    if (!opts.allowedTripGroup?.trim()) {
      throw new Error('SCHEDULER_GUARD: allowedTripGroup must be non-empty');
    }
    if (!opts.roleArn?.trim()) {
      throw new Error('SCHEDULER_GUARD: roleArn must be non-empty');
    }
    this.opts = opts;
  }

  private assertAllowed(groupName: string, name: string): void {
    if (groupName !== this.opts.allowedTripGroup) {
      throw new Error(`SCHEDULER_GUARD: refusing group outside ${this.opts.allowedTripGroup}`);
    }
    if (!name.startsWith('w-') || name.length > MAX_SCHEDULE_NAME_LENGTH) {
      throw new Error(`SCHEDULER_GUARD: schedule name must start with w- and be <= ${MAX_SCHEDULE_NAME_LENGTH} chars`);
    }
  }

  async create(record: ScheduleRecord): Promise<{ created: boolean }> {
    this.assertAllowed(record.groupName, record.name);
    if (record.flexibleTimeWindowMode !== 'OFF' || record.maximumRetryAttempts !== 0) {
      throw new Error('SCHEDULER_GUARD: schedule must use FlexibleTimeWindow OFF and MaximumRetryAttempts 0');
    }

    try {
      await this.opts.client.createSchedule({
        Name: record.name,
        GroupName: record.groupName,
        ScheduleExpression: 'rate(1 minute)',
        FlexibleTimeWindow: { Mode: 'OFF' },
        EndDate: new Date(record.endDateMs),
        Target: {
          Arn: record.targetArn,
          RoleArn: this.opts.roleArn,
          Input: JSON.stringify(record.input),
          RetryPolicy: { MaximumRetryAttempts: 0 },
          ...(this.opts.dlqArn ? { DeadLetterConfig: { Arn: this.opts.dlqArn } } : {}),
        },
      });
      return { created: true };
    } catch (err) {
      if (isErrorNamed(err, 'ConflictException')) {
        return { created: false };
      }
      throw err;
    }
  }

  async get(groupName: string, name: string): Promise<ScheduleRecord | null> {
    this.assertAllowed(groupName, name);
    try {
      const res = await this.opts.client.getSchedule({ Name: name, GroupName: groupName });
      const input = parseTargetInput(res.Target?.Input);
      const endDateMs =
        res.EndDate instanceof Date
          ? res.EndDate.getTime()
          : typeof res.EndDate === 'string'
            ? Date.parse(res.EndDate)
            : Number.NaN;
      if (!input || !res.Target?.Arn || !Number.isFinite(endDateMs)) {
        return null;
      }
      return {
        name: res.Name ?? name,
        groupName: res.GroupName ?? groupName,
        targetArn: res.Target.Arn,
        input,
        endDateMs,
        maximumRetryAttempts: 0,
        flexibleTimeWindowMode: 'OFF',
      };
    } catch (err) {
      if (isErrorNamed(err, 'ResourceNotFoundException')) {
        return null;
      }
      throw err;
    }
  }

  async delete(groupName: string, name: string): Promise<void> {
    this.assertAllowed(groupName, name);
    try {
      await this.opts.client.deleteSchedule({ Name: name, GroupName: groupName });
    } catch (err) {
      if (isErrorNamed(err, 'ResourceNotFoundException')) {
        return;
      }
      throw err;
    }
  }
}
