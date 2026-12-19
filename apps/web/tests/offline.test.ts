import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { renderWorker } from '../vite.config';

const origin = 'https://winterwise.test';
const assets = new Map([
  ['index.html', '<main>WinterWise</main>'],
  ['assets/main-abc.js', 'start()'],
  ['assets/main-def.css', 'body{}'],
  ['assets/main-abc.js.map', 'source map'],
  ['v1/overview', 'private'],
]);

function boot(files = assets) {
  const listeners: Record<string, (event: object) => void> = {};
  const addAll = vi.fn(async (_requests: Request[]) => {});
  const match = vi.fn(async (path: string) => new Response(path));
  const cache = { addAll, match };
  const open = vi.fn(async (_name: string) => cache);
  const remove = vi.fn();
  const keys = vi.fn(async (): Promise<string[]> => []);
  const claim = vi.fn();
  const showNotification = vi.fn();
  const matchAll = vi.fn(async (): Promise<unknown[]> => []);
  const fetch = vi.fn();
  runInNewContext(renderWorker(files), {
    self: {
      location: { origin },
      clients: { claim, matchAll },
      registration: { showNotification },
      addEventListener(type: string, listener: (event: object) => void) {
        listeners[type] = listener;
      },
    },
    caches: { open, keys, delete: remove },
    URL,
    Request,
    fetch,
  });
  const lifecycle = (type: 'install' | 'activate') =>
    new Promise<void>((resolve) => listeners[type]({ waitUntil: resolve }));
  function load(path: string, init: RequestInit = {}) {
    const request = new Request(new URL(path, origin), init);
    const respondWith = vi.fn();
    listeners.fetch({ request, respondWith });
    return respondWith.mock.calls[0]?.[0] as Promise<Response> | undefined;
  }
  function push(data: object) {
    return new Promise<void>((resolve) => listeners.push({ data: { json: () => data }, waitUntil: resolve }));
  }
  return {
    push,
    showNotification,
    matchAll,
    addAll,
    match,
    open,
    keys,
    remove,
    claim,
    fetch,
    lifecycle,
    load,
  };
}

describe('offline shell', () => {
  it('uses a private duplicate-collapsing tag and alerts a visible tab instead', async () => {
    const worker = boot();
    await worker.push({ alertId: 'event', text: 'private stop' });
    expect(worker.showNotification).toHaveBeenCalledWith(
      'WinterWise',
      expect.objectContaining({ tag: 'event' }),
    );
    expect(JSON.stringify(worker.showNotification.mock.calls)).not.toContain('private stop');
    const postMessage = vi.fn();
    worker.matchAll.mockResolvedValue([{ visibilityState: 'visible', postMessage }]);
    await worker.push({ alertId: 'foreground' });
    expect(postMessage).toHaveBeenCalledOnce();
    expect(worker.showNotification).toHaveBeenCalledTimes(1);
  });
  it('precaches the shell and production bundles without credentials, redirects or stale HTTP responses', async () => {
    const worker = boot();
    await worker.lifecycle('install');
    const [requests] = worker.addAll.mock.calls[0];
    expect(requests.map((r) => new URL(r.url).pathname).sort()).toEqual([
      '/assets/main-abc.js',
      '/assets/main-def.css',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/icons/icon-maskable.png',
      '/index.html',
      '/manifest.webmanifest',
    ]);
    for (const request of requests) {
      expect(request).toMatchObject({ credentials: 'omit', cache: 'reload', redirect: 'error' });
    }
  });

  it('serves cached hash-router entry points and compiled assets after restart without a network', async () => {
    const worker = boot();
    for (const path of ['/', '/index.html', '/#fogmode', '/assets/main-abc.js']) {
      const result = await worker.load(path);
      expect(await result?.text()).toBe(path.startsWith('/assets') ? path : '/index.html');
    }
    expect(worker.fetch).not.toHaveBeenCalled();
    worker.match.mockResolvedValueOnce(undefined as unknown as Response);
    worker.fetch.mockResolvedValueOnce(new Response('from network'));
    expect(await (await worker.load('/'))?.text()).toBe('from network');
    expect(worker.addAll).not.toHaveBeenCalled();
  });

  it('leaves private, unknown, modified, and cross-origin requests to the browser', () => {
    const worker = boot();
    for (const path of [
      '/v1/overview',
      '/v1/device',
      '/v1/fogbudget/plan',
      '/v1/trips/1/traffic',
      '/assets/other.js',
      '/assets/main-abc.js.map',
      '/mockServiceWorker.js',
      '/?receiptId=private',
      '/index.html?secret',
      'https://another.test/index.html',
    ]) {
      expect(worker.load(path)).toBeUndefined();
    }
    expect(worker.load('/', { method: 'POST' })).toBeUndefined();
    expect(worker.load('/', { headers: { authorization: 'Bearer example' } })).toBeUndefined();
    expect(worker.open).not.toHaveBeenCalled();
  });

  it('keeps the old cache if install fails, then removes only obsolete shell versions on activation', async () => {
    const old = boot();
    await old.lifecycle('install');
    const previous = old.open.mock.calls[0][0];
    const worker = boot(new Map(assets).set('index.html', 'Updated'));
    worker.addAll.mockRejectedValueOnce(new Error('offline'));
    await expect(worker.lifecycle('install')).rejects.toThrow('offline');
    expect(worker.remove).not.toHaveBeenCalled();
    const current = worker.open.mock.calls[0][0];
    expect(current).not.toBe(previous);
    await worker.lifecycle('install');
    worker.keys.mockResolvedValueOnce([previous, 'other-app', current]);
    await worker.lifecycle('activate');
    expect(worker.remove.mock.calls).toEqual([[previous]]);
    expect(worker.claim).toHaveBeenCalledOnce();
  });
});
