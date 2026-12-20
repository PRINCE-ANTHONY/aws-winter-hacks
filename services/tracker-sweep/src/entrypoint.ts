import { DynamoDbDocumentStore, type DynamoDocClientLike } from '@winterwise/shared';
import {
  createLambdaReconcileInvoker,
  createSweepSchedulerReader,
  type SweepLambdaClientLike,
  type SweepSchedulerClientLike,
} from './aws-adapters';
import type { ActiveRunRef } from './index';
import { createTrackerSweepLambdaHandler, type TrackerSweepLambdaEnv } from './lambda';

export interface TrackerSweepRuntimeEnv extends TrackerSweepLambdaEnv {
  TRACKER_API_ARN: string;
}

export interface TrackerSweepRuntimeDeps {
  env: TrackerSweepRuntimeEnv;
  docClient: DynamoDocClientLike;
  schedulerClient: SweepSchedulerClientLike;
  lambdaClient: SweepLambdaClientLike;
  loadKnownRuns?: () => Promise<readonly ActiveRunRef[]>;
  nowMs?: () => number;
}

export function createTrackerSweepRuntimeHandler(deps: TrackerSweepRuntimeDeps) {
  const store = new DynamoDbDocumentStore(deps.docClient, deps.env.TABLE_NAME);
  const scheduler = createSweepSchedulerReader({
    scheduler: deps.schedulerClient,
    allowedTripGroup: deps.env.SCHEDULER_GROUP_TRIPS.trim(),
  });
  const reconciler = createLambdaReconcileInvoker({
    lambda: deps.lambdaClient,
    functionArn: deps.env.TRACKER_API_ARN,
  });
  return createTrackerSweepLambdaHandler({
    env: deps.env,
    store,
    scheduler,
    reconciler,
    loadKnownRuns: deps.loadKnownRuns ?? (async () => []),
    nowMs: deps.nowMs,
  });
}

type SdkModule = Record<string, new (...args: unknown[]) => unknown>;
const loadSdk = (specifier: string): Promise<SdkModule> => import(specifier) as Promise<SdkModule>;

let cachedHandler: ReturnType<typeof createTrackerSweepLambdaHandler> | undefined;
let initPromise: Promise<ReturnType<typeof createTrackerSweepLambdaHandler>> | undefined;

async function initRuntimeHandler() {
  const [
    { DynamoDBClient },
    { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand },
    { SchedulerClient, ListSchedulesCommand, GetScheduleCommand },
    { LambdaClient, InvokeCommand },
  ] = await Promise.all([
    loadSdk('@aws-sdk/client-dynamodb'),
    loadSdk('@aws-sdk/lib-dynamodb'),
    loadSdk('@aws-sdk/client-scheduler'),
    loadSdk('@aws-sdk/client-lambda'),
  ]);

  const ddbDoc = (
    DynamoDBDocumentClient as unknown as {
      from(client: unknown, options?: unknown): { send(cmd: unknown): Promise<unknown> };
    }
  ).from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const sched = new SchedulerClient({}) as { send(cmd: unknown): Promise<unknown> };
  const lambda = new LambdaClient({}) as { send(cmd: unknown): Promise<unknown> };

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

  const schedulerClient: SweepSchedulerClientLike = {
    listSchedules: (input) =>
      sched.send(new ListSchedulesCommand(input)) as ReturnType<
        SweepSchedulerClientLike['listSchedules']
      >,
    getSchedule: (input) =>
      sched.send(new GetScheduleCommand(input)) as ReturnType<SweepSchedulerClientLike['getSchedule']>,
  };

  const lambdaClient: SweepLambdaClientLike = {
    invoke: (input) => lambda.send(new InvokeCommand(input)) as ReturnType<SweepLambdaClientLike['invoke']>,
  };

  return createTrackerSweepRuntimeHandler({
    env: process.env as unknown as TrackerSweepRuntimeEnv,
    docClient,
    schedulerClient,
    lambdaClient,
  });
}

/** AWS Lambda entrypoint (`Handler: dist/handler.handler` in services/tracker/template.yaml). */
export async function handler() {
  if (!cachedHandler) {
    initPromise ??= initRuntimeHandler();
    cachedHandler = await initPromise;
  }
  return cachedHandler();
}
