import { createRoot } from 'react-dom/client';
import { createSessionClient } from './session';
import { App } from './shell/App';

const root = createRoot(document.getElementById('root')!);
async function start() {
  const baseUrl = location.origin;
  if (import.meta.env.DEV && import.meta.env.MODE === 'mock') {
    const { mockClient } = await import('./mocks/browser');
    root.render(<App api={await mockClient(baseUrl)} mock />);
    return;
  }
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      document.getElementById('offline-warning')?.removeAttribute('hidden');
    });
  }
  root.render(
    <>
      <p id="offline-warning" hidden>
        Offline installation failed.
      </p>
      <App api={createSessionClient({ baseUrl })} />
    </>,
  );
}
void start().catch(() => root.render(<p role="alert">Unable to start WinterWise. Reload to retry.</p>));
