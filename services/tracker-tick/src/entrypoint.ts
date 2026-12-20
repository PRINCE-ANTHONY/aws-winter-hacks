import { DynamoDbDocumentStore, type DynamoDocClientLike } from '@winterwise/shared';
import {
  createLambdaTrackerApiInvoker,
  createSnsDeliveryPort,
  type LambdaInvokeClientLike,
  type SnsPublishClientLike,
} from './aws-adapters';
import { createTrackerTickLambdaHandler, type TrackerTickLambdaEnv } from './lambda';
import type { LiveFeedPort, TrackerTickEvent } from './ports';

export interface TrackerTickRuntimeEnv extends TrackerTickLambdaEnv {
  TRACKER_API_ARN: string;
  ALARM_TOPIC_ARN: string;
}

export interface TrackerTickRuntimeDeps {
  env: TrackerTickRuntimeEnv;
  docClient: DynamoDocClientLike;
  lambdaClient: LambdaInvokeClientLike;
  snsClient: SnsPublishClientLike;
  liveFeed?: LiveFeedPort;
  nowMs?: () => number;
}

export function createTrackerTickRuntimeHandler(deps: TrackerTickRuntimeDeps) {
  const store = new DynamoDbDocumentStore(deps.docClient, deps.env.TABLE_NAME);
  const trackerApi = createLambdaTrackerApiInvoker({
    lambda: deps.lambdaClient,
    functionArn: deps.env.TRACKER_API_ARN,
  });
  const delivery = createSnsDeliveryPort({
    sns: deps.snsClient,
    topicArn: deps.env.ALARM_TOPIC_ARN,
  });
  const liveFeed: LiveFeedPort = deps.liveFeed ?? {
    fetchLegStatus: async () => null,
  };
  return createTrackerTickLambdaHandler({
    env: deps.env,
    store,
    liveFeed,
    delivery,
    trackerApi,
    nowMs: deps.nowMs,
  });
}

type SdkModule = Record<string, new (...args: unknown[]) => unknown>;
const loadSdk = (specifier: string): Promise<SdkModule> => import(specifier) as Promise<SdkModule>;

let cachedHandler: ReturnType<typeof createTrackerTickLambdaHandler> | undefined;
let initPromise: Promise<ReturnType<typeof createTrackerTickLambdaHandler>> | undefined;

async function initRuntimeHandler() {
  const [
    { DynamoDBClient },
    { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand },
    { LambdaClient, InvokeCommand },
    { SNSClient, PublishCommand },
  ] = await Promise.all([
    loadSdk('@aws-sdk/client-dynamodb'),
    loadSdk('@aws-sdk/lib-dynamodb'),
    loadSdk('@aws-sdk/client-lambda'),
    loadSdk('@aws-sdk/client-sns'),
  ]);

  const ddbDoc = (
    DynamoDBDocumentClient as unknown as {
      from(client: unknown, options?: unknown): { send(cmd: unknown): Promise<unknown> };
    }
  ).from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const lambda = new LambdaClient({}) as { send(cmd: unknown): Promise<unknown> };
  const sns = new SNSClient({}) as { send(cmd: unknown): Promise<unknown> };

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

  const lambdaClient: LambdaInvokeClientLike = {
    invoke: (input) => lambda.send(new InvokeCommand(input)) as ReturnType<LambdaInvokeClientLike['invoke']>,
  };

  const snsClient: SnsPublishClientLike = {
    publish: (input) => sns.send(new PublishCommand(input)) as ReturnType<SnsPublishClientLike['publish']>,
  };

  return createTrackerTickRuntimeHandler({
    env: process.env as unknown as TrackerTickRuntimeEnv,
    docClient,
    lambdaClient,
    snsClient,
  });
}

/** AWS Lambda entrypoint (`Handler: dist/handler.handler` in services/tracker/template.yaml). */
export async function handler(event: TrackerTickEvent) {
  if (!cachedHandler) {
    initPromise ??= initRuntimeHandler();
    cachedHandler = await initPromise;
  }
  return cachedHandler(event);
}
