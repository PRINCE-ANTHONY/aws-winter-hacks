import { useState } from 'react';
import type { ApiClient, Direction, LegDef, LegMode, Terrace, Trip } from '@winterwise/contracts';
import { instant, localTime, validateTrip } from './editor';
import type { Draft, Local, Outbox } from '../sync/outbox';
import { Icon } from '../shell/icons';

function LegList({
  direction,
  locked,
  legs,
  set,
}: {
  direction: Direction;
  locked: boolean;
  legs: LegDef[];
  set: (legs: LegDef[]) => void;
}) {
  const replace = (items: LegDef[]) => set(items.map((l, order) => ({ ...l, order })));
  const modes: LegMode[] = ['walk', 'bus', 'metro', 'train', 'car', 'auto', 'two_wheeler'];
  return (
    <fieldset disabled={locked}>
      <legend>{direction === 'return' ? 'Return' : 'Outbound'}</legend>
      <div className="leg-timeline">
        {legs.map((leg, i) => {
          function update(value: Partial<LegDef>) {
            replace(legs.map((l) => (l === leg ? { ...l, ...value } : l)));
          }
          return (
            <div className="leg-item" key={leg.legId}>
              <div className="leg-fields">
                <label>
                  Leg {i + 1}
                  <input
                    required
                    maxLength={120}
                    value={leg.label}
                    onChange={(e) => update({ label: e.target.value })}
                  />
                </label>
                <label>
                  Mode
                  <select
                    value={leg.mode}
                    onChange={(e) => {
                      const mode = e.target.value as LegMode;
                      update({
                        mode,
                        source:
                          mode === 'bus'
                            ? 'gtfs_bus'
                            : ['walk', 'metro', 'train'].includes(mode)
                              ? (mode as 'walk' | 'metro' | 'train')
                              : 'road_drive',
                      });
                    }}
                  >
                    {modes.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Minutes
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={leg.scheduledDurationMin ?? ''}
                    onChange={(e) =>
                      update({ scheduledDurationMin: e.target.value ? Number(e.target.value) : undefined })
                    }
                  />
                </label>
                <label>
                  From stop
                  <input
                    maxLength={64}
                    value={leg.fromStopId ?? ''}
                    onChange={(e) => update({ fromStopId: e.target.value || undefined })}
                  />
                </label>
                <label>
                  To stop
                  <input
                    maxLength={64}
                    value={leg.toStopId ?? ''}
                    onChange={(e) => update({ toStopId: e.target.value || undefined })}
                  />
                </label>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={!i}
                  onClick={() => {
                    const next = [...legs];
                    next.splice(i, 1);
                    next.splice(i - 1, 0, leg);
                    replace(next);
                  }}
                >
                  Move up
                </button>
                <button
                  type="button"
                  className="btn-danger btn-sm"
                  onClick={() => replace(legs.filter((l) => l !== leg))}
                >
                  Remove
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="btn-secondary btn-sm"
        disabled={legs.length >= 12}
        onClick={() =>
          replace([
            ...legs,
            {
              legId: crypto.randomUUID(),
              direction,
              order: legs.length,
              mode: 'walk',
              source: 'walk',
              label: 'Walk',
            },
          ])
        }
      >
        <Icon name="plus" />
        Add leg
      </button>
    </fieldset>
  );
}

type Props = {
  trip?: Trip;
  tracking: boolean;
  terraces: Terrace[];
  save: (draft: Draft) => Promise<void> | void;
};
export function TripEditor({ trip, tracking, terraces, save }: Props) {
  const [out, setOut] = useState(trip?.outboundLegs ?? []);
  const [back, setBack] = useState(trip?.returnLegs ?? []);
  const [message, setMessage] = useState('');
  const zone = trip?.timeZone ?? 'Asia/Kolkata';
  return (
    <section className="panel stack">
      <div className="between">
        <h2>{trip ? `Edit ${trip.name}` : 'Create a trip'}</h2>
        {tracking && (
          <span className="pill pill-warn">
            <span className="pill-dot" aria-hidden="true" />
            Outbound locked
          </span>
        )}
      </div>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const field = (name: string) => String(f.get(name) ?? '').trim();
          const tz = field('zone');
          const ids = new Set([...out, ...back].map((l) => l.legId));
          try {
            const draft = validateTrip({
              name: field('name'),
              timeZone: tz,
              targetMs: instant(field('arrival'), tz),
              expectedReturnMs: field('return') ? instant(field('return'), tz) : undefined,
              terraceId: field('terrace') || undefined,
              usualCommuteMin: field('usual') ? Number(field('usual')) : undefined,
              campusBufferMin: Number(field('buffer')),
              marginMin: Number(field('margin')),
              outboundLegs: out,
              returnLegs: back,
              transfers: (trip?.transfers ?? []).filter((t) => ids.has(t.fromLegId) && ids.has(t.toLegId)),
            });
            await save(draft);
            setMessage('Saved locally.');
          } catch (err) {
            setMessage(
              err instanceof RangeError
                ? 'Check the time zone.'
                : err instanceof Error
                  ? err.message
                  : 'Unable to save.',
            );
          }
        }}
      >
        {tracking && (
          <p className="banner banner-warn">
            Stop tracking to change outbound legs. Other changes apply next run.
          </p>
        )}
        <label>
          Trip name
          <input name="name" required defaultValue={trip?.name} />
        </label>
        <div className="field-grid">
          <label>
            Time zone
            <input name="zone" required defaultValue={zone} />
          </label>
          <label>
            Arrive by
            <input
              name="arrival"
              type="datetime-local"
              required
              defaultValue={trip && localTime(trip.targetMs, zone)}
            />
          </label>
          <label>
            Expected return
            <input
              name="return"
              type="datetime-local"
              defaultValue={trip?.expectedReturnMs ? localTime(trip.expectedReturnMs, zone) : ''}
            />
          </label>
          <label>
            Usual minutes
            <input name="usual" type="number" min="1" max="300" defaultValue={trip?.usualCommuteMin} />
          </label>
          <label>
            Campus buffer (min)
            <input
              name="buffer"
              type="number"
              min="0"
              max="60"
              required
              defaultValue={trip?.campusBufferMin ?? 10}
            />
          </label>
          <label>
            Margin (min)
            <input name="margin" type="number" min="0" max="15" required defaultValue={trip?.marginMin ?? 0} />
          </label>
          <label>
            Terrace
            <select name="terrace" defaultValue={trip?.terraceId ?? ''}>
              <option value="">None</option>
              {trip?.terraceId && !terraces.some((t) => t.terraceId === trip.terraceId) && (
                <option value={trip.terraceId}>{trip.terraceId}</option>
              )}
              {terraces.map((t) => (
                <option key={t.terraceId} value={t.terraceId}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <LegList direction="outbound" legs={out} locked={tracking} set={setOut} />
        <LegList direction="return" legs={back} locked={false} set={setBack} />
        <div className="row">
          <button type="submit" className="primary">
            Save trip
          </button>
          {message && <p role="status">{message}</p>}
        </div>
      </form>
    </section>
  );
}

export function Trips({
  state,
  queue,
  api,
  tracked,
  terraces,
  refresh,
}: {
  state: Local;
  queue: Outbox;
  api: ApiClient;
  tracked?: string;
  terraces: Terrace[];
  refresh: () => Promise<void>;
}) {
  const [editing, setEditing] = useState('');
  const [error, setError] = useState('');
  const trip = state.trips[state.aliases[editing] ?? editing];
  async function act(work: Promise<unknown>) {
    try {
      setError('');
      await work;
      await refresh();
    } catch {
      setError('Unable to finish. Local changes are retained.');
    }
  }
  return (
    <div className="stack-lg">
      {error && <p role="alert">{error}</p>}
      {state.pending.map(
        (p) =>
          p.issue && (
            <section className="panel panel-danger stack" key={p.mutation}>
              <p>
                {state.trips[p.id]?.name ?? p.kind} · not synced ({p.issue})
              </p>
              <div className="row">
                {p.issue === 'stale' && (
                  <button type="button" className="btn-secondary" onClick={() => act(queue.apply(p.id))}>
                    Apply my edit on top
                  </button>
                )}
                <button type="button" className="btn-danger" onClick={() => act(queue.discard(p.id, api))}>
                  Discard
                </button>
              </div>
            </section>
          ),
      )}

      <div className="trip-grid">
        {Object.values(state.trips)
          .filter((t) => !state.deleted.includes(t.tripId))
          .map((t) => {
            const id = t.tripId;
            const isActive = state.active === id;
            const isArchived = state.archived.includes(id);
            const isTracked = tracked === id;
            return (
              <section key={id} className={isActive ? 'panel stack trip-card-active' : 'panel stack'}>
                <div>
                  <div className="between">
                    <h2>{t.name}</h2>
                    {isArchived ? (
                      <span className="pill pill-neutral">
                        <strong>Archived</strong>
                      </span>
                    ) : isTracked ? (
                      <span className="pill pill-warn">Tracked</span>
                    ) : isActive ? (
                      <span className="pill">Active</span>
                    ) : null}
                  </div>
                  <p className="mono muted">
                    {localTime(t.targetMs, t.timeZone).replace('T', ' ')} · {t.timeZone}
                  </p>
                  <small>
                    {t.outboundLegs.length} outbound · {t.returnLegs.length} return
                  </small>
                </div>
                <div className="row">
                  {!isArchived && (
                    <>
                      <button type="button" className="primary btn-sm" onClick={() => act(queue.select(id))}>
                        Select
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => setEditing(id)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn-danger btn-sm"
                        onClick={() => {
                          if (confirm('Delete this trip?')) {
                            setEditing('');
                            void act(queue.remove(id));
                          }
                        }}
                      >
                        Delete
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() =>
                      void act(
                        (async () => {
                          const next = localTime(t.targetMs + 86400000, t.timeZone);
                          const copy = await queue.create(
                            validateTrip({
                              ...t,
                              name: t.name + ' (copy)',
                              targetMs: instant(next, t.timeZone),
                              expectedReturnMs: t.expectedReturnMs ? t.expectedReturnMs + 86400000 : undefined,
                            }),
                          );
                          await queue.select(copy);
                          setEditing(copy);
                        })(),
                      )
                    }
                  >
                    Duplicate for next day
                  </button>
                </div>
              </section>
            );
          })}
      </div>

      <div>
        <button type="button" className="primary" onClick={() => setEditing('new')}>
          <Icon name="plus" />
          New trip
        </button>
      </div>

      {editing && (
        <TripEditor
          key={editing}
          trip={trip}
          tracking={!!trip && tracked === trip.tripId}
          terraces={terraces}
          save={async (draft) => {
            if (!trip) {
              const tmp = await queue.create(draft);
              await queue.select(tmp);
              setEditing('');
            } else {
              const { outboundLegs, returnLegs, transfers, ...body } = draft;
              await queue.edit(trip.tripId, {
                ...body,
                expectedReturnMs: body.expectedReturnMs ?? null,
                terraceId: body.terraceId ?? null,
              });
              if (
                JSON.stringify([outboundLegs, returnLegs, transfers]) !==
                JSON.stringify([trip.outboundLegs, trip.returnLegs, trip.transfers])
              )
                await queue.legs(trip.tripId, { outboundLegs, returnLegs, transfers });
            }
            await refresh();
          }}
        />
      )}
    </div>
  );
}
