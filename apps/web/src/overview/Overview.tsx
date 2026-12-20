import { useState } from 'react';
import type {
  Announcement,
  ApiClient,
  ComputePlanResponse,
  ModuleDescriptor,
  OverviewResponse,
  Plan,
  Trip,
  WeatherSnapshot,
} from '@winterwise/contracts';
import { weatherFactor } from '@winterwise/core';
import { instant, localTime } from '../trips/editor';
import { Icon } from '../shell/icons';

const IMPORTANCE_RANK: Record<Announcement['importance'], number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export function sortNoticesByImportance(items: readonly Announcement[]): Announcement[] {
  return [...items].sort((a, b) => {
    const rank = (IMPORTANCE_RANK[a.importance] ?? 9) - (IMPORTANCE_RANK[b.importance] ?? 9);
    return rank !== 0 ? rank : b.receivedAtMs - a.receivedAtMs;
  });
}

export function freshness(trip: Trip, plan: Plan, weather: WeatherSnapshot | null, now: number) {
  const reasons: string[] = [];
  if (now - plan.dataTimeMs > 3600000) reasons.push('Plan is over 60 minutes old');
  const date = localTime(trip.targetMs, trip.timeZone).slice(0, 10);
  if (
    (plan.tripDate ??
      (plan.chosenDepartureMs !== undefined
        ? localTime(plan.chosenDepartureMs, trip.timeZone).slice(0, 10)
        : date)) !== date
  )
    reasons.push('Trip date changed');
  if (plan.tripId !== trip.tripId || plan.inputRevision !== trip.inputRevision)
    reasons.push('Trip inputs changed');
  const { w, quality } = weatherFactor(weather?.visibilityMetres ?? null, weather?.pm25 ?? null);
  if (plan.wQuality !== quality) reasons.push('Weather quality changed');
  if (
    weather &&
    now - weather.fetchedAtMs <= 3600000 &&
    quality !== 'none' &&
    plan.wQuality !== 'none' &&
    Math.abs(w - plan.w) >= 0.1 - Number.EPSILON
  )
    reasons.push('Conditions changed');
  return reasons;
}

function zoneAbbr(timeZone: string, ms: number): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(ms);
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

export function OverviewHero({
  data,
  now,
  mock,
  failed,
}: {
  data?: OverviewResponse;
  now: number;
  mock: boolean;
  failed: boolean;
}) {
  const t = data?.resolvedTrip;
  const p = data?.plan;
  const depMs = p?.chosenDepartureMs;
  const depLocal = t && depMs !== undefined ? localTime(depMs, t.timeZone) : '';
  const depClock = depLocal ? depLocal.slice(11, 16) : '';
  const depDate = depLocal ? depLocal.slice(0, 10) : '';
  const tzLabel = t && depMs !== undefined ? zoneAbbr(t.timeZone, depMs) : t?.timeZone ?? '';
  const reasons = t && p ? freshness(t, p, data?.weather ?? null, now) : [];
  const countdownMin =
    t && p && !p.manualChoice && depMs !== undefined && reasons.length === 0 && depMs > now
      ? Math.round((depMs - now) / 60000)
      : null;

  const focusPlanner = () => {
    const target = document.getElementById('planner-panel');
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const btn = target.querySelector<HTMLElement>('button:not(:disabled), input, a');
      btn?.focus({ preventScroll: true });
    }
  };

  return (
    <section className="wrap hero">
      <div className="hero-eyebrow-row">
        <h1 className="eyebrow">Overview</h1>
        {mock && <span className="pill pill-mock">Synthetic data</span>}
        {countdownMin !== null && <span className="eyebrow">· {countdownMin} min to leave</span>}
      </div>

      {!data ? (
        <div className="stack">
          <h2 className="hero-trip-title">{failed ? 'Unable to load trip' : 'Loading trip…'}</h2>
          <p className="muted">Your saved departure appears here once connected.</p>
        </div>
      ) : !t ? (
        <div className="stack">
          <h2>Ready for your commute</h2>
          <p className="muted">
            Select or create a trip to calculate a fog-aware departure window.
          </p>
          <div>
            <a href="#/trips" className="btn-primary">
              Go to Trips <Icon name="arrow" />
            </a>
          </div>
        </div>
      ) : (
        <>
          <h2>{t.name}</h2>
          <div className="hero-leave-block">
            <small>Leave by</small>
            {depClock ? (
              <div className="hero-time">
                <b>{depClock}</b>
                <span>{tzLabel}</span>
              </div>
            ) : (
              <p className="muted">No saved departure yet.</p>
            )}
          </div>
          <div className="hero-info">
            {p ? (
              <span className={reasons.length > 0 ? 'pill pill-warn' : p.manualChoice ? 'pill pill-neutral' : 'pill'}>
                <span className="pill-dot" aria-hidden="true" />
                {p.manualChoice ? 'Manual departure' : p.qualityLabel}
              </span>
            ) : null}
            {data.isTracked && (
              <span className="pill pill-warn">
                <span className="pill-dot" aria-hidden="true" />
                Tracked
              </span>
            )}
            <span>
              Arrive by {localTime(t.targetMs, t.timeZone).replace('T', ' ')} · {t.timeZone}
              {depDate ? ` (depart ${depDate})` : ''}
            </span>
          </div>
          <button type="button" className="primary" onClick={focusPlanner}>
            Review departure <Icon name="arrow" />
          </button>
        </>
      )}
    </section>
  );
}

type Action = { trip: Trip; api: ApiClient; weather: WeatherSnapshot | null; reload: () => void };
export function Planner({ trip, api, weather, reload }: Action) {
  const [result, setResult] = useState<ComputePlanResponse>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState('');
  const [threshold, setThreshold] = useState<0.5 | 0.8 | 0.95>(0.95);
  const options: Array<{ value: 0.5 | 0.8 | 0.95; label: string }> = [
    { value: 0.5, label: '50%' },
    { value: 0.8, label: '80%' },
    { value: 0.95, label: '95%' },
  ];

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      if ((err as { status?: number }).status === 409) {
        setError('Plan changed or expired. Plan again.');
        setResult(undefined);
        reload();
      } else setError('Unable to plan. Check your inputs and connection.');
    } finally {
      setBusy(false);
    }
  }

  async function commit(choice: number, scenario?: ComputePlanResponse) {
    const ack = await api.commitChoice(trip.tripId, {
      clientMutationId: crypto.randomUUID(),
      expectedInputRevision: scenario?.inputRevision ?? trip.inputRevision,
      expectedPlanRevision: scenario?.planRevision ?? trip.planRevision,
      chosenDepartureMs: choice,
      manualChoice: !scenario,
      signedScenario: scenario?.signedScenario,
      expectedReturnMs: trip.expectedReturnMs,
    });
    if (!ack.applied && !ack.replayed) throw { status: 409 };
    setResult(undefined);
    setManual('');
    reload();
  }

  return (
    <div className="stack">
      <div className="between">
        <div>
          <small>Arrival target</small>
          <div className="segmented" role="group" aria-label="Arrival target">
            {options.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={threshold === opt.value}
                onClick={() => {
                  setResult(undefined);
                  setThreshold(opt.value);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          className="primary"
          disabled={busy || !weather}
          onClick={() =>
            run(async () => {
              setResult(undefined);
              setResult(
                await api.computePlan({
                  tripId: trip.tripId,
                  direction: 'outbound',
                  threshold,
                  weatherSnapshot: weather!,
                }),
              );
            })
          }
        >
          Plan again
        </button>
      </div>

      {result && (
        <div className="panel-lift stack">
          <div className="row">
            <span className="pill">{result.label}</span>
            <span className="pill pill-neutral">{result.outcome}</span>
            {result.approximate && <span className="pill pill-warn">Approximate</span>}
          </div>
          {result.chosenDepartureMs != null && (
            <div className="between">
              <p className="mono">
                {localTime(result.chosenDepartureMs, trip.timeZone).replace('T', ' ')} · {trip.timeZone}
              </p>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => run(() => commit(result.chosenDepartureMs!, result))}
              >
                Use departure
              </button>
            </div>
          )}
        </div>
      )}

      <div className="row">
        <label className="manual-label">
          Manual departure ({trip.timeZone})
          <input type="datetime-local" value={manual} onChange={(e) => setManual(e.target.value)} />
        </label>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy || !manual}
          onClick={() => run(() => commit(instant(manual, trip.timeZone)))}
        >
          Save manual time
        </button>
      </div>

      {error && <p role="alert">{error}</p>}
    </div>
  );
}

const TOOL_DESCRIPTIONS: Record<string, { icon: 'budget' | 'sun' | 'dry' | 'fog'; copy: string }> = {
  fogbudget: { icon: 'budget', copy: 'Check your departure window.' },
  sunside: { icon: 'sun', copy: 'Find the sunny side of the bus.' },
  dhoopshift: { icon: 'dry', copy: 'Pick a spot to dry your laundry.' },
  fogmode: { icon: 'fog', copy: 'Check your journey in low visibility.' },
};

export function Overview({
  data,
  now,
  api,
  reload,
  dirty,
  descriptors = [],
}: {
  data: OverviewResponse;
  now: number;
  api: ApiClient;
  reload: () => void;
  dirty: boolean;
  descriptors?: ModuleDescriptor[];
}) {
  const { resolvedTrip: t, weather: w, plan: p } = data;
  const reasons = t && p ? freshness(t, p, w, now) : [];
  const age = (time: number) => Math.max(0, Math.floor((now - time) / 60000)) + ' min ago';
  const weatherStale = !!w && now - w.fetchedAtMs > 3600000;
  const sortedNotices = sortNoticesByImportance(data.announcements);

  const firstLeg = t?.outboundLegs[0];
  const lastLeg = t?.outboundLegs[t.outboundLegs.length - 1];
  const allHaveDuration =
    !!t && t.outboundLegs.length > 0 && t.outboundLegs.every((l) => typeof l.scheduledDurationMin === 'number');
  const totalMin = allHaveDuration
    ? t!.outboundLegs.reduce((acc, l) => acc + (l.scheduledDurationMin ?? 0), 0)
    : null;

  return (
    <div className="wrap">
      {t && (
        <section className="leg-card" aria-label="Trip summary">
          <div>
            <small>From</small>
            <b>{firstLeg?.label ?? t.name}</b>
          </div>
          <div className="route-line">
            <i />
            <Icon name="bus" />
            <b>
              {totalMin !== null
                ? `${Math.round(totalMin)} min`
                : `${t.outboundLegs.length} outbound leg${t.outboundLegs.length === 1 ? '' : 's'}`}
            </b>
            <i />
          </div>
          <div>
            <small>To</small>
            <b>{lastLeg && lastLeg !== firstLeg ? lastLeg.label : t.name}</b>
          </div>
          <a href="#/trips" className="leg-action">
            Trip details <Icon name="up" />
          </a>
        </section>
      )}

      {descriptors.length > 0 && (
        <section id="tools" className="tools">
          <div className="between">
            <h2>Winter tools</h2>
            <a href="#/replay" className="btn-link">
              <Icon name="replay" />
              Replay scenarios
            </a>
          </div>
          <div className="cards">
            {descriptors.map((desc) => {
              const meta = TOOL_DESCRIPTIONS[desc.id] ?? { icon: 'clock' as const, copy: 'Open module view.' };
              const sigilClass =
                desc.id === 'sunside'
                  ? 'sigil sigil-sunside'
                  : desc.id === 'dhoopshift'
                    ? 'sigil sigil-dhoopshift'
                    : desc.id === 'fogmode'
                      ? 'sigil sigil-fogmode'
                      : 'sigil';
              return (
                <a key={desc.id} href={'#/' + desc.id} className="tile">
                  <span className="between">
                    <span className={sigilClass}>
                      <Icon name={meta.icon} />
                    </span>
                    <Icon name="up" />
                  </span>
                  <strong>{desc.title}</strong>
                  <p>{meta.copy}</p>
                </a>
              );
            })}
          </div>
        </section>
      )}

      <div className="overview-grid">
        <section id="planner-panel" className="panel stack">
          <div className="between">
            <h2>Leave by</h2>
            {data.isTracked && <span className="pill pill-warn">Tracking active</span>}
          </div>
          {!t ? (
            <p>
              Select a trip in <a href="#/trips">Trips</a>.
            </p>
          ) : (
            <>
              {data.isTracked && <p className="muted">Tracking the current journey. Changes apply next run.</p>}
              <p>
                Arrive by {localTime(t.targetMs, t.timeZone).replace('T', ' ')} · {t.timeZone}
              </p>
              {p ? (
                <div className="panel-lift stack">
                  {p.chosenDepartureMs !== undefined && (
                    <strong className="mono">
                      {localTime(p.chosenDepartureMs, t.timeZone).replace('T', ' ')}
                    </strong>
                  )}
                  <p className="muted">
                    {p.manualChoice ? 'Manual departure' : p.qualityLabel} · {age(p.dataTimeMs)}
                  </p>
                  {reasons.length > 0 && (
                    <p className="banner banner-warn" role="status">
                      {reasons.join(' · ')} — replan
                    </p>
                  )}
                </div>
              ) : (
                <p className="muted">No saved departure.</p>
              )}
              {dirty ? (
                <p className="banner banner-warn">Sync trip changes before planning.</p>
              ) : (
                <Planner
                  key={t.tripId + '-' + t.inputRevision}
                  api={api}
                  trip={t}
                  weather={w}
                  reload={reload}
                />
              )}
            </>
          )}
        </section>

        <div className="stack">
          <section id="weather-panel" className="panel stack">
            <div className="between">
              <h2>Weather</h2>
              {w && (
                <span className={weatherStale ? 'pill pill-warn' : 'pill'}>
                  <span className={weatherStale ? 'pill-dot-dashed' : 'pill-dot'} aria-hidden="true" />
                  {weatherStale ? 'Stale' : w.quality}
                </span>
              )}
            </div>
            {w ? (
              <>
                <div className="stack">
                  <div>
                    <div className="between">
                      <small>Visibility</small>
                      <strong className="mono">
                        {w.visibilityMetres === null ? 'unknown' : w.visibilityMetres + ' m'}
                      </strong>
                    </div>
                    {w.visibilityMetres !== null && (
                      <meter
                        className="meter"
                        min={0}
                        max={2000}
                        low={400}
                        high={1000}
                        optimum={1800}
                        value={Math.min(2000, Math.max(0, w.visibilityMetres))}
                      />
                    )}
                  </div>
                  <div>
                    <div className="between">
                      <small>PM2.5</small>
                      <strong className="mono">{w.pm25 === null ? 'unknown' : w.pm25 + ' µg/m³'}</strong>
                    </div>
                    {w.pm25 !== null && (
                      <meter
                        className="meter"
                        min={0}
                        max={250}
                        low={60}
                        high={150}
                        optimum={20}
                        value={Math.min(250, Math.max(0, w.pm25))}
                      />
                    )}
                  </div>
                </div>
                <small>
                  {w.source} · {w.quality} · {age(w.fetchedAtMs)} {weatherStale ? '· Stale' : ''}
                </small>
                <p className="muted caption-note">
                  The coastal sky illustration is decorative and does not represent local weather.
                </p>
              </>
            ) : (
              <p>Weather unavailable</p>
            )}
          </section>

          <section className="panel stack">
            <div className="between">
              <h2>
                <a href="#/notices">Notices</a>
              </h2>
              <span className="pill pill-neutral">{sortedNotices.length}</span>
            </div>
            {sortedNotices.length === 0 && <p className="muted">No saved notices.</p>}
            {sortedNotices.map((n) => (
              <div className="panel-lift" key={n.id}>
                <p>{n.originalText}</p>
                <small>
                  {n.source} · {age(n.receivedAtMs)} · {n.verified ? 'Verified' : 'Unverified'}
                </small>
              </div>
            ))}
            <small>Overview updated {age(data.serverTimeMs)}</small>
          </section>
        </div>
      </div>
    </div>
  );
}
