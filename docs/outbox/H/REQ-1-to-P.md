# REQ-1 to P: Additive `hourly?: HourlyWeather[]` on `OverviewResponse` / `ModuleProps`

- **From:** H
- **To:** P
- **Needed by:** next contract minor bump (`1.2.0`, additive — non-breaking)
- **Context:** Per A's `docs/outbox/A/REQ-3-to-H.md`, `WeatherSnapshot` carries point-in-time weather only, while `sunFactorSeries`, `SunSide`, and `DhoopShift` require preceding-hour UTC intervals (`HourlyWeather[]`, spec §10.1 & §10.3). Neither A nor H should fabricate hourly radiation/cloud/precip data.

## Proposed additive changes
1. `packages/contracts/src/api/overview.ts`:
   ```ts
   // In OverviewResponseSchema:
   hourlyWeather: z.array(HourlyWeatherSchema).optional(),
   ```
2. `packages/contracts/src/module.ts`:
   ```ts
   // In ModuleProps:
   hourly?: HourlyWeather[];
   ```
   (And optionally `terraces?: Terrace[]` if A wants to pass `overview.terraces` directly without an extra `GET /v1/terrace` round-trip.)

## Example payload (Open-Meteo preceding-hour UTC intervals, no Google data)
```json
[
  {
    "timeMs": 1797730200000,
    "dniWm2": 480,
    "cloudCoverPct": 10,
    "visibilityMetres": 10000,
    "precipProbPct": 0
  }
]
```
Until this ships, `packages/modules` exposes `loadDhoopShiftView(props, { hourly })` and `loadSunSideView(props, { hourly })` and returns explicit `state: 'unknown'` when hourly weather is absent.
