import { DynamoDbDocumentStore, type ApiResponse, type DynamoDocClientLike } from '@winterwise/shared';
import type { RouteHttpApiV2Event } from './handler';
import { createRouteLambdaHandler, type RouteLambdaEnv } from './lambda';

export interface RouteRuntimeDeps {
  env: RouteLambdaEnv;
  docClient: DynamoDocClientLike;
  invokeTrackerEraseTrip?: (deviceId: string, tripId: string) => Promise<void>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export function createRouteRuntimeHandler(deps: RouteRuntimeDeps) {
  const store = new DynamoDbDocumentStore(deps.docClient, deps.env.TABLE_NAME);
  return createRouteLambdaHandler({
    env: deps.env,
    store,
    invokeTrackerEraseTrip: deps.invokeTrackerEraseTrip,
    fetchImpl: deps.fetchImpl,
    now: deps.now,
  });
}

type SdkModule = Record<string, new (...args: unknown[]) => unknown>;
const loadSdk = (specifier: string): Promise<SdkModule> => import(specifier) as Promise<SdkModule>;

let cachedHandler: Promise<(event: RouteHttpApiV2Event) => Promise<ApiResponse>> | undefined;

async function initRuntimeHandler() {
  const [
    { DynamoDBClient },
    { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand },
  ] = await Promise.all([
    loadSdk('@aws-sdk/client-dynamodb'),
    loadSdk('@aws-sdk/lib-dynamodb'),
  ]);

  const ddbDoc = (
    DynamoDBDocumentClient as unknown as {
      from(client: unknown, options?: unknown): { send(cmd: unknown): Promise<unknown> };
    }
  ).from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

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

  return createRouteRuntimeHandler({
    env: process.env as unknown as RouteLambdaEnv,
    docClient,
  });
}

/** AWS Lambda entrypoint (`Handler: dist/handler.handler` in root template.yaml). */
export async function handler(event: RouteHttpApiV2Event): Promise<ApiResponse> {
  cachedHandler ??= initRuntimeHandler();
  return (await cachedHandler)(event);
}

