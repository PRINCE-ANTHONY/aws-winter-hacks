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
          setComplete(true);
          setMessage('Device deletion complete.');
          return;
        }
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
    <section>
      <h2>Device privacy</h2>
      <p>
        No account is required. A device identifier links your data. Idle device data expires after 90 days.
        Trips expire seven days after the trip date.
      </p>
      <p>
        Deletion revokes access. If cleanup stalls, remaining records may take up to 90 days plus 48 hours to
        expire. Expiry alone does not verify erasure. Backups and logs follow separate retention policies.
        Chrome sends Web Speech audio to Google, outside this deletion process.
      </p>
      {mock && <p>Synthetic session. Push and device deletion are disabled in this mode.</p>}
      {!receipt && !mock && device && (
        <>
          <button
            disabled={busy}
            onClick={() =>
              managePush(api, device, true)
                .then(() => setMessage('Push enabled.'))
                .catch(() => setMessage('Push unavailable. Use in-app notices.'))
            }
          >
            Enable push
          </button>
          <button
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
                  setComplete(true);
                  setMessage('Device deletion complete.');
                } else {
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
        </>
      )}
      <p role="status">{message}</p>
      {complete && <button onClick={() => location.replace('/')}>Start a new session</button>}
    </section>
  );
}
