import { describe, expect, it, vi } from 'vitest';
import {
  DynamoDbDocumentStore,
  TransactionCancelledError,
  type DynamoDocClientLike,
  type TxAction,
} from '../src/index';

function makeFakeClient() {
  return {
    getItem: vi.fn<DynamoDocClientLike['getItem']>(async () => ({ Item: undefined })),
    query: vi.fn<DynamoDocClientLike['query']>(async () => ({ Items: [] })),
    transactWrite: vi.fn<DynamoDocClientLike['transactWrite']>(async () => undefined),
  };
}

describe('DynamoDbDocumentStore (spec §6)', () => {
  it('passes ConsistentRead on get and paginates queryPrefix until LastEvaluatedKey is absent', async () => {
    const client = makeFakeClient();
    client.getItem.mockResolvedValueOnce({ Item: { pk: 'DEVICE#d1', sk: 'PROFILE', status: 'active' } });
    client.query
      .mockResolvedValueOnce({
        Items: [{ pk: 'DEVICE#d1', sk: 'TRIP#1' }],
        LastEvaluatedKey: { pk: 'DEVICE#d1', sk: 'TRIP#1' },
      })
      .mockResolvedValueOnce({
        Items: [{ pk: 'DEVICE#d1', sk: 'TRIP#2' }],
      });

    const store = new DynamoDbDocumentStore(client, 'winterwise-dev');
    const item = await store.get({ pk: 'DEVICE#d1', sk: 'PROFILE' }, { consistentRead: true });
    expect(item?.status).toBe('active');
    expect(client.getItem).toHaveBeenCalledWith({
      TableName: 'winterwise-dev',
      Key: { pk: 'DEVICE#d1', sk: 'PROFILE' },
      ConsistentRead: true,
    });

    const trips = await store.queryPrefix('DEVICE#d1', 'TRIP#', { consistentRead: true });
    expect(trips.map((t) => t.sk)).toEqual(['TRIP#1', 'TRIP#2']);
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(client.query.mock.calls[1][0].ExclusiveStartKey).toEqual({ pk: 'DEVICE#d1', sk: 'TRIP#1' });
  });

  it('compiles conditionCheck, put, delete, and nested map updates with safe expression aliases', async () => {
    const client = makeFakeClient();
    const store = new DynamoDbDocumentStore(client, 'winterwise-dev');

    const actions: TxAction[] = [
      {
        kind: 'conditionCheck',
        key: { pk: 'DEVICE#d1', sk: 'PROFILE' },
        itemType: 'PROFILE',
        condition: { equals: { status: 'active' } },
      },
      {
        kind: 'update',
        key: { pk: 'TRIP#d1#t1', sk: 'TRACK#l1' },
        itemType: 'TRACK#',
        set: { updatedAtMs: 1234 },
        setNested: { live: { delayMin: 5, source: 'feed' } },
        condition: { exists: true, lt: { version: 3 }, gte: { rev: 1 } },
      },
      {
        kind: 'put',
        key: { pk: 'TRIP#d1#t1', sk: 'MUT#m1' },
        itemType: 'MUT#',
        item: { digest: 'abc' },
        condition: { notExists: true },
      },
      {
        kind: 'delete',
        key: { pk: 'TRIP#d1#t1', sk: 'LEG#old' },
        itemType: 'LEG#',
      },
    ];

    await store.transactWrite(actions);
    expect(client.transactWrite).toHaveBeenCalledTimes(1);
    const items = client.transactWrite.mock.calls[0][0].TransactItems;
    expect(items).toHaveLength(4);

    // ConditionCheck compiles equals safely
    const cc = items[0].ConditionCheck as Record<string, unknown>;
    expect(cc.ConditionExpression).toContain('=');

    // Update compiles both top-level SET and nested map SET with ConditionExpression
    const upd = items[1].Update as Record<string, unknown>;
    expect(String(upd.UpdateExpression)).toMatch(/^SET /);
    expect(String(upd.UpdateExpression)).toContain('.');
    expect(String(upd.ConditionExpression)).toContain('attribute_exists(');
    expect(String(upd.ConditionExpression)).toContain('<');
    expect(String(upd.ConditionExpression)).toContain('>=');

    // Put embeds pk/sk and notExists
    const put = items[2].Put as { Item: Record<string, unknown>; ConditionExpression: string };
    expect(put.Item).toMatchObject({ pk: 'TRIP#d1#t1', sk: 'MUT#m1', digest: 'abc' });
    expect(put.ConditionExpression).toContain('attribute_not_exists(');

    // Delete targets exact key
    expect(items[3].Delete).toEqual({
      TableName: 'winterwise-dev',
      Key: { pk: 'TRIP#d1#t1', sk: 'LEG#old' },
    });
  });

  it('rejects duplicate keys and >100 actions before calling DynamoDB', async () => {
    const client = makeFakeClient();
    const store = new DynamoDbDocumentStore(client, 'winterwise-dev');

    await expect(
      store.transactWrite([
        { kind: 'delete', key: { pk: 'P', sk: 'S' }, itemType: 'A' },
        { kind: 'delete', key: { pk: 'P', sk: 'S' }, itemType: 'B' },
      ]),
    ).rejects.toThrow(/DUPLICATE_KEY/);

    const tooMany: TxAction[] = Array.from({ length: 101 }, (_, i) => ({
      kind: 'delete',
      key: { pk: 'P', sk: `S#${i}` },
      itemType: 'LEG#',
    }));
    await expect(store.transactWrite(tooMany)).rejects.toThrow(/TX_LIMIT_EXCEEDED/);
    expect(client.transactWrite).not.toHaveBeenCalled();
  });

  it('maps TransactionCanceledException into TransactionCancelledError with itemTypes', async () => {
    const client = makeFakeClient();
    const err = Object.assign(new Error('cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [{ Code: 'None' }, { Code: 'ConditionalCheckFailed', Message: 'stale rev' }],
    });
    client.transactWrite.mockRejectedValueOnce(err);

    const store = new DynamoDbDocumentStore(client, 'winterwise-dev');
    await expect(
      store.transactWrite([
        { kind: 'conditionCheck', key: { pk: 'DEVICE#d1', sk: 'PROFILE' }, itemType: 'PROFILE', condition: { exists: true } },
        { kind: 'update', key: { pk: 'TRIP#d1#t1', sk: 'HEADER' }, itemType: 'HEADER', set: { rev: 2 } },
      ]),
    ).rejects.toThrow(TransactionCancelledError);
  });
});

