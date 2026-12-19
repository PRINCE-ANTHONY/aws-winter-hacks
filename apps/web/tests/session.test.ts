import { createSessionClient } from '../src/session';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RefreshDeviceRequestSchema, type RefreshDeviceRequest } from '@winterwise/contracts';

const DAY = 86_400_000;
const start = Date.UTC(2026, 11, 20);
const baseUrl = 'https://winterwise.test';
const device = { deviceId: 'device-one', renewalCredential: 'initial-test-credential' };

function token(issuedAtMs: number) {
  return {
    issuedAtMs,
    accessToken: 'token-' + issuedAtMs,
    expiresAtMs: issuedAtMs + 30 * DAY,
    refreshFromMs: issuedAtMs + 20 * DAY,
    refreshDeadlineMs: issuedAtMs + 44 * DAY,
  };
}

// A queue per lock name, shared by the simulated browser tabs.
function locks() {
  const queues = new Map<string, Promise<unknown>>();
  return {
    request: vi.fn((name: string, task: () => Promise<unknown>) => {
      const result = (queues.get(name) ?? Promise.resolve()).then(() => task());
      queues.set(
        name,
        result.catch(() => undefined),
      );
      return result;
    }),
  };
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('navigator', { locks: locks() });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function harness() {
  let now = start;
  let creates = 0;
  let loseResponse = false;
  let revoked = false;
  const refreshes: RefreshDeviceRequest[] = [];
  const requests: Request[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const path = new URL(req.url).pathname;
    requests.push(req);
    if (req.method === 'POST' && path === '/v1/device') {
      creates++;
      return Response.json({ ...device, ...token(now) });
    }
    if (path.startsWith('/v1/deletions/')) return Response.json({ status: 'complete' });
    if (revoked) {
      return Response.json({ error: { code: 'UNAUTHORIZED', message: 'revoked' } }, { status: 401 });
    }
    if (path === '/v1/device/refresh') {
      refreshes.push(RefreshDeviceRequestSchema.parse(await req.json()));
      if (loseResponse) {
        loseResponse = false;
        throw new TypeError('lost after rotation');
      }
      return Response.json(token(now));
    }
    return Response.json({ items: [] });
  };
  const options = { baseUrl, fetchImpl, now: () => now };
  return {
    options,
    tab: () => createSessionClient(options),
    setAge: (ms: number) => {
      now = start + ms;
    },
    loseNext: () => {
      loseResponse = true;
    },
    revoke: () => {
      revoked = true;
    },
    created: () => creates,
    refreshes,
    requests,
  };
}

describe('device sessions', () => {
  it('bootstraps once under a shared Web Lock and reopens the IndexedDB session', async () => {
    const h = harness();
    const [one, two] = [h.tab(), h.tab()];
    await Promise.all([one.listTrips(), two.listTrips()]);
    expect(navigator.locks.request).toHaveBeenCalled();
    expect(h.requests.map((r) => r.headers.get('authorization'))).toEqual([
      null,
      'Bearer token-' + start,
      'Bearer token-' + start,
    ]);
    expect((await indexedDB.databases()).length).toBeGreaterThan(0);
    vi.resetModules();
    const reloaded = (await import('../src/session')).createSessionClient(h.options);
    await expect(reloaded.createDevice()).resolves.toEqual({ ...device, ...token(start) });
    expect(h.created()).toBe(1);
  });

  it.each([20 * DAY - 1, 20 * DAY, 30 * DAY, 44 * DAY - 1])(
    'honors the supplied refresh window at age %i ms, including after token expiry',
    async (age) => {
      const h = harness();
      await h.tab().createDevice();
      h.setAge(age);
      await Promise.all([h.tab().listTrips(), h.tab().listTrips()]);
      const due = age >= 20 * DAY;
      expect(h.refreshes).toHaveLength(due ? 1 : 0);
      expect(h.created()).toBe(1);
      for (const req of h.requests.slice(-2)) {
        expect(req.headers.get('authorization')).toBe('Bearer token-' + (due ? start + age : start));
      }
      if (due) {
        expect(h.refreshes[0]).toEqual({
          accessToken: token(start).accessToken,
          renewalCredential: device.renewalCredential,
          newRenewalCredential: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
        expect(h.requests[1].headers.has('authorization')).toBe(false);
        expect((await h.tab().createDevice()).renewalCredential).toBe(h.refreshes[0].newRenewalCredential);
      }
    },
  );

  it('does not refresh, reuse expired access or silently replace the device from day 44', async () => {
    const h = harness();
    await h.tab().createDevice();
    h.setAge(44 * DAY);
    await expect(h.tab().listTrips()).rejects.toMatchObject({ status: 401 });
    expect(h.requests).toHaveLength(1);
  });

  it('retries a lost refresh response with the same proposed secret even across reload', async () => {
    const h = harness();
    await h.tab().createDevice();
    h.setAge(29 * DAY);
    h.loseNext();
    await expect(h.tab().listTrips()).rejects.toThrow('lost after rotation');
    vi.resetModules();
    const reloaded = (await import('../src/session')).createSessionClient(h.options);
    await reloaded.listTrips();
    expect(h.refreshes).toHaveLength(2);
    expect(h.refreshes[1]).toEqual(h.refreshes[0]);
    h.setAge(49 * DAY);
    await h.tab().listTrips();
    expect(h.refreshes[2].renewalCredential).toBe(h.refreshes[0].newRenewalCredential);
    expect(h.refreshes[2].newRenewalCredential).not.toBe(h.refreshes[0].newRenewalCredential);
  });

  it('protects explicit refreshes too and commits the new credential', async () => {
    const h = harness();
    const first = await h.tab().createDevice();
    const body = {
      accessToken: first.accessToken,
      renewalCredential: first.renewalCredential,
      newRenewalCredential: 'a'.repeat(64),
    };
    await expect(h.tab().refreshDevice(body)).rejects.toThrow();
    h.setAge(25 * DAY);
    await expect(h.tab().refreshDevice({ ...body, renewalCredential: 'wrong' })).rejects.toThrow();
    await expect(h.tab().refreshDevice(body)).resolves.toEqual(token(start + 25 * DAY));
    expect((await h.tab().createDevice()).renewalCredential).toBe(body.newRenewalCredential);
    expect(h.refreshes).toEqual([body]);
  });

  it('authenticates DELETE /device but polls a receipt without a token after revocation', async () => {
    const h = harness();
    const api = h.tab();
    const receiptId = '0'.repeat(32);
    await api.createDevice();
    await api.deleteDevice({ receiptId });
    h.revoke();
    await api.getDeletionStatus(receiptId);
    expect(h.requests.map((r) => r.headers.get('authorization'))).toEqual([
      null,
      'Bearer token-' + start,
      null,
    ]);
    expect(h.requests.every((r) => r.cache === 'no-store')).toBe(true);
  });

  it('surfaces revocation without creating a replacement device or retrying the mutation', async () => {
    const h = harness();
    await h.tab().createDevice();
    h.revoke();
    await expect(h.tab().deleteTrip('trip')).rejects.toMatchObject({ status: 401 });
    h.setAge(30 * DAY);
    await expect(h.tab().listTrips()).rejects.toMatchObject({ status: 401 });
    expect(h.created()).toBe(1);
    expect(h.requests.map((r) => r.method)).toEqual(['POST', 'DELETE', 'POST']);
  });

  it('rejects invalid credentials before persisting or sending a protected request', async () => {
    const h = harness();
    const broken = createSessionClient({ ...h.options, fetchImpl: async () => Response.json(token(start)) });
    await expect(broken.listTrips()).rejects.toThrow();
    await h.tab().listTrips();
    expect(h.created()).toBe(1);
  });

  it.each(['IndexedDB', 'Web Locks'])(
    'fails closed without %s while keeping receipts public',
    async (feature) => {
      const h = harness();
      if (feature === 'Web Locks') vi.stubGlobal('navigator', {});
      else vi.stubGlobal('indexedDB', undefined);
      await expect(h.tab().listTrips()).rejects.toThrow(feature);
      await h.tab().getDeletionStatus('0'.repeat(32));
      expect(h.requests).toHaveLength(1);
      expect(h.requests[0].headers.has('authorization')).toBe(false);
    },
  );
});
