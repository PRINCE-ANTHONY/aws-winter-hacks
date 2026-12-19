import type { HourlyWeather, Plan, Terrace, Trip, WeatherSnapshot } from './domain';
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
  /** Optional preceding-hour UTC series for SunSide & DhoopShift (H REQ-1, CONTRACT_VERSION 1.2.0). */
  hourly?: HourlyWeather[];
  /** Optional cached terrace list from overview to avoid an extra GET /v1/terrace round-trip. */
  terraces?: Terrace[];
  api: ApiClient;
  now: () => number;
}

export interface ModuleDescriptor {
  id: 'fogbudget' | 'sunside' | 'dhoopshift' | 'fogmode';
  title: string;
  icon: string;
  Component: ModuleComponent<ModuleProps>;
}

