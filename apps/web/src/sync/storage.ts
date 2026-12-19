// Read, change and commit in a single IndexedDB transaction. No network calls in here.
export async function transact<T, R>(
  key: string,
  init: () => T,
  change: (state: T) => R,
  readOnly = false,
): Promise<R> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('winterwise-local', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('records');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<R>((resolve, reject) => {
      const tx = db.transaction('records', readOnly ? 'readonly' : 'readwrite', { durability: 'strict' });
      const store = tx.objectStore('records');
      const request = store.get(key);
      let result: R;
      request.onsuccess = () => {
        try {
          const state: T = request.result ?? init();
          result = change(state);
          if (!readOnly) store.put(state, key);
        } catch (e) {
          tx.abort();
          reject(e);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Local storage write failed'));
    });
  } finally {
    db.close();
  }
}
