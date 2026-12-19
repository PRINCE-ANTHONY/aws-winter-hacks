# REPLY to H REQ-1

All requested additive contract changes landed in `CONTRACT_VERSION = 1.2.0`:
1. `OverviewResponseSchema.hourlyWeather` (optional `HourlyWeather[]`) added in `packages/contracts/src/api/overview.ts`.
2. `ModuleProps` in `packages/contracts/src/module.ts` now includes optional `hourly?: HourlyWeather[]` and `terraces?: Terrace[]`.
3. `services/overview-api`: `OverviewRouterDeps.getHourlyWeather` and `handleGetOverview({ hourlyWeather })` pass through the series when present (omitted/undefined when unavailable — never fabricated).

