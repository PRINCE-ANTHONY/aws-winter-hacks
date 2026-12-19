import { CONTRACT_VERSION } from '@winterwise/contracts';
import { modules } from '@winterwise/modules';

// Cycle 0 skeleton (owner: A). Replace with PWA shell, MSW mocks and Overview in C1-C3.
export const appMeta = {
  name: 'WinterWise',
  contractVersion: CONTRACT_VERSION,
  moduleCount: modules.length,
} as const;

