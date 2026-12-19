import { setupWorker } from 'msw/browser';
import { createApiClient } from '@winterwise/contracts';
import { createHandlers } from './handlers';

export async function mockClient(baseUrl: string) {
  const worker = setupWorker(...createHandlers({ baseUrl }));
  await worker.start({ quiet: true, onUnhandledRequest: 'bypass' });
  // Never mix temporary development credentials with real device records.
  const session = await createApiClient({ baseUrl }).createDevice();
  return {
    ...createApiClient({ baseUrl, getToken: () => session.accessToken }),
    createDevice: async () => session,
  };
}
