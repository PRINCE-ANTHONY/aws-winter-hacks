import { useState } from 'react';
import type { Announcement } from '@winterwise/contracts';
import type { Outbox } from '../sync/outbox';
import { Icon } from '../shell/icons';
import { sortNoticesByImportance } from '../overview/Overview';

type Recognition = {
  start(): void;
  onresult: (e: { results: { transcript: string }[][] }) => void;
  onerror: () => void;
};
type SpeechAPI = new () => Recognition;
const speech = () =>
  (window as Window & { SpeechRecognition?: SpeechAPI }).SpeechRecognition ??
  (window as Window & { webkitSpeechRecognition?: SpeechAPI }).webkitSpeechRecognition;
export const speechAvailable = () => !!speech();
export function compareNotices(n: Pick<Announcement, 'possibleConflictIds' | 'comparisonStatus'>) {
  return [
    n.possibleConflictIds.length ? 'Possible conflict' : '',
    n.comparisonStatus === 'unavailable' ? 'Comparison unavailable' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function Notices({
  items,
  queue,
  reload,
}: {
  items: Announcement[];
  queue?: Outbox;
  reload: () => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  const sorted = sortNoticesByImportance(items);

  function capture() {
    const Speech = speech();
    if (!Speech) return;
    const fallback = () => setMessage('Voice capture unavailable. Type the notice instead.');
    try {
      const mic = new Speech();
      mic.onresult = (e) => setText((v) => (v + ' ' + e.results[0][0].transcript).trim());
      mic.onerror = fallback;
      mic.start();
    } catch {
      fallback();
    }
  }
  return (
    <div className="notices-layout">
      <section className="panel stack">
        <h2>Log a notice</h2>
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const data = new FormData(form);
            const value = (key: string) => String(data.get(key) ?? '');
            const date = (key: string) => (value(key) ? Date.parse(value(key)) : undefined);
            try {
              await queue!.notice({
                originalText: text,
                source: value('source'),
                author: value('author'),
                userNotes: value('notes'),
                publishedAtMs: date('published'),
                deadlineMs: date('deadline'),
                importance: value('importance') as Announcement['importance'],
              });
              setText('');
              form.reset();
              setMessage('Saved locally.');
              await reload();
            } catch {
              setMessage('Could not save this notice.');
            }
          }}
        >
          <label>
            Original text
            <textarea required maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          {speechAvailable() && (
            <div className="speech-callout">
              <p>Chrome sends speech audio to Google. App deletion cannot erase it there.</p>
              <div>
                <button type="button" className="btn-secondary btn-sm" onClick={capture}>
                  <Icon name="mic" />
                  Dictate
                </button>
              </div>
            </div>
          )}
          <div className="field-grid">
            <label>
              Source
              <input required maxLength={200} name="source" />
            </label>
            <label>
              Author
              <input name="author" maxLength={200} />
            </label>
            <label>
              Published (device time)
              <input type="datetime-local" name="published" />
            </label>
            <label>
              Deadline (device time)
              <input type="datetime-local" name="deadline" />
            </label>
            <label>
              Importance
              <select name="importance">
                {['normal', 'low', 'high', 'critical'].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            My notes
            <textarea name="notes" maxLength={2000} />
          </label>
          <div className="row">
            <button type="submit" className="primary" disabled={!queue}>
              Save notice
            </button>
            {message && <p role="status">{message}</p>}
          </div>
        </form>
      </section>

      <div className="stack">
        {sorted.length === 0 ? (
          <section className="panel">
            <p className="muted">No saved notices yet.</p>
          </section>
        ) : (
          sorted.map((n) => {
            const comparison = compareNotices(n);
            const hasConflict = n.possibleConflictIds.length > 0;
            const entries = Object.entries(n.extractedFields);
            return (
              <section key={n.id} className="panel stack">
                <div className="between">
                  <h2>
                    {n.source} {n.verified ? '· Verified' : ''}
                  </h2>
                  <span
                    className={
                      n.importance === 'critical' || n.importance === 'high'
                        ? 'pill pill-danger'
                        : 'pill pill-neutral'
                    }
                  >
                    {n.importance}
                  </span>
                </div>
                <p>{n.originalText}</p>
                <small>
                  {n.author} · {n.importance} · Received {new Date(n.receivedAtMs).toLocaleString()}
                </small>
                {(n.publishedAtMs || n.deadlineMs) && (
                  <div className="row">
                    {n.publishedAtMs && (
                      <span className="pill pill-neutral">
                        Published {new Date(n.publishedAtMs).toLocaleString()}
                      </span>
                    )}
                    {n.deadlineMs && (
                      <span className="pill pill-warn">Due {new Date(n.deadlineMs).toLocaleString()}</span>
                    )}
                  </div>
                )}
                {n.userNotes && <p className="muted">My notes · {n.userNotes}</p>}
                {comparison && (
                  <div>
                    <span className={hasConflict ? 'pill pill-warn' : 'pill pill-neutral'}>
                      {hasConflict && <Icon name="warn" />}
                      {comparison}
                    </span>
                  </div>
                )}
                {entries.length > 0 && (
                  <div className="row">
                    {entries.map(([k, v]) => (
                      <span className="pill pill-neutral" key={k}>
                        {k} · {String(v)}
                      </span>
                    ))}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
