import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '@winterwise/contracts';
import { clearDevice, deleteAndCheck, managePush, saveReceipt } from './device';

export function Privacy({
  api,
  device,
  receipt,
  begin,
  mock,
}: {
  api: ApiClient;
  device?: string;
  receipt: string;
  begin: (id: string) => void;
  mock: boolean;
}) {
  const [message, setMessage] = useState('');
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const skipImmediatePoll = useRef(false);

  useEffect(() => {
    if (!receipt || complete || busy) return;
    let stopped = false;
    let timer: number;
    async function check() {
      try {
        const status = await deleteAndCheck(api, receipt, saveReceipt);
        if (stopped) return;
        if (status.status === 'complete') {
          await clearDevice();
          setStep(8);
          setComplete(true);
          setMessage('Device deletion complete.');
          return;
        }
        setStep(status.step ?? 0);
        setMessage('Deletion in progress · step ' + status.step + ' of 8');
      } catch {
        setMessage('Checking deletion again when connected.');
      }
      if (!stopped) timer = window.setTimeout(check, 15000);
    }
    if (skipImmediatePoll.current) {
      skipImmediatePoll.current = false;
      timer = window.setTimeout(check, 15000);
    } else {
      void check();
    }
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [api, receipt, complete, busy]);

  return (
    <div className="stack-lg">
      <section className="panel stack">
        <h2>Device privacy</h2>
        <ul className="disclosure-list">
          <li>
            No account is required. A device identifier links your data. Idle device data expires after 90
            days. Trips expire seven days after the trip date.
          </li>
          <li>
            Deletion revokes access. If cleanup stalls, remaining records may take up to 90 days plus 48
            hours to expire. Expiry alone does not verify erasure. Backups and logs follow separate
            retention policies. Chrome sends Web Speech audio to Google, outside this deletion process.
          </li>
        </ul>
        {mock && (
          <div>
            <p className="pill pill-mock">
              Synthetic session. Push and device deletion are disabled in this mode.
            </p>
          </div>
        )}
        {!receipt && !mock && device && (
          <div>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() =>
                managePush(api, device, true)
                  .then(() => setMessage('Push enabled.'))
                  .catch(() => setMessage('Push unavailable. Use in-app notices.'))
              }
            >
              Enable push
            </button>
          </div>
        )}
      </section>

      {!receipt && !mock && device && (
        <section className="panel panel-danger stack">
          <div>
            <h3>Permanent deletion</h3>
            <p className="muted">
              Revokes this device session and removes saved trips and notices from active storage.
            </p>
          </div>
          <div>
            <button
              type="button"
              className="btn-danger"
              disabled={busy}
              onClick={async () => {
                if (!confirm('Permanently delete this device and its saved trips and notices?')) return;
                setBusy(true);
                try {
                  skipImmediatePoll.current = true;
                  const status = await deleteAndCheck(api, '', async (id) => {
                    await saveReceipt(id);
                    begin(id);
                  });
                  if (status.status === 'complete') {
                    await clearDevice();
                    setStep(8);
                    setComplete(true);
                    setMessage('Device deletion complete.');
                  } else {
                    setStep(status.step ?? 0);
                    setMessage('Deletion in progress · step ' + status.step + ' of 8');
                  }
                } catch {
                  skipImmediatePoll.current = false;
                  setMessage('Deletion not confirmed. Checking the receipt.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Delete device
            </button>
          </div>
        </section>
      )}

      {(receipt || complete || message) && (
        <section className="panel stack">
          {(receipt || complete) && (
            <div className="stack">
              <div className="between">
                <small>Erasure progress</small>
                <small>{complete ? '8 / 8' : `${step} / 8`}</small>
              </div>
              <progress className="step-bar" max={8} value={complete ? 8 : step} />
            </div>
          )}
          <p role="status">{message}</p>
          {complete && (
            <div>
              <button type="button" className="primary" onClick={() => location.replace('/')}>
                Start a new session
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
