import {
  TransactionCancelledError,
  type CancellationReason,
  type DocumentStore,
  type Key,
  type StoreCondition,
  type StoredItem,
  type TxAction,
} from './store';

const MAX_TX_ACTIONS = 100;

/**
 * Minimal structural subset of @aws-sdk/lib-dynamodb's DynamoDBDocumentClient.
 * Allows plugging in the AWS SDK v3 client in Lambda (or a fake in unit tests)
 * without forcing @aws-sdk/* into offline workspace installs.
 */
export interface DynamoDocClientLike {
  getItem(input: {
    TableName: string;
    Key: Key;
    ConsistentRead?: boolean;
  }): Promise<{ Item?: Record<string, unknown> }>;

  query(input: {
    TableName: string;
    KeyConditionExpression: string;
    ExpressionAttributeNames: Record<string, string>;
    ExpressionAttributeValues: Record<string, unknown>;
    ConsistentRead?: boolean;
    ExclusiveStartKey?: Record<string, unknown>;
  }): Promise<{
    Items?: Array<Record<string, unknown>>;
    LastEvaluatedKey?: Record<string, unknown>;
  }>;

  transactWrite(input: {
    TransactItems: Array<Record<string, unknown>>;
  }): Promise<void>;
}

interface ExprState {
  names: Record<string, string>;
  values: Record<string, unknown>;
  nameCount: number;
  valueCount: number;
}

function createExprState(): ExprState {
  return { names: {}, values: {}, nameCount: 0, valueCount: 0 };
}

function addName(state: ExprState, attr: string): string {
  for (const [alias, existing] of Object.entries(state.names)) {
    if (existing === attr) return alias;
  }
  const alias = `#n${state.nameCount++}`;
  state.names[alias] = attr;
  return alias;
}

function addValue(state: ExprState, val: unknown): string {
  const alias = `:v${state.valueCount++}`;
  state.values[alias] = val;
  return alias;
}

export function compileCondition(
  cond: StoreCondition | undefined,
  state: ExprState,
): string | undefined {
  if (!cond) return undefined;
  const parts: string[] = [];
  const pkAlias = addName(state, 'pk');

  if (cond.exists) parts.push(`attribute_exists(${pkAlias})`);
  if (cond.notExists) parts.push(`attribute_not_exists(${pkAlias})`);
  if (cond.equals) {
    for (const [k, v] of Object.entries(cond.equals)) {
      parts.push(`${addName(state, k)} = ${addValue(state, v)}`);
    }
  }
  if (cond.lt) {
    for (const [k, v] of Object.entries(cond.lt)) {
      parts.push(`${addName(state, k)} < ${addValue(state, v)}`);
    }
  }
  if (cond.gt) {
    for (const [k, v] of Object.entries(cond.gt)) {
      parts.push(`${addName(state, k)} > ${addValue(state, v)}`);
    }
  }
  if (cond.gte) {
    for (const [k, v] of Object.entries(cond.gte)) {
      parts.push(`${addName(state, k)} >= ${addValue(state, v)}`);
    }
  }
  return parts.length > 0 ? parts.join(' AND ') : undefined;
}

function compileTxAction(tableName: string, action: TxAction): Record<string, unknown> {
  const state = createExprState();
  const conditionExpression = compileCondition(action.condition, state);
  const attachExpr = (target: Record<string, unknown>) => {
    if (conditionExpression) target.ConditionExpression = conditionExpression;
    if (Object.keys(state.names).length > 0) target.ExpressionAttributeNames = state.names;
    if (Object.keys(state.values).length > 0) target.ExpressionAttributeValues = state.values;
  };

  if (action.kind === 'conditionCheck') {
    const req: Record<string, unknown> = { TableName: tableName, Key: { pk: action.key.pk, sk: action.key.sk } };
    attachExpr(req);
    return { ConditionCheck: req };
  }

  if (action.kind === 'delete') {
    const req: Record<string, unknown> = { TableName: tableName, Key: { pk: action.key.pk, sk: action.key.sk } };
    attachExpr(req);
    return { Delete: req };
  }

  if (action.kind === 'put') {
    const req: Record<string, unknown> = {
      TableName: tableName,
      Item: { ...action.item, pk: action.key.pk, sk: action.key.sk },
    };
    attachExpr(req);
    return { Put: req };
  }

  // kind === 'update'
  const setClauses: string[] = [];
  for (const [k, v] of Object.entries(action.set)) {
    if (k === 'pk' || k === 'sk') continue;
    setClauses.push(`${addName(state, k)} = ${addValue(state, v)}`);
  }
  if (action.setNested) {
    for (const [mapKey, patch] of Object.entries(action.setNested)) {
      const mapAlias = addName(state, mapKey);
      for (const [subKey, subVal] of Object.entries(patch)) {
        setClauses.push(`${mapAlias}.${addName(state, subKey)} = ${addValue(state, subVal)}`);
      }
    }
  }
  if (setClauses.length === 0) {
    throw new Error(`EMPTY_UPDATE: update action for ${action.key.pk} / ${action.key.sk} has no attributes to set`);
  }

  const req: Record<string, unknown> = {
    TableName: tableName,
    Key: { pk: action.key.pk, sk: action.key.sk },
    UpdateExpression: `SET ${setClauses.join(', ')}`,
  };
  attachExpr(req);
  return { Update: req };
}

function isTransactionCancelledException(
  err: unknown,
): err is { name: string; CancellationReasons?: Array<{ Code?: string; Message?: string }> } {
  return (
    typeof err === 'object' &&
    err !== null &&
    ((err as { name?: string }).name === 'TransactionCanceledException' ||
      (err as { name?: string }).name === 'ConditionalCheckFailedException')
  );
}

/**
 * Production DynamoDB adapter implementing DocumentStore (spec v3.7 §6).
 * Preserves the exact atomic/validation contract of InMemoryDocumentStore:
 *  - <= 100 actions per transaction
 *  - no duplicate (pk, sk) within one transaction
 *  - paginated strongly-consistent prefix queries
 *  - TransactionCanceledException mapped to TransactionCancelledError
 */
export class DynamoDbDocumentStore implements DocumentStore {
  constructor(
    private readonly client: DynamoDocClientLike,
    private readonly tableName: string,
  ) {
    if (!tableName) throw new Error('DynamoDbDocumentStore requires a non-empty tableName');
  }

  async get(key: Key, options?: { consistentRead?: boolean }): Promise<StoredItem | null> {
    const res = await this.client.getItem({
      TableName: this.tableName,
      Key: { pk: key.pk, sk: key.sk },
      ...(options?.consistentRead ? { ConsistentRead: true } : {}),
    });
    return res.Item ? (res.Item as StoredItem) : null;
  }

  async queryPrefix(
    pk: string,
    skPrefix: string,
    options?: { consistentRead?: boolean },
  ): Promise<StoredItem[]> {
    const out: StoredItem[] = [];
    let startKey: Record<string, unknown> | undefined;

    do {
      const res = await this.client.query({
        TableName: this.tableName,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ExpressionAttributeNames: { '#pk': 'pk', '#sk': 'sk' },
        ExpressionAttributeValues: { ':pk': pk, ':prefix': skPrefix },
        ...(options?.consistentRead ? { ConsistentRead: true } : {}),
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      });
      for (const item of res.Items ?? []) {
        out.push(item as StoredItem);
      }
      startKey = res.LastEvaluatedKey;
    } while (startKey);

    return out;
  }

  async transactWrite(actions: TxAction[]): Promise<void> {
    if (actions.length === 0) return;
    if (actions.length > MAX_TX_ACTIONS) {
      throw new Error(`TX_LIMIT_EXCEEDED: ${actions.length} > ${MAX_TX_ACTIONS}`);
    }

    const seenKeys = new Set<string>();
    for (const a of actions) {
      const id = `${a.key.pk}\0${a.key.sk}`;
      if (seenKeys.has(id)) {
        throw new Error(`DUPLICATE_KEY: transaction targets ${a.key.pk} / ${a.key.sk} more than once`);
      }
      seenKeys.add(id);
    }

    const transactItems = actions.map((action) => compileTxAction(this.tableName, action));

    try {
      await this.client.transactWrite({ TransactItems: transactItems });
    } catch (err) {
      if (isTransactionCancelledException(err)) {
        const rawReasons = err.CancellationReasons ?? [];
        const reasons: CancellationReason[] = [];
        for (let i = 0; i < rawReasons.length; i++) {
          const r = rawReasons[i];
          if (!r?.Code || r.Code === 'None') continue;
          const action = actions[i];
          reasons.push({
            index: i,
            itemType: action?.itemType ?? 'UNKNOWN',
            code: r.Code,
            message: r.Message ?? `DynamoDB cancelled ${action?.itemType ?? 'item'}: ${r.Code}`,
          });
        }
        if (reasons.length === 0 && actions[0]) {
          reasons.push({
            index: 0,
            itemType: actions[0].itemType,
            code: err.name,
            message: `DynamoDB transaction cancelled: ${err.name}`,
          });
        }
        throw new TransactionCancelledError(reasons);
      }
      throw err;
    }
  }
}

