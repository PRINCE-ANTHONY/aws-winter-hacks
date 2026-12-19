import type { Plan, Trip, WeatherSnapshot } from './domain';
import type { ApiClient } from './client';

/**
 * Lightweight component type matching React.ComponentType<ModuleProps>
 * without forcing a React runtime dependency on backend packages.
 */
export type ModuleComponent<P> = (props: P) => unknown;

export interface ModuleProps {
  trip: Trip;
  plan?: Plan;
  weather: WeatherSnapshot;
  api: ApiClient;
  now: () => number;
}

export interface ModuleDescriptor {
  id: 'fogbudget' | 'sunside' | 'dhoopshift' | 'fogmode';
  title: string;
  icon: string;
  Component: ModuleComponent<ModuleProps>;
}

