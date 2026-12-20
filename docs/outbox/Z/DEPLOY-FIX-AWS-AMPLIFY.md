# AWS + Amplify Deployment Fix (from live debug of `preview-6456--aws-winter-hacks-dnyjzb.amplify.app`)

## Root cause of `"Unable to refresh."` on Amplify Hosting
`apps/web/src/main.tsx` calls `const baseUrl = location.origin;`. Amplify Hosting only serves static `apps/web/dist` files — there is no `amplify.yml`, no `/v1/*` API rewrite rule, and no `VITE_API_BASE_URL` env var. Every `/v1/device` and `/v1/overview` call hits Amplify itself and fails.

Also, uploading `.env` backend secrets (`JWT_SECRET`, `SERVER_KEY`, `GOOGLE_ROUTES_API_KEY`, `TABLE_NAME`, etc.) to Amplify Hosting has zero effect because Vite only exposes `VITE_*` variables (`VITE_VAPID_PUBLIC_KEY` is the only one read by `apps/web`). Remove backend secrets from Amplify Hosting.

## Already fixed on `dev-z` (Z-owned paths)
1. `services/tracker/template.yaml`: added `JwtSecret` (`NoEcho: true`), `ServerKey` (`NoEcho: true`), and `GoogleRoutesApiKey` (`NoEcho: true`, default `''`) params and wired `JWT_SECRET`/`SERVER_KEY` into `TrackerApiFunction` and `SERVER_KEY`/`GOOGLE_ROUTES_API_KEY` into `TrackerTickFunction`.
2. `services/tracker-{api,tick,sweep}/src/entrypoint.ts` + tests: lazy AWS SDK v3 runtime adapters (using `DynamoDBDocumentClient` `GetCommand`/`QueryCommand`/`TransactWriteCommand`, `SchedulerClient`, `LambdaClient`, `SNSClient`) exporting `handler` matching `Handler: dist/handler.handler`. Verified bundling cleanly via `esbuild` (`--platform=node --format=esm --bundle --external:@aws-sdk/*`):
   - `tracker-api`: 255 KB (`typeof handler === 'function'`)
   - `tracker-tick`: 262 KB (`typeof handler === 'function'`)
   - `tracker-sweep`: 18 KB (`typeof handler === 'function'`)

## Remaining edits for P (`template.yaml`, `amplify.yml`, `services/{overview-api,route-api}`)
1. **Root `template.yaml`:**
   - Change `AllowOrigins: [!Ref AllowedOrigin]` → `AllowOrigins: !Split [',', !Ref AllowedOrigin]` so comma-separated origins work identically in API Gateway and Lambda.
   - Add `JwtSecret` (`NoEcho: true`), `ServerKey` (`NoEcho: true`), and `GoogleRoutesApiKey` (`NoEcho: true`, default `''`) params.
   - Pass `JWT_SECRET: !Ref JwtSecret` to `OverviewApiFunction` and `RouteApiFunction`; `GOOGLE_ROUTES_API_KEY: !Ref GoogleRoutesApiKey` to `RouteApiFunction`; and forward all three to `TrackerNestedStack`.
2. **`services/{overview-api,route-api}/src/entrypoint.ts`:**
   - Mirror `services/tracker-api/src/entrypoint.ts` to instantiate `DynamoDBDocumentClient` + `DynamoDbDocumentStore` and pass into `createOverviewLambdaHandler` / `createRouteLambdaHandler`, exporting `export async function handler(event)`.
3. **Root `package.json` + service `build` scripts:**
   - Add `esbuild` to root `devDependencies` and a build script bundling `src/entrypoint.ts` → `dist/handler.js` (`--bundle --platform=node --target=node22 --format=esm --external:@aws-sdk/*`) for all 5 Lambda services.
   - Note: `services/tracker-api`, `tracker-tick`, and `tracker-sweep` require `package.json` `"type": "module"` (already set) in the Lambda zip or `.mjs` extension.
4. **Root `amplify.yml`:**
   ```yaml
   version: 1
   frontend:
     phases:
       preBuild:
         commands:
           - corepack enable
           - pnpm install --frozen-lockfile
       build:
         commands:
           - pnpm --filter @winterwise/web build
     artifacts:
       baseDirectory: apps/web/dist
       files:
         - '**/*'
     cache:
       paths:
         - node_modules/**/*
   customHeaders:
     - pattern: '/sw.js'
       headers:
         - key: Cache-Control
           value: no-cache
   ```
   In **Amplify Console → Hosting → Rewrites and redirects** (placed *above* the SPA rule):
   - Source: `/v1/<*>` → Target: `<HttpApiUrl>/v1/<*>` → Type: `200 (Rewrite)`

## Remaining edit for A (`apps/web`)
1. Support optional `VITE_API_BASE_URL` (falling back to `location.origin` when unset so same-origin rewrites and `dev:mock` stay unchanged):
   - `apps/web/src/main.tsx`:
     ```ts
     const baseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '') || location.origin;
     ```
   - `apps/web/src/shell/App.tsx` (line reading session): use that same `baseUrl` instead of hardcoded `location.origin` when calling `readSession(...)`.
