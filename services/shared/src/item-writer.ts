import { devicePk, SK } from './keys';
import type { DocumentStore, TxAction } from './store';

export interface AllowListEntry {
  itemType: string;
  /** Optional attribute-level restriction (spec v3.7 §5.1: RUN, PROGRESS, TRACK#). */
  attributes?: readonly string[];
  canDelete?: boolean;
  /** Optional operation-level restriction (e.g. ['delete'] for delete-only cleanup types, REQ-2 from Z). */
  allowedOps?: readonly ('put' | 'update' | 'delete')[];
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

export class OwnershipViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OwnershipViolationError';
  }
}

export class ForbiddenPersistedFieldError extends Error {
  constructor(field: string) {
    super(`FORBIDDEN_PERSISTED_FIELD: "${field}" may not be persisted (spec 11.5)`);
    this.name = 'ForbiddenPersistedFieldError';
  }
}

/** Spec v3.7 §11.5 defense-in-depth blocklist for Google-derived duration/geometry fields. */
const FORBIDDEN_PERSISTED_KEYS = new Set([
  'ephemeralM',
  'ephemeralMaxM',
  'polyline',
  'polylines',
  'encodedPolyline',
  'routeGeometry',
  'rawDurationMs',
  'rawDurationMin',
  'lowMin',
  'modeMin',
  'highMin',
]);

function scanForbiddenFields(obj: unknown): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const v of obj) scanForbiddenFields(v);
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_PERSISTED_KEYS.has(k)) {
      throw new ForbiddenPersistedFieldError(k);
    }
    scanForbiddenFields(v);
  }
}

export function assertWriteAllowed(allowList: FunctionAllowList, write: WriteOp): void {
  const entry = allowList.entries.find((e) => e.itemType === write.itemType);
  if (!entry) {
    throw new OwnershipViolationError(`OWNERSHIP_DENIED: ${allowList.fnName} cannot write item type ${write.itemType}`);
  }
  if (write.op === 'delete' && entry.canDelete === false) {
    throw new OwnershipViolationError(`OWNERSHIP_DENIED: ${allowList.fnName} cannot delete item type ${write.itemType}`);
  }
  if (entry.allowedOps && !entry.allowedOps.includes(write.op)) {
    throw new OwnershipViolationError(
      `OWNERSHIP_DENIED: ${allowList.fnName} cannot perform ${write.op} on item type ${write.itemType}`,
    );
  }
  if (entry.attributes && write.attributes) {
    const allowed = new Set(entry.attributes);
    for (const attr of write.attributes) {
      if (!allowed.has(attr)) {
        throw new OwnershipViolationError(`OWNERSHIP_DENIED: ${allowList.fnName} cannot write ${write.itemType}.${attr}`);
      }
    }
  }
}

/** Spec v3.7 §5.1: ConditionCheck ensuring a deleting device cannot gain new items. */
export function profileActiveCheck(deviceId: string, expectedTokenVersion?: number): TxAction {
  const equals: Record<string, unknown> = { status: 'active' };
  if (expectedTokenVersion !== undefined) {
    equals.tokenVersion = expectedTokenVersion;
  }
  return {
    kind: 'conditionCheck',
    key: { pk: devicePk(deviceId), sk: SK.PROFILE },
    itemType: 'PROFILE',
    condition: { equals },
  };
}

export class ItemWriter {
  constructor(
    private readonly store: DocumentStore,
    private readonly allowList: FunctionAllowList,
  ) {}

  /**
   * Standard transactional write enforced by spec v3.7 §5.1:
   * - Validates every write against this function's item-type and attribute allow-list.
   * - Requires a ConditionCheck on DEVICE#<deviceId>/PROFILE asserting status='active'.
   * - Blocks persisting forbidden Google-derived fields (spec 11.5).
   * - Delegates atomic execution (incl. duplicate-key check) to DocumentStore.
   */
  async transactWrite(
    deviceId: string,
    actions: TxAction[],
    options?: { allowWithoutProfileCheck?: boolean },
  ): Promise<void> {
    const expectedProfilePk = devicePk(deviceId);
    let hasProfileCheck = false;

    for (const action of actions) {
      if (action.kind === 'conditionCheck') {
        if (
          action.itemType === 'PROFILE' &&
          action.key.pk === expectedProfilePk &&
          action.key.sk === SK.PROFILE &&
          action.condition.equals?.status === 'active'
        ) {
          hasProfileCheck = true;
        }
        continue;
      }

      const attrs =
        action.kind === 'update'
          ? [...Object.keys(action.set), ...Object.keys(action.setNested ?? {})]
          : action.kind === 'put'
            ? Object.keys(action.item)
            : undefined;

      assertWriteAllowed(this.allowList, {
        itemType: action.itemType,
        op: action.kind,
        attributes: attrs,
      });

      if (action.kind === 'put') {
        scanForbiddenFields(action.item);
      } else if (action.kind === 'update') {
        scanForbiddenFields(action.set);
        if (action.setNested) scanForbiddenFields(action.setNested);
      }
    }

    if (!options?.allowWithoutProfileCheck && !hasProfileCheck) {
      throw new Error(`PROFILE_CHECK_MISSING: ${this.allowList.fnName} transaction for ${deviceId} must check PROFILE active`);
    }

    await this.store.transactWrite(actions);
  }
}

