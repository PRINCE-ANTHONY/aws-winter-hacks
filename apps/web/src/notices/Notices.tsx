import { useState } from 'react';
import type { Announcement } from '@winterwise/contracts';
import type { Outbox } from '../sync/outbox';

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
    <>
      <form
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
          <>
            <p>Chrome sends speech audio to Google. App deletion cannot erase it there.</p>
            <button type="button" onClick={capture}>
              Dictate
            </button>
          </>
        )}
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
        <label>
          My notes
          <textarea name="notes" maxLength={2000} />
        </label>
        <button disabled={!queue}>Save notice</button>
        <p role="status">{message}</p>
      </form>
      {items.map((n) => (
        <section key={n.id}>
          <h2>
            {n.source} {n.verified ? '· Verified' : ''}
          </h2>
          <p>{n.originalText}</p>
          <p>
            {n.author} · {n.importance} · Received {new Date(n.receivedAtMs).toLocaleString()}
          </p>
          {n.publishedAtMs && <p>Published {new Date(n.publishedAtMs).toLocaleString()}</p>}
          {n.deadlineMs && <p>Due {new Date(n.deadlineMs).toLocaleString()}</p>}
          {n.userNotes && <p>My notes · {n.userNotes}</p>}
          <p>{compareNotices(n)}</p>
          {Object.entries(n.extractedFields).map(([k, v]) => (
            <p key={k}>
              {k} · {String(v)}
            </p>
          ))}
        </section>
      ))}
    </>
  );
}
