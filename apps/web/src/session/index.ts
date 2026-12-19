import {
  ApiClientError,
  CreateDeviceResponseSchema,
  RefreshDeviceRequestSchema,
  RefreshDeviceResponseSchema,
  createApiClient,
  type ApiClient,
  type CreateDeviceResponse,
  type RefreshDeviceRequest,
} from '@winterwise/contracts';
import { readSession, writeSession } from './storage';

interface SessionOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

function newCredential(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

function unauthorized(message: string) {
  return new ApiClientError(401, { error: { code: 'UNAUTHORIZED', message } });
}

/** One durable session per API base. Only the lock holder reads or rotates credentials. */
export function createSessionClient({
  baseUrl,
  fetchImpl = globalThis.fetch,
  now = Date.now,
}: SessionOptions): ApiClient {
  const key = baseUrl.replace(/\/+$/, '');
  const getToken = async () => (await session()).accessToken;
  const api = createApiClient({
    baseUrl: key,
    getToken,
    async fetchImpl(input, init) {
      const headers = new Headers(init?.headers);
      // Contract v1.1.0 treats the whole /device path as public. Only POST is public.
      if (init?.method === 'DELETE' && input === key + '/v1/device' && !headers.has('authorization')) {
        headers.set('authorization', 'Bearer ' + (await getToken()));
      }
      return fetchImpl(input, { ...init, headers, cache: 'no-store', redirect: 'error' });
    },
  });

  async function session(explicit?: RefreshDeviceRequest): Promise<CreateDeviceResponse> {
    if (!globalThis.navigator?.locks) throw new Error('Web Locks are required for device sessions.');
    return navigator.locks.request('winterwise:session:' + key, async () => {
      // Re-read after acquiring the lock. Another tab may already have rotated.
      const current = await readSession(key);
      if (!current) {
        if (explicit) throw unauthorized('No device session to refresh.');
        const created = CreateDeviceResponseSchema.parse(await api.createDevice());
        await writeSession(key, created);
        return created;
      }

      const time = now();
      if (time >= current.refreshDeadlineMs) throw unauthorized('The device renewal window has closed.');
      if (time < current.refreshFromMs) {
        if (explicit || time >= current.expiresAtMs) throw unauthorized('Device renewal is unavailable.');
        return CreateDeviceResponseSchema.parse(current);
      }

      // A retry must send the exact same old + new pair after a lost response,
      // including after the first tab closes. Never replace an unresolved proposal.
      const proposed = current.pending ?? explicit?.newRenewalCredential ?? newCredential();
      if (
        proposed === current.renewalCredential ||
        (explicit &&
          (explicit.accessToken !== current.accessToken ||
            explicit.renewalCredential !== current.renewalCredential ||
            explicit.newRenewalCredential !== proposed))
      ) {
        throw unauthorized('The renewal request does not match this device session.');
      }
      const body = RefreshDeviceRequestSchema.parse({
        accessToken: current.accessToken,
        renewalCredential: current.renewalCredential,
        newRenewalCredential: proposed,
      });
      if (!current.pending) await writeSession(key, { ...current, pending: proposed });

      const refreshed = RefreshDeviceResponseSchema.parse(await api.refreshDevice(body));
      const next = { ...refreshed, deviceId: current.deviceId, renewalCredential: proposed };
      await writeSession(key, next);
      return next;
    });
  }

  return {
    ...api,
    createDevice: () => session(),
    refreshDevice: async (body) => RefreshDeviceResponseSchema.parse(await session(body)),
  };
}
