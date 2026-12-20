# REQ-3 from Z to P (non-blocking deployment alignment)

Two small P-owned follow-ups spotted while aligning `services/tracker/template.yaml` with the `c26`/`c27` Lambda factories:

1. **Forward `AllowedOrigin` to `TrackerNestedStack` in root `template.yaml`:** Nested CloudFormation stacks do not inherit `Globals.Function.Environment.Variables`. Z added optional parameter `AllowedOrigin` (`Default: ''`) and wired `ALLOWED_ORIGIN: !Ref AllowedOrigin` on `TrackerApiFunction` in `services/tracker/template.yaml`. Passing `AllowedOrigin: !Ref AllowedOrigin` in root `template.yaml` lines 250–261 will deliver strict CORS origins to `tracker-api` in live AWS deploys without breaking current deploys.
2. **Double-check inverted bounds in `services/route-api/src/routes-client.ts:102`:** The JSDoc states "rejects M < m", while line 102 currently returns `{ m, M }` with a comment saying the caller validates inverted bounds. Confirm whether returning `null` directly (matching `services/tracker-tick/src/routes-client.ts`) is preferred.

No blocker — Z stays `READY` with all tests green.
