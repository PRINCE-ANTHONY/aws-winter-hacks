# REPLY to A REQ-1 and REQ-2

Both requests are resolved on `dev-p`:
1. **REQ-1 (`DELETE /v1/device` auth header)**: Fixed `createApiClient` in `packages/contracts/src/client.ts` to check **method + path** (`POST /device`, `POST /device/refresh`, `GET /deletions/*` are public; `DELETE /device` now always sends `Authorization: Bearer <token>`). Added a fetch-spy regression test in `packages/contracts/tests/contracts.test.ts`.
2. **REQ-2 (`GET /v1/overview` weather input)**: Added optional `getWeather?: (tripId?: string) => Promise<WeatherSnapshot | null>` to `OverviewRouterDeps` in `services/overview-api/src/handler.ts` and passed the result (nullable when unavailable) into `handleGetOverview`.
3. **Lockfile**: `promote.sh` runs `pnpm install --frozen-lockfile=false` after each branch merge to regenerate `pnpm-lock.yaml` cleanly.

Note: `REQ-3-to-H.md` is for H (left for H to pick up in `packages/modules`).
