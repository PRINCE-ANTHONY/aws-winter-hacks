import { isValidElement, useEffect, useState } from 'react';
import {
  loadDhoopShiftView,
  loadFogModeView,
  loadSunSideView,
  modules,
  type ModuleViewDescriptor,
} from '@winterwise/modules';
import {
  OverviewResponseSchema,
  type ApiClient,
  type ModuleDescriptor,
  type ModuleProps,
  type OverviewResponse,
} from '@winterwise/contracts';

export const moduleList = modules;
export function resolveRoute(hash: string, descriptors: ModuleDescriptor[]) {
  return descriptors.find((item) => '#/' + item.id === hash)?.id ?? 'overview';
}

// H returns a semantic view (sync fallback plus public async loaders). Render text fields only, never HTML.
function ModuleHost({
  descriptor,
  data,
  online,
}: {
  descriptor: ModuleDescriptor;
  data: ModuleProps;
  online: boolean;
}) {
  const output = descriptor.Component(data);
  const isReact = isValidElement(output);
  const syncView = isReact ? undefined : (output as ModuleViewDescriptor | undefined);
  const [loadedView, setLoadedView] = useState<ModuleViewDescriptor>();

  useEffect(() => {
    if (isReact || !online || !moduleList.includes(descriptor)) return;
    let active = true;
    setLoadedView(undefined);
    const task =
      descriptor.id === 'fogmode'
        ? loadFogModeView(data)
        : descriptor.id === 'dhoopshift'
          ? loadDhoopShiftView(data, { hourly: data.hourly })
          : descriptor.id === 'sunside'
            ? loadSunSideView(data, { hourly: data.hourly })
            : undefined;
    if (!task) return;
    void task
      .then((next) => {
        if (active) setLoadedView(next);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [descriptor, data.trip, data.plan, data.weather, data.hourly, data.terraces, data.api, online, isReact]);

  if (isReact) return output;
  const view = loadedView ?? syncView;
  if (!view?.metrics) return <p>This module is unavailable.</p>;
  const a = view.accessibility;
  return (
    <section role={a.role} aria-label={a.ariaLabel} aria-live={a.ariaLive}>
      <p>{view.estimateLabel}</p>
      <dl>
        {view.metrics.map((m, i) => (
          <div key={i}>
            <dt>{m.label}</dt>
            <dd>
              {m.value} {m.note && <small>{m.note}</small>}
            </dd>
          </div>
        ))}
      </dl>
      {view.warnings.map((warning, i) => (
        <p key={i}>{warning}</p>
      ))}
    </section>
  );
}

import { Outbox, pollIfDue, type Local } from '../sync/outbox';
import { readSession } from '../session/storage';
import { Trips } from '../trips/TripEditor';
import { Overview } from '../overview/Overview';
import { Notices } from '../notices/Notices';
import { Privacy } from '../deletion/Privacy';
import { managePush, pendingReceipt } from '../deletion/device';
import { replay } from './replay';

const pages = [
  { id: 'overview', title: 'Overview' },
  { id: 'trips', title: 'Trips' },
  { id: 'notices', title: 'Notices' },
  { id: 'privacy', title: 'Device' },
  { id: 'replay', title: 'Replay' },
];
type Props = { api: ApiClient; now?: () => number; descriptors?: ModuleDescriptor[]; mock?: boolean };
export function App({ api, now = Date.now, descriptors = moduleList, mock = false }: Props) {
  const [hash, setHash] = useState(location.hash);
  const [overview, setOverview] = useState<OverviewResponse>();
  const [queue, setQueue] = useState<Outbox>();
  const [local, setLocal] = useState<Local>();
  const [receipt, setReceipt] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [alert, setAlert] = useState(false);
  const routes = [...pages.slice(0, 2), ...descriptors, ...pages.slice(2)];
  const page = receipt
    ? 'privacy'
    : (pages.find((p) => hash === '#/' + p.id)?.id ?? resolveRoute(hash, descriptors));
  const current = descriptors.find((d) => d.id === page);
  const reload = () => retry((n) => n + 1);
  async function refresh() {
    if (queue) setLocal(await queue.read());
    reload();
  }
  useEffect(() => {
    const change = () => setHash(location.hash);
    const network = () => setOnline(navigator.onLine);
    const notify = (event: MessageEvent) => {
      if (event.data?.type === 'winterwise-alert') setAlert(true);
    };
    window.addEventListener('hashchange', change);
    window.addEventListener('online', network);
    window.addEventListener('offline', network);
    navigator.serviceWorker?.addEventListener('message', notify);
    return () => {
      window.removeEventListener('hashchange', change);
      window.removeEventListener('online', network);
      window.removeEventListener('offline', network);
      navigator.serviceWorker?.removeEventListener('message', notify);
    };
  }, []);
  useEffect(() => {
    if (receipt) return;
    let active = true;
    let timer: number;
    const channel =
      typeof BroadcastChannel === 'function' ? new BroadcastChannel('winterwise-updates') : undefined;
    setFailed(false);
    async function load() {
      let q: Outbox | undefined;
      if (globalThis.indexedDB && navigator.locks) {
        const pending = mock ? '' : await pendingReceipt();
        if (!active) return;
        if (pending) {
          setReceipt(pending);
          return;
        }
        const deviceId =
          (!mock && (await readSession(location.origin))?.deviceId) || (await api.createDevice()).deviceId;
        q = new Outbox(deviceId, now);
        const cached = await q.read();
        if (!active) return;
        setQueue(q);
        setLocal(cached);
        if (!online) {
          const saved = cached.active && cached.trips[cached.active];
          if (saved)
            setOverview({
              resolvedTrip: saved,
              selectedTripId: saved.tripId,
              isTracked: false,
              weather: null,
              plan: null,
              announcements: [],
              terraces: [],
              serverTimeMs: now(),
            });
          return;
        }
        await q.flush(api);
        if (!mock) void managePush(api, deviceId).catch(() => {});
        const { items } = await api.listTrips();
        await q.remember(items);
        const state = await q.read();
        if (active) setLocal(state);
      }
      async function update() {
        const value = OverviewResponseSchema.parse(await api.getOverview());
        if (active) {
          setOverview(value);
          setFailed(false);
        }
      }
      await update();
      if (!q || !active) return;
      const outbox = q;
      async function tick() {
        if (!active) return;
        try {
          await pollIfDue(outbox.device, document.hidden, now(), async () => {
            await outbox.flush(api);
            await update();
            if (active) {
              setLocal(await outbox.read());
              channel?.postMessage('updated');
            }
          });
        } catch {
          if (active) setFailed(true);
        }
        if (active) timer = window.setTimeout(tick, 15000);
      }
      if (channel)
        channel.onmessage = async () => {
          if (active) setLocal(await outbox.read());
        };
      timer = window.setTimeout(tick, 15000);
    }
    void load().catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      channel?.close();
    };
  }, [api, attempt, online, receipt, now, mock]);

  const trip = overview?.resolvedTrip;
  const weather = overview?.weather;
  const dirty = !!local?.pending.some((p) => p.id === trip?.tripId || p.kind === 'select');
  return (
    <>
      <header>
        <strong>WinterWise</strong> {mock && <small>· Synthetic data</small>}
      </header>
      {!receipt && (
        <nav aria-label="Main">
          {routes.map((item) => (
            <a key={item.id} href={'#/' + item.id} aria-current={page === item.id ? 'page' : undefined}>
              {item.title}
            </a>
          ))}
        </nav>
      )}
      <main>
        <h1>{routes.find((r) => r.id === page)?.title}</h1>
        {!online && <p role="status">Offline. Live information is unavailable.</p>}
        {alert && (
          <p role="status">
            Journey update available.{' '}
            <button
              onClick={() => {
                setAlert(false);
                reload();
              }}
            >
              Refresh
            </button>
          </p>
        )}
        {!receipt && failed && (
          <p role="alert">
            Unable to refresh. <button onClick={reload}>Try again</button>
          </p>
        )}
        {!receipt && !!local?.pending.length && (
          <p role="status">
            <a href="#/trips">{local.pending.length} changes not synced</a>{' '}
            <button onClick={reload}>Retry sync</button>
          </p>
        )}
        {page === 'privacy' ? (
          <Privacy api={api} device={queue?.device} receipt={receipt} begin={setReceipt} mock={mock} />
        ) : page === 'replay' ? (
          replay.map((r) => (
            <section key={r.label}>
              <h2>{r.label}</h2>
              {r.tracks.map((t) => (
                <p key={t.legId}>
                  {t.legId} · {t.live?.freshness} · {t.live?.movement} · {t.live?.schedule}
                  {t.live?.reportedLateMin ? ' · ' + t.live.reportedLateMin + ' min late' : ''}
                </p>
              ))}
            </section>
          ))
        ) : page === 'notices' ? (
          <Notices items={overview?.announcements ?? []} queue={queue} reload={refresh} />
        ) : page === 'trips' ? (
          queue && local ? (
            <Trips
              state={local}
              queue={queue}
              api={api}
              tracked={overview?.isTracked ? trip?.tripId : undefined}
              terraces={overview?.terraces ?? []}
              refresh={refresh}
            />
          ) : (
            <p>Waiting for device storage.</p>
          )
        ) : !overview ? (
          !failed && <p role="status">Loading trip…</p>
        ) : !current ? (
          <Overview
            data={overview}
            now={now()}
            api={api}
            reload={reload}
            dirty={dirty || failed || !online}
          />
        ) : !trip ? (
          <p>Select a trip to get started.</p>
        ) : !weather ? (
          <p>Weather unavailable.</p>
        ) : current.id === 'dhoopshift' && !trip.expectedReturnMs && !overview.plan?.expectedReturnMs ? (
          <p>
            Add an expected return in <a href="#/trips">Trips</a> to enable DhoopShift.
          </p>
        ) : (
          <ModuleHost
            key={current.id}
            descriptor={current}
            online={online}
            data={{
              trip,
              weather,
              plan: overview.plan ?? undefined,
              hourly: overview.hourlyWeather,
              terraces: overview.terraces,
              api,
              now,
            }}
          />
        )}
      </main>
    </>
  );
}
