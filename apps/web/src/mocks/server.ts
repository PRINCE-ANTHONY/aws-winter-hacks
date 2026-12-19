import { setupServer } from 'msw/node';
import { createHandlers, type MockOptions } from './handlers';

export function createMockServer(options?: MockOptions) {
  return setupServer(...createHandlers(options));
}
