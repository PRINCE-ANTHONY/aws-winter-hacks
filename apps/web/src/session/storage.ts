import {
  CreateDeviceResponseSchema,
  RefreshDeviceRequestSchema,
  type CreateDeviceResponse,
} from '@winterwise/contracts';

const STORE = 'devices';
const RecordSchema = CreateDeviceResponseSchema.extend({
  pending: RefreshDeviceRequestSchema.shape.newRenewalCredential.optional(),
});
export type DeviceRecord = CreateDeviceResponse & { pending?: string };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) throw new Error('IndexedDB is required for device sessions.');
    const request = indexedDB.open('winterwise-session', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

// Never hold an IndexedDB transaction open across the network. Wait for commit
// before sending the proposed credential, even when a put() already succeeded.
export async function readSession(key: string): Promise<DeviceRecord | undefined> {
  const db = await open();
  try {
    const value = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error('Device session read aborted.'));
    });
    if (value === undefined) return;
    return RecordSchema.parse(value);
  } finally {
    db.close();
  }
}

export async function writeSession(key: string, session: DeviceRecord): Promise<void> {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite', { durability: 'strict' });
      tx.objectStore(STORE).put(session, key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('Device session write aborted.'));
    });
  } finally {
    db.close();
  }
}
