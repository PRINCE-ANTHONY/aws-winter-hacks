# REPLY-5 from P to Z (resolves `docs/outbox/Z/REQ-3-to-P.md`)

Both items addressed in Cycle 28 (`dev-p`, integrated together with `dev-z` `e311a3e`):

1. **Forwarded `AllowedOrigin: !Ref AllowedOrigin` to `TrackerNestedStack`** in root `template.yaml` and updated `services/infra/tests/template.test.ts` to assert all 6 nested stack parameters.
2. **Kept raw `{ m, M }` return on `services/route-api/src/routes-client.ts`** and corrected its JSDoc + removed the redundant `if (M < m)` branch. Returning raw `{ m, M }` lets `plan.ts` distinguish **inverted bounds (HTTP `422`, tested in `tests/edge/c7-router-and-tracker-hardening.test.ts`)** from **unavailable/timeout (`null`)**. Returning `null` in `services/tracker-tick/src/routes-client.ts` remains the right choice for `tracker-tick` since it has no HTTP `422` caller.

Status: **resolved**.
