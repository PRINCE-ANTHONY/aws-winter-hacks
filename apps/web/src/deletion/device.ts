import type { ApiClient, SubscribePushRequest } from '@winterwise/contracts';
import { transact } from '../sync/storage';

const receiptKey = 'deletion';
export const pendingReceipt = () =>
  transact(
    receiptKey,
    () => ({ id: '' }),
    (s) => s.id,
    true,
  );
export const saveReceipt = (id: string) =>
  transact(
    receiptKey,
    () => ({ id: '' }),
    (s) => {
      s.id = id;
    },
  );

export async function deleteAndCheck(
  api: ApiClient,
  existing: string,
  persist: (id: string) => Promise<void>,
) {
  const receiptId =
    existing ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, '0')).join('');
  const send = async () => {
    try {
      await api.deleteDevice({ receiptId });
    } catch (e) {
      if (!(e instanceof TypeError) && (e as { status: number }).status !== 401) throw e;
    }
  };
  if (!existing) {
    await persist(receiptId);
    await send();
  }
  try {
    return await api.getDeletionStatus(receiptId);
  } catch (e) {
    if ((e as { status: number }).status !== 404) throw e;
    await send();
    return api.getDeletionStatus(receiptId);
  }
}

export async function renewPush(
  api: ApiClient,
  subscription: SubscribePushRequest,
  last: number,
  time: number,
) {
  if (last && time - last < 7 * 86400000) return last;
  await api.subscribePush(subscription);
  return time;
}

export async function managePush(api: ApiClient, device: string, enable = false) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    if (enable) throw new Error('Push unavailable');
    return;
  }
  if (enable && (await Notification.requestPermission()) !== 'granted') throw new Error('Permission denied');
  if (Notification.permission !== 'granted') return;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.active) {
    if (enable) throw new Error('Service worker unavailable');
    return;
  }
  let sub = await registration.pushManager.getSubscription();
  if (!sub && enable) {
    const key = import.meta.env.VITE_VAPID_PUBLIC_KEY;
    if (!key) throw new Error('Push key unavailable');
    sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  if (!sub) return;
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.auth || !keys.p256dh) throw new Error('Invalid subscription');
  await navigator.locks.request('winterwise:push:' + device, async () => {
    const k = 'push:' + device;
    const last = await transact(
      k,
      () => ({ at: 0 }),
      (s) => s.at,
      true,
    );
    const at = await renewPush(
      api,
      { endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } },
      enable ? 0 : last,
      Date.now(),
    );
    if (at !== last)
      await transact(
        k,
        () => ({ at: 0 }),
        (s) => {
          s.at = at;
        },
      );
  });
}
export async function clearDevice() {
  const registration = await navigator.serviceWorker?.getRegistration();
  const subscription = await registration?.pushManager?.getSubscription();
  await subscription?.unsubscribe();
  for (const name of ['winterwise-session', 'winterwise-local']) {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Close other tabs to complete deletion.'));
    });
  }
}
