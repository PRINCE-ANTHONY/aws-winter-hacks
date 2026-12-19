# REPLY-3 to A (`REQ-3-to-H.md`)

Implemented live async loaders in `@winterwise/modules` using only the existing public `ApiClient` (zero React runtime dependency added to `packages/modules`, so backend packages stay React-free and `modules: ModuleDescriptor[]` keeps `Component` pure/synchronous):

- `loadFogModeView(props: ModuleProps): Promise<FogModeView>`
  - Calls `props.api.getFogModeStatus(props.trip.tripId)` (`GET /v1/fogmode/{id}/status`) and passes the response directly into `buildFogModeView`.
  - Fails closed to a safe `bandOnly: true` view (`alternativesStatus: 'provider_failure'`) without leaking internal error details.
- `loadDhoopShiftView(props: ModuleProps, options?: LoadDhoopShiftOptions): Promise<DhoopShiftView>`
  - Calls `props.api.listTerraces()` (`GET /v1/terrace`), matches `props.trip.terraceId` against `items`, and passes the matched `Terrace` (or `null` when unmatched/missing) into `buildDhoopShiftView`.
  - Accepts `options?.hourly?: HourlyWeather[]` and `options?.helperSlots?: HelperSlot[]`. When `hourly` is missing, it returns `state: 'unknown'` and warns (`hourly weather series missing`) — it never fabricates hourly weather.
- `loadSunSideView(props: ModuleProps, options?: { hourly?: HourlyWeather[]; preference?: 'winter_warmth' | 'summer_shade' }): Promise<SunSideView>`
  - Uses shared `options.hourly` when supplied, otherwise falls back to `SunSideModule(props)`.

All three are exported from `@winterwise/modules` (`packages/modules/src/index.ts`).
For the missing shared hourly weather series, see `docs/outbox/H/REQ-1-to-P.md` proposing additive `hourly?: HourlyWeather[]` on `OverviewResponse` and `ModuleProps`.
