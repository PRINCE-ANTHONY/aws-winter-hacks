export interface Key {
  pk: string;
  sk: string;
}

export type StoredItem = Key & Record<string, unknown>;

export interface StoreCondition {
  exists?: boolean;
  notExists?: boolean;
  equals?: Record<string, unknown>;
  lt?: Record<string, number>;
  gt?: Record<string, number>;
  gte?: Record<string, number>;
}

export type TxAction =
  | {
      kind: 'put';
      key: Key;
      itemType: string;
      item: Record<string, unknown>;
      condition?: StoreCondition;
    }
  | {
      kind: 'update';
      key: Key;
      itemType: string;
      set: Record<string, unknown>;
      /** Optional nested map attribute merges (e.g. live / manual maps on TRACK# and PROGRESS). */
      setNested?: Record<string, Record<string, unknown>>;
      condition?: StoreCondition;
    }
  | {
      kind: 'delete';
      key: Key;
      itemType: string;
      condition?: StoreCondition;
    }
  | {
      kind: 'conditionCheck';
      key: Key;
      itemType: string;
      condition: StoreCondition;
    };

export interface CancellationReason {
  index: number;
  itemType: string;
  code: string;
  message: string;
}

export class TransactionCancelledError extends Error {
  readonly reasons: CancellationReason[];

  constructor(reasons: CancellationReason[]) {
    super(`TransactionCancelled: ${reasons.map((r) => `${r.itemType}:${r.code}`).join(', ')}`);
    this.name = 'TransactionCancelledError';
    this.reasons = reasons;
  }
}

export interface DocumentStore {
  get(key: Key, options?: { consistentRead?: boolean }): Promise<StoredItem | null>;
  queryPrefix(pk: string, skPrefix: string, options?: { consistentRead?: boolean }): Promise<StoredItem[]>;
  transactWrite(actions: TxAction[]): Promise<void>;
}

const MAX_TX_ACTIONS = 100;
const keyId = (k: Key): string => `${k.pk}\0${k.sk}`;

function deepClone<T>(v: T): T {
  return structuredClone(v);
}

function checkCondition(current: StoredItem | undefined, cond?: StoreCondition): string | null {
  if (!cond) return null;
  if (cond.notExists && current !== undefined) return 'CONDITION_ITEM_EXISTS';
  if (cond.exists && current === undefined) return 'CONDITION_ITEM_MISSING';
  if (cond.equals) {
    if (current === undefined) return 'CONDITION_ITEM_MISSING';
    for (const [k, expected] of Object.entries(cond.equals)) {
      if (current[k] !== expected) return `CONDITION_NE_${k}`;
    }
  }
  if (cond.lt) {
    if (current === undefined) return 'CONDITION_ITEM_MISSING';
    for (const [k, bound] of Object.entries(cond.lt)) {
      const val = current[k];
      if (typeof val !== 'number' || !(val < bound)) return `CONDITION_LT_${k}`;
    }
  }
  if (cond.gt) {
    if (current === undefined) return 'CONDITION_ITEM_MISSING';
    for (const [k, bound] of Object.entries(cond.gt)) {
      const val = current[k];
      if (typeof val !== 'number' || !(val > bound)) return `CONDITION_GT_${k}`;
    }
  }
  if (cond.gte) {
    if (current === undefined) return 'CONDITION_ITEM_MISSING';
    for (const [k, bound] of Object.entries(cond.gte)) {
      const val = current[k];
      if (typeof val !== 'number' || !(val >= bound)) return `CONDITION_GTE_${k}`;
    }
  }
  return null;
}

export class InMemoryDocumentStore implements DocumentStore {
  private readonly items = new Map<string, StoredItem>();

  async get(key: Key, _options?: { consistentRead?: boolean }): Promise<StoredItem | null> {
    const found = this.items.get(keyId(key));
    return found ? deepClone(found) : null;
  }

  async queryPrefix(pk: string, skPrefix: string, _options?: { consistentRead?: boolean }): Promise<StoredItem[]> {
    const out: StoredItem[] = [];
    for (const item of this.items.values()) {
      if (item.pk === pk && item.sk.startsWith(skPrefix)) {
        out.push(deepClone(item));
      }
    }
    return out.sort((a, b) => a.sk.localeCompare(b.sk));
  }

  async transactWrite(actions: TxAction[]): Promise<void> {
    if (actions.length === 0) return;
    if (actions.length > MAX_TX_ACTIONS) {
      throw new Error(`TX_LIMIT_EXCEEDED: ${actions.length} > ${MAX_TX_ACTIONS}`);
    }

    const seenKeys = new Set<string>();
    for (const a of actions) {
      const id = keyId(a.key);
      if (seenKeys.has(id)) {
        throw new Error(`DUPLICATE_KEY: transaction targets ${a.key.pk} / ${a.key.sk} more than once`);
      }
      seenKeys.add(id);
    }

    // Phase 1: check all conditions before mutating (atomic semantics).
    const reasons: CancellationReason[] = [];
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      const current = this.items.get(keyId(action.key));
      const failure = checkCondition(current, action.condition);
      if (failure) {
        reasons.push({
          index: i,
          itemType: action.itemType,
          code: failure,
          message: `Condition ${failure} failed for ${action.key.pk} / ${action.key.sk}`,
        });
      }
    }
    if (reasons.length > 0) {
      throw new TransactionCancelledError(reasons);
    }

    // Phase 2: apply all mutations atomically.
    for (const action of actions) {
      const id = keyId(action.key);
      if (action.kind === 'conditionCheck') continue;
      if (action.kind === 'put') {
        this.items.set(id, deepClone({ ...action.item, pk: action.key.pk, sk: action.key.sk }));
      } else if (action.kind === 'delete') {
        this.items.delete(id);
      } else if (action.kind === 'update') {
        const current = this.items.get(id) ?? { pk: action.key.pk, sk: action.key.sk };
        const next: StoredItem = deepClone(current);
        for (const [k, v] of Object.entries(action.set)) {
          if (k === 'pk' || k === 'sk') continue;
          next[k] = deepClone(v);
        }
        if (action.setNested) {
          for (const [mapKey, patch] of Object.entries(action.setNested)) {
            const existingMap =
              typeof next[mapKey] === 'object' && next[mapKey] !== null ? (next[mapKey] as Record<string, unknown>) : {};
            next[mapKey] = { ...existingMap, ...deepClone(patch) };
          }
        }
        this.items.set(id, next);
      }
    }
  }
}

