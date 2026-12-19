import { useState } from 'react';
import type {
  ApiClient,
  ComputePlanResponse,
  OverviewResponse,
  Plan,
  Trip,
  WeatherSnapshot,
} from '@winterwise/contracts';
import { weatherFactor } from '@winterwise/core';
import { instant, localTime } from '../trips/editor';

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
type Action = { trip: Trip; api: ApiClient; weather: WeatherSnapshot | null; reload: () => void };
export function Planner({ trip, api, weather, reload }: Action) {
  const [result, setResult] = useState<ComputePlanResponse>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState('');
  const [threshold, setThreshold] = useState<0.5 | 0.8 | 0.95>(0.95);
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
    <>
      <label>
        Arrival target
        <select
          value={threshold}
          onChange={(e) => {
            setResult(undefined);
            setThreshold(Number(e.target.value) as typeof threshold);
          }}
        >
          <option value="0.5">50%</option>
          <option value="0.8">80%</option>
          <option value="0.95">95%</option>
        </select>
      </label>
      <button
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
      {result && (
        <>
          <p>
            {result.label} · {result.outcome} {result.approximate && '· Approximate'}
          </p>
          {result.chosenDepartureMs != null && (
            <>
              <p>
                {localTime(result.chosenDepartureMs, trip.timeZone).replace('T', ' ')} · {trip.timeZone}
              </p>
              <button disabled={busy} onClick={() => run(() => commit(result.chosenDepartureMs!, result))}>
                Use departure
              </button>
            </>
          )}
        </>
      )}
      <label>
        Manual departure ({trip.timeZone})
        <input type="datetime-local" value={manual} onChange={(e) => setManual(e.target.value)} />
      </label>
      <button disabled={busy || !manual} onClick={() => run(() => commit(instant(manual, trip.timeZone)))}>
        Save manual time
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function Overview({
  data,
  now,
  api,
  reload,
  dirty,
}: {
  data: OverviewResponse;
  now: number;
  api: ApiClient;
  reload: () => void;
  dirty: boolean;
}) {
  const { resolvedTrip: t, weather: w, plan: p } = data;
  const reasons = t && p ? freshness(t, p, w, now) : [];
  const age = (time: number) => Math.max(0, Math.floor((now - time) / 60000)) + ' min ago';
  return (
    <>
      {t ? (
        <h2>{t.name}</h2>
      ) : (
        <p>
          Select a trip in <a href="#/trips">Trips</a>.
        </p>
      )}
      {t && (
        <section>
          <h2>Leave by</h2>
          {data.isTracked && <p>Tracking the current journey. Changes apply next run.</p>}
          <p>
            Arrive by {localTime(t.targetMs, t.timeZone).replace('T', ' ')} · {t.timeZone}
          </p>
          {p ? (
            <>
              {p.chosenDepartureMs !== undefined && (
                <strong>{localTime(p.chosenDepartureMs, t.timeZone).replace('T', ' ')}</strong>
              )}
              <p>
                {p.manualChoice ? 'Manual departure' : p.qualityLabel} · {age(p.dataTimeMs)}
              </p>
              {reasons.length > 0 && <p role="status">{reasons.join(' · ')} — replan</p>}
            </>
          ) : (
            <p>No saved departure.</p>
          )}
          {dirty ? (
            <p>Sync trip changes before planning.</p>
          ) : (
            <Planner key={t.tripId + '-' + t.inputRevision} api={api} trip={t} weather={w} reload={reload} />
          )}
        </section>
      )}
      <section>
        <h2>Weather</h2>
        {w ? (
          <>
            <p>
              Visibility {w.visibilityMetres === null ? 'unknown' : w.visibilityMetres + ' m'} · PM2.5{' '}
              {w.pm25 === null ? 'unknown' : w.pm25 + ' µg/m³'}
            </p>
            <small>
              {w.source} · {w.quality} · {age(w.fetchedAtMs)} {now - w.fetchedAtMs > 3600000 ? '· Stale' : ''}
            </small>
          </>
        ) : (
          <p>Weather unavailable</p>
        )}
      </section>
      <section>
        <h2>
          <a href="#/notices">Notices</a>
        </h2>
        {data.announcements.length === 0 && <p>No saved notices.</p>}
        {data.announcements.map((n) => (
          <p key={n.id}>
            {n.originalText} · {n.source} · {age(n.receivedAtMs)} · {n.verified ? 'Verified' : 'Unverified'}
          </p>
        ))}
        <small>Overview updated {age(data.serverTimeMs)}</small>
      </section>
    </>
  );
}
