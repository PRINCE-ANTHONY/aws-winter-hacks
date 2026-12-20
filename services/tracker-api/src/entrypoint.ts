import { DynamoDbDocumentStore, type DynamoDocClientLike } from '@winterwise/shared';
import type { ApiResponse } from '@winterwise/shared';
import {
  EventBridgeSchedulerAdapter,
  type EventBridgeSchedulerClientLike,
} from './aws-scheduler';
import type { TrackerHttpApiV2Event } from './handler';
import { createTrackerApiLambdaHandler, type TrackerApiLambdaEnv } from './lambda';
import type { InternalTrackerEvent } from './ports';

export interface TrackerApiRuntimeEnv extends TrackerApiLambdaEnv {
  TRIP_SCHEDULER_ROLE_ARN: string;
  SCHEDULER_DLQ_ARN?: string;
}

export interface TrackerApiRuntimeDeps {
  env: TrackerApiRuntimeEnv;
  docClient: DynamoDocClientLike;
  schedulerClient: EventBridgeSchedulerClientLike;
  nowMs?: () => number;
}

export function createTrackerApiRuntimeHandler(deps: TrackerApiRuntimeDeps) {
  const roleArn = deps.env.TRIP_SCHEDULER_ROLE_ARN?.trim();
  if (!roleArn) {
    throw new Error('TRIP_SCHEDULER_ROLE_ARN must be set');
  }
  const store = new DynamoDbDocumentStore(deps.docClient, deps.env.TABLE_NAME);
  const scheduler = new EventBridgeSchedulerAdapter({
    client: deps.schedulerClient,
    allowedTripGroup: deps.env.SCHEDULER_GROUP_TRIPS.trim(),
    roleArn,
    dlqArn: deps.env.SCHEDULER_DLQ_ARN?.trim() || undefined,
  });
  return createTrackerApiLambdaHandler({
    env: deps.env,
    store,
    scheduler,
    nowMs: deps.nowMs,
  });
}

type SdkModule = Record<string, new (...args: unknown[]) => unknown>;
const loadSdk = (specifier: string): Promise<SdkModule> => import(specifier) as Promise<SdkModule>;

let cachedHandler:
  | Promise<
      (
        event: TrackerHttpApiV2Event | InternalTrackerEvent,
      ) => Promise<ApiResponse | { ok: boolean; action?: string; detail?: string }>
    >
  | undefined;

async function initRuntimeHandler() {
  const [
    { DynamoDBClient },
    { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand },
    { SchedulerClient, CreateScheduleCommand, GetScheduleCommand, DeleteScheduleCommand },
  ] = await Promise.all([
    loadSdk('@aws-sdk/client-dynamodb'),
    loadSdk('@aws-sdk/lib-dynamodb'),
    loadSdk('@aws-sdk/client-scheduler'),
  ]);

  const ddbDoc = (
    DynamoDBDocumentClient as unknown as {
      from(client: unknown, options?: unknown): { send(cmd: unknown): Promise<unknown> };
    }
  ).from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const sched = new SchedulerClient({}) as { send(cmd: unknown): Promise<unknown> };

  const docClient: DynamoDocClientLike = {
    getItem: (input) => ddbDoc.send(new GetCommand(input)) as Promise<{ Item?: Record<string, unknown> }>,
    query: (input) =>
      ddbDoc.send(new QueryCommand(input)) as Promise<{
        Items?: Array<Record<string, unknown>>;
        LastEvaluatedKey?: Record<string, unknown>;
      }>,
    transactWrite: async (input) => {
      await ddbDoc.send(new TransactWriteCommand(input));
    },
  };

  const schedulerClient: EventBridgeSchedulerClientLike = {
    createSchedule: (input) => sched.send(new CreateScheduleCommand(input)),
    getSchedule: (input) =>
      sched.send(new GetScheduleCommand(input)) as ReturnType<
        EventBridgeSchedulerClientLike['getSchedule']
      >,
    deleteSchedule: (input) => sched.send(new DeleteScheduleCommand(input)),
  };

  return createTrackerApiRuntimeHandler({
    env: process.env as unknown as TrackerApiRuntimeEnv,
    docClient,
    schedulerClient,
  });
}

/** AWS Lambda entrypoint (`Handler: dist/handler.handler` in services/tracker/template.yaml). */
export async function handler(event: TrackerHttpApiV2Event | InternalTrackerEvent) {
  cachedHandler ??= initRuntimeHandler();
  return (await cachedHandler)(event);
}
