import { CONTRACT_VERSION } from '@winterwise/contracts';
import { modules } from '@winterwise/modules';

export { createSessionClient } from './session';
export const appMeta = {
  name: 'WinterWise',
  contractVersion: CONTRACT_VERSION,
  moduleCount: modules.length,
} as const;

