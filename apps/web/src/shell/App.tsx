import { isValidElement, useEffect, useState } from 'react';
import {
  loadDhoopShiftView,
  loadFogModeView,
  loadSunSideView,
  modules,
  type DhoopShiftViewState,
  type FogBudgetViewState,
  type FogModeViewState,
  type ModuleViewDescriptor,
  type SunSideViewState,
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

import { Outbox, pollIfDue, type Local } from '../sync/outbox';
import { readSession } from '../session/storage';
import { Trips } from '../trips/TripEditor';
import { Overview, OverviewHero } from '../overview/Overview';
import { AtlanticScene } from '../overview/atlantic/AtlanticScene';
import { Notices } from '../notices/Notices';
import { Privacy } from '../deletion/Privacy';
import { managePush, pendingReceipt, clearDevice } from '../deletion/device';
import { replay } from './replay';
import { localTime } from '../trips/editor';
import { BrandMark, Icon } from './icons';
import { ThemeControls, ThemeProvider } from './theme';

function SunSideDiagram({ state }: { state: SunSideViewState }) {
  const side = state.result.side;
  const highlightLeft = side === 'left';
  const highlightRight = side === 'right';
  const seatNodes = Array.from({ length: 20 }, (_, idx) => {
    const col = idx % 5;
    if (col === 2) return <i key={idx} className="seat-aisle" aria-hidden="true" />;
    const isLeft = col < 2;
    const active = (isLeft && highlightLeft) || (!isLeft && highlightRight);
    return <i key={idx} className={active ? 'seat seat-recommended' : 'seat'} aria-hidden="true" />;
  });
  return (
    <div className="bus-diagram" aria-hidden="true">
      <div className="bus-front">↑ Front of vehicle</div>
      <div className="seats">{seatNodes}</div>
      <div className="between">
        <span className={highlightLeft ? 'pill' : 'muted'}>{highlightLeft ? 'Left (preferred)' : 'Left'}</span>
        <span className={highlightRight ? 'pill' : 'muted'}>
          {highlightRight ? 'Right (preferred)' : 'Right'}
        </span>
      </div>
    </div>
  );
}

function ModuleVisualExtra({ id, state, timeZone }: { id: string; state: unknown; timeZone: string }) {
  if (!state || typeof state !== 'object') return null;
  if (id === 'sunside' && 'result' in state) {
    return <SunSideDiagram state={state as SunSideViewState} />;
  }
  if (id === 'fogbudget' && 'planResult' in state) {
    const fb = state as FogBudgetViewState;
    const rungs: Array<{ key: '0.5' | '0.8' | '0.95'; label: string }> = [
      { key: '0.5', label: '50% target' },
      { key: '0.8', label: '80% target' },
      { key: '0.95', label: '95% target' },
    ];
    return (
      <div className="panel-lift stack">
        <div className="row">
          <span className="pill">{fb.planResult.outcome}</span>
          <span className="pill pill-neutral">{fb.windowLabel}</span>
          <span className="pill pill-neutral">{fb.resolutionLabel}</span>
        </div>
        <p>{fb.outcomeMessage}</p>
        <dl className="kpi-grid">
          {rungs.map((r) => {
            const ms = fb.planResult.leaveBy?.[r.key];
            return (
              <div className="kpi-tile" key={r.key}>
                <dt>{r.label}</dt>
                <dd>{ms != null ? localTime(ms, timeZone).slice(11, 16) : '—'}</dd>
              </div>
            );
          })}
        </dl>
        <div className="window-bar" aria-hidden="true">
          <div className="window-bar-fill" />
        </div>
      </div>
    );
  }
  if (id === 'dhoopshift' && 'result' in state) {
    const ds = state as DhoopShiftViewState;
    return (
      <div className="panel-lift stack">
        <div className="between">
          <div>
            <small>Best terrace spot</small>
            <h3>{ds.result.bestSingleCellId ?? 'Unavailable'}</h3>
          </div>
          <span className="pill">{ds.effectiveSunHoursLabel}</span>
        </div>
        <p className="muted">{ds.result.label}</p>
      </div>
    );
  }
  if (id === 'fogmode' && 'status' in state) {
    const fm = state as FogModeViewState;
    const stale = fm.status.dataAgeMin !== null && fm.status.dataAgeMin > 10;
    const bandClass =
      fm.status.band === 'At risk'
        ? 'pill pill-danger'
        : fm.status.band === 'Tight'
          ? 'pill pill-warn'
          : fm.status.band === 'On track'
            ? 'pill'
            : 'pill pill-neutral';
    return (
      <div className="stack">
        <div className="panel-lift between">
          <span className={bandClass}>
            <span className={stale || !fm.status.active ? 'pill-dot-dashed' : 'pill-dot'} aria-hidden="true" />
            {fm.status.band ?? 'Status pending'}
          </span>
          <small>{stale ? 'Stale feed' : fm.status.active ? 'Live signal' : 'Inactive'}</small>
        </div>
        {fm.alternatives.qualifying.length > 0 && (
          <div className="panel-lift stack">
            <h3>Qualifying alternatives</h3>
            {fm.alternatives.qualifying.map((alt) => (
              <div className="between" key={alt.id}>
                <span>{alt.label}</span>
                <span className="pill">{alt.actionLabel}</span>
              </div>
            ))}
          </div>
        )}
        {fm.alternatives.late.length > 0 && (
          <div className="panel-lift stack">
            <h3>Late alternatives</h3>
            {fm.alternatives.late.map((alt) => (
              <div className="between" key={alt.id}>
                <span>{alt.label}</span>
                <span className="pill pill-warn">{alt.actionLabel}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }
  return null;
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
  if (!view?.metrics) {
    return (
      <section className="panel">
        <p>This module is unavailable.</p>
      </section>
    );
  }
  const a = view.accessibility;
  return (
    <section className="panel stack" role={a.role} aria-label={a.ariaLabel} aria-live={a.ariaLive}>
      <div className="between">
        <span className="pill">
          <span className="pill-dot" aria-hidden="true" />
          {view.estimateLabel}
        </span>
        {!online && (
          <span className="pill pill-neutral">
            <span className="pill-dot-dashed" aria-hidden="true" />
            Offline snapshot
          </span>
        )}
      </div>
      <ModuleVisualExtra id={descriptor.id} state={view.state} timeZone={data.trip.timeZone} />
      <dl className="kpi-grid">
        {view.metrics.map((m, i) => (
          <div className="kpi-tile" key={i}>
            <dt>{m.label}</dt>
            <dd>
              <span>{m.value}</span>
              {m.note && <small>{m.note}</small>}
            </dd>
          </div>
        ))}
      </dl>
      {view.warnings.length > 0 && (
        <div className="module-warnings">
          {view.warnings.map((warning, i) => (
            <p className="banner banner-warn" key={i}>
              <span className="row">
                <Icon name="warn" />
                <span>{warning}</span>
              </span>
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

const pages = [
  { id: 'overview', title: 'Overview' },
  { id: 'trips', title: 'Trips' },
  { id: 'notices', title: 'Notices' },
  { id: 'privacy', title: 'Device' },
  { id: 'replay', title: 'Replay' },
];

type Props = { api: ApiClient; now?: () => number; descriptors?: ModuleDescriptor[]; mock?: boolean };

function AppInner({ api, now = Date.now, descriptors = moduleList, mock = false }: Props) {
  const [hash, setHash] = useState(location.hash);
  const [overview, setOverview] = useState<OverviewResponse>();
  const [queue, setQueue] = useState<Outbox>();
  const [local, setLocal] = useState<Local>();
  const [receipt, setReceipt] = useState('');
  const [failed, setFailed] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [attempt, retry] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [alert, setAlert] = useState(false);

  const routes = [...pages.slice(0, 2), ...descriptors, ...pages.slice(2)];
  const page = receipt
    ? 'privacy'
    : (pages.find((p) => hash === '#/' + p.id)?.id ?? resolveRoute(hash, descriptors));
  const current = descriptors.find((d) => d.id === page);
  const pageTitle = routes.find((r) => r.id === page)?.title ?? 'Overview';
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
    setRevoked(false);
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
    setRevoked(false);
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
        } catch (err) {
          if ((err as { status?: number })?.status === 401) {
            if (active) {
              setRevoked(true);
              setFailed(true);
            }
            return;
          }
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
    void load().catch((err) => {
      if (!active) return;
      if ((err as { status?: number })?.status === 401) setRevoked(true);
      setFailed(true);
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
  const isOverview = page === 'overview' && !receipt;
  const hasBanners =
    !online || alert || (!receipt && failed) || (!receipt && !!local?.pending.length);

  const headerNode = (
    <header className="wrap site-header">
      <a href="#/overview" className="brand-link">
        <BrandMark />
        <strong>WinterWise</strong>
      </a>
      {!receipt && (
        <nav aria-label="Main" className="main-nav">
          {routes.map((item) => (
            <a
              key={item.id}
              href={'#/' + item.id}
              className="nav-link"
              aria-current={page === item.id ? 'page' : undefined}
            >
              {item.title}
            </a>
          ))}
        </nav>
      )}
      <ThemeControls />
    </header>
  );

  const bannersNode = hasBanners ? (
    <div className="wrap status-stack">
      {!online && (
        <p className="banner banner-status" role="status">
          Offline. Live information is unavailable.
        </p>
      )}
      {alert && (
        <p className="banner banner-status" role="status">
          <span>Journey update available.</span>
          <button
            type="button"
            className="btn-secondary btn-sm"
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
        <p className="banner banner-alert" role="alert">
          <span>{revoked ? 'Session expired or revoked.' : 'Unable to refresh.'}</span>
          {revoked ? (
            <button
              type="button"
              className="primary btn-sm"
              onClick={() => {
                void clearDevice()
                  .catch(() => {})
                  .finally(() => location.replace('/'));
              }}
            >
              Start a new session
            </button>
          ) : (
            <button type="button" className="primary btn-sm" onClick={reload}>
              Try again
            </button>
          )}
        </p>
      )}
      {!receipt && !!local?.pending.length && (
        <p className="banner banner-status" role="status">
          <a href="#/trips">{local.pending.length} changes not synced</a>
          <button type="button" className="btn-secondary btn-sm" onClick={reload}>
            Retry sync
          </button>
        </p>
      )}
    </div>
  ) : null;

  const footerNode = (
    <footer className="wrap site-footer">
      <span>
        {mock ? 'Synthetic data · Offline preview' : 'WinterWise PWA'}
        {!online ? ' · Offline' : ''}
      </span>
      <div className="footer-links">
        <a href="#/overview">Weather & board</a>
        <a href="#/notices">Saved notices</a>
        <a href="#/privacy">Device & privacy</a>
      </div>
    </footer>
  );

  if (isOverview) {
    return (
      <>
        <AtlanticScene>
          {headerNode}
          <OverviewHero data={overview} now={now()} mock={mock} failed={failed} />
        </AtlanticScene>
        <main>
          {bannersNode}
          {!overview ? (
            !failed && (
              <div className="wrap subpage-main">
                <section className="panel">
                  <p role="status">Loading trip…</p>
                </section>
              </div>
            )
          ) : (
            <Overview
              data={overview}
              now={now()}
              api={api}
              reload={reload}
              dirty={dirty || failed || !online}
              descriptors={descriptors}
            />
          )}
        </main>
        {footerNode}
      </>
    );
  }

  return (
    <div className="subpage-backdrop">
      {headerNode}
      {bannersNode}
      <main className="wrap subpage-main">
        <div className="page-head">
          <div>
            {mock && <span className="pill pill-mock">Synthetic data</span>}
            <h1>{pageTitle}</h1>
          </div>
          {overview?.isTracked && (
            <span className="pill pill-warn">
              <span className="pill-dot" aria-hidden="true" />
              Tracked journey
            </span>
          )}
        </div>

        {page === 'privacy' ? (
          <Privacy api={api} device={queue?.device} receipt={receipt} begin={setReceipt} mock={mock} />
        ) : page === 'replay' ? (
          <div className="stack-lg">
            {replay.map((r) => (
              <section className="panel" key={r.label}>
                <h2>{r.label}</h2>
                <div className="replay-strip">
                  {r.tracks.map((t, idx) => (
                    <div className="replay-row" key={t.legId}>
                      <strong>
                        {String(idx + 1).padStart(2, '0')} · {t.legId}
                      </strong>
                      <div className="row">
                        <span className="pill pill-neutral">{t.live?.freshness}</span>
                        <span className="pill pill-neutral">{t.live?.movement}</span>
                        <span className={t.live?.reportedLateMin ? 'pill pill-warn' : 'pill'}>
                          {t.live?.schedule}
                          {t.live?.reportedLateMin ? ' · ' + t.live.reportedLateMin + ' min late' : ''}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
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
            <section className="panel">
              <p>Waiting for device storage.</p>
            </section>
          )
        ) : !overview ? (
          !failed && (
            <section className="panel">
              <p role="status">Loading trip…</p>
            </section>
          )
        ) : !trip ? (
          <section className="panel">
            <p>
              Select a trip in <a href="#/trips">Trips</a> to get started.
            </p>
          </section>
        ) : !weather ? (
          <section className="panel">
            <p>Weather unavailable.</p>
          </section>
        ) : current?.id === 'dhoopshift' && !trip.expectedReturnMs && !overview.plan?.expectedReturnMs ? (
          <section className="panel">
            <p>
              Add an expected return in <a href="#/trips">Trips</a> to enable DhoopShift.
            </p>
          </section>
        ) : current ? (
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
        ) : null}
      </main>
      {footerNode}
    </div>
  );
}

export function App(props: Props) {
  return (
    <ThemeProvider>
      <AppInner {...props} />
    </ThemeProvider>
  );
}
