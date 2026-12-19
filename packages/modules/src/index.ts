import type { ModuleDescriptor } from '@winterwise/contracts';
import { FogBudgetModule } from './fogbudget';
import { SunSideModule } from './sunside';
import { DhoopShiftModule } from './dhoopshift';
import { FogModeModule } from './fogmode';

export * from './shared';
export * from './fogbudget';
export * from './sunside';
export * from './terrace';
export * from './dhoopshift';
export * from './fogmode';

export const modules: ModuleDescriptor[] = [
  { id: 'fogbudget', title: 'FogBudget', icon: 'clock', Component: FogBudgetModule },
  { id: 'sunside', title: 'SunSide', icon: 'sun', Component: SunSideModule },
  { id: 'dhoopshift', title: 'DhoopShift', icon: 'shirt', Component: DhoopShiftModule },
  { id: 'fogmode', title: 'Fog Mode', icon: 'radar', Component: FogModeModule },
];
