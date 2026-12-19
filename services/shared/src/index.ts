// Cycle 0 shared allow-list & item-writer contract types (owner: P). Full DynamoDB writer lands in C1.

export interface AllowListEntry {
  itemType: string;
  /** Optional attribute-level restriction (spec 5.1: RUN, PROGRESS, TRACK#). */
  attributes?: readonly string[];
  canDelete?: boolean;
}

export interface FunctionAllowList {
  fnName: string;
  entries: readonly AllowListEntry[];
}

export interface WriteOp {
  itemType: string;
  op: 'put' | 'update' | 'delete';
  attributes?: readonly string[];
}

export function assertWriteAllowed(allowList: FunctionAllowList, write: WriteOp): void {
  const entry = allowList.entries.find((e) => e.itemType === write.itemType);
  if (!entry) {
    throw new Error(`OWNERSHIP_DENIED: ${allowList.fnName} cannot write item type ${write.itemType}`);
  }
  if (write.op === 'delete' && entry.canDelete === false) {
    throw new Error(`OWNERSHIP_DENIED: ${allowList.fnName} cannot delete item type ${write.itemType}`);
  }
  if (entry.attributes && write.attributes) {
    const allowed = new Set(entry.attributes);
    for (const attr of write.attributes) {
      if (!allowed.has(attr)) {
        throw new Error(`OWNERSHIP_DENIED: ${allowList.fnName} cannot write ${write.itemType}.${attr}`);
      }
    }
  }
}

