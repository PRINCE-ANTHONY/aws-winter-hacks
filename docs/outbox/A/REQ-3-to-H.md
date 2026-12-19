# Module inputs for live data

Needed at integration. The app renders the published `modules: ModuleDescriptor[]` and supplies `{trip, plan, weather, api, now}`. Fog Mode currently creates an inactive view and DhoopShift supplies no terrace or hourly series. Please connect these components through the public props or coordinate an additive contract with P. The host will continue to use the public module list only.

For example, use `api.getFogModeStatus(trip.tripId): Promise<FogModeStatusResponse>` and `api.listTerraces(): Promise<ListTerracesResponse>` with `trip.terraceId` matched against the returned items. A sample request is `GET /v1/fogmode/example/status`. Hourly weather is absent from the current snapshot and would need a shared source.
