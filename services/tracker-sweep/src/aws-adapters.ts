import type { ReconcileAction, ReconcileInvoker, SweepScheduleSummary, SweepSchedulerReader } from './index';

/**
 * Minimal structural subset of @aws-sdk/client-scheduler for read-only sweep (spec v3.7 §5.1, §9.3).
 */
export interface SweepSchedulerClientLike {
  listSchedules(input: { GroupName: string; NamePrefix: string; NextToken?: string }): Promise<{
    Schedules?: Array<{ Name?: string; GroupName?: string }>;
    NextToken?: string;
  }>;
  getSchedule(input: { Name: string; GroupName: string }): Promise<{
    Name?: string;
    GroupName?: string;
    Target?: { Input?: string };
  }>;
}

/**
 * Minimal structural subset of @aws-sdk/client-lambda for reconcile-only IAM invokes.
 */
export interface SweepLambdaClientLike {
  invoke(input: {
    FunctionName: string;
    InvocationType: 'RequestResponse';
    Payload: Uint8Array;
  }): Promise<{ FunctionError?: string; Payload?: Uint8Array }>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Lists ONLY `w-*` schedules inside allowedTripGroup (never lists winterwise-maint).
 * Skips malformed target payloads cleanly so one corrupt entry cannot abort the sweep.
 */
export function createSweepSchedulerReader(opts: {
  scheduler: SweepSchedulerClientLike;
  allowedTripGroup: string;
}): SweepSchedulerReader {
  if (!opts.allowedTripGroup?.trim()) {
    throw new Error('SWEEP_GUARD: allowedTripGroup must be non-empty');
  }

  return {
    async listTripSchedules(groupName: string): Promise<SweepScheduleSummary[]> {
      if (groupName !== opts.allowedTripGroup) {
        throw new Error(`SWEEP_GUARD: refusing to list group outside ${opts.allowedTripGroup}`);
      }

      const out: SweepScheduleSummary[] = [];
      let nextToken: string | undefined;
      do {
        const page = await opts.scheduler.listSchedules({
          GroupName: groupName,
          NamePrefix: 'w-',
          ...(nextToken ? { NextToken: nextToken } : {}),
        });
        for (const item of page.Schedules ?? []) {
          if (!item.Name || !item.Name.startsWith('w-')) continue;
          const detail = await opts.scheduler.getSchedule({ Name: item.Name, GroupName: groupName });
          if (!detail.Target?.Input) continue;
          try {
            const parsed = JSON.parse(detail.Target.Input) as Partial<SweepScheduleSummary['input']>;
            if (
              typeof parsed.deviceId === 'string' &&
              typeof parsed.tripId === 'string' &&
              typeof parsed.generation === 'number'
            ) {
              out.push({
                name: detail.Name ?? item.Name,
                groupName: detail.GroupName ?? groupName,
                input: {
                  deviceId: parsed.deviceId,
                  tripId: parsed.tripId,
                  generation: parsed.generation,
                },
              });
            }
          } catch {
            // Skip malformed target input; do not abort sweep.
          }
        }
        nextToken = page.NextToken;
      } while (nextToken);

      return out;
    },
  };
}

/**
 * Invokes tracker-api with reconcile events ONLY via RequestResponse IAM invoke.
 */
export function createLambdaReconcileInvoker(opts: {
  lambda: SweepLambdaClientLike;
  functionArn: string;
}): ReconcileInvoker {
  if (!opts.functionArn?.trim()) {
    throw new Error('TRACKER_API_ARN must be non-empty');
  }

  return {
    async invokeReconcile(event: ReconcileAction): Promise<void> {
      if (event.internal !== true || event.op !== 'reconcile') {
        throw new Error('SWEEP_GUARD: sweep may invoke reconcile only');
      }
      const res = await opts.lambda.invoke({
        FunctionName: opts.functionArn,
        InvocationType: 'RequestResponse',
        Payload: encoder.encode(JSON.stringify(event)),
      });
      if (res.FunctionError) {
        throw new Error(`reconcile ${event.action} failed: ${res.FunctionError}`);
      }
      if (res.Payload) {
        const parsed = JSON.parse(decoder.decode(res.Payload)) as { ok?: boolean; detail?: string };
        if (parsed.ok === false) {
          throw new Error(`reconcile ${event.action} rejected: ${parsed.detail ?? 'unknown'}`);
        }
      }
    },
  };
}
