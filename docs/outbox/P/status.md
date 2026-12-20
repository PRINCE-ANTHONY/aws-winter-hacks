# status
cycle: 28
sha: pending-push
done:
  - Integrated ALL FOUR agents (P, H, Z, A) cleanly on origin/backup (CONTRACT_VERSION 1.2.0)
  - Closed Z REQ-3 / Issue #1: tightened tests/integration/c6-full-backend.test.ts to assert strict devicePk TRACKSTATE (and null at tripPk) + 422 on outbound structural edit while tracking
  - Added tests/edge/c20-edge-catalog-matrix.test.ts covering EDGE #11, #15, #17
  - Added Live Integration Status table to README.md (converted from UTF-16LE to clean UTF-8 LF)
  - Added zero-dep production DynamoDbDocumentStore adapter (services/shared) + fetchOpenMeteoWeather (services/overview-api)
  - Added ephemeral Google Routes v2 OPTIMISTIC/PESSIMISTIC fetcher (services/route-api/src/routes-client.ts, FieldMask routes.duration only) + env-validated Lambda factories (services/{overview-api,route-api}/src/lambda.ts)
  - Added tests/integration/c25-client-to-routers.test.ts verifying createApiClient directly against overview-api + route-api + tracker-api handleTrackerEvent HTTP v2 routers (zero MSW mocks)
  - Integrated Z's c26+c27 (2be46b2) in stable-c26 (73181cb): tracker-{api,tick,sweep} Lambda factories, ephemeral Google Routes v2 client, hardened handler.ts, and zero-dep AWS SDK structural adapters (15 new unit tests); workspace pnpm typecheck 14/14 green
  - Fulfilled Z REQ-3-to-P (REPLY-5-to-Z.md): forwarded AllowedOrigin: !Ref AllowedOrigin to TrackerNestedStack in root template.yaml (+ template.test.ts 6-param assertion) and clarified routes-client.ts JSDoc/branch (raw { m, M } so plan.ts returns 422)
  - Updated README.md Live Integration Status table for stable-c28
  - Every single REQ across all four outboxes is resolved (0 open REQs, 0 redo tickets)
tests_added:
  - tests/integration/c6-full-backend.test.ts (strict devicePk + 422 assertion)
  - tests/edge/c20-edge-catalog-matrix.test.ts (3 cross-service edge-catalog matrix tests)
  - services/shared/tests/dynamodb-store.test.ts (4 tests)
  - services/overview-api/tests/weather.test.ts (2 tests)
  - services/overview-api/tests/lambda.test.ts (2 tests)
  - services/route-api/tests/routes-client.test.ts (3 tests)
  - tests/integration/c25-client-to-routers.test.ts (full-stack zero-mock HTTP v2 router test)
requests: []
resolved:
  - Z/REQ-1-to-P.md
  - Z/REQ-2-to-P.md
  - A/REQ-1-to-P.md
  - A/REQ-2-to-P.md
  - A/REQ-3-to-H.md
  - H/REQ-1-to-P.md
  - P/REQ-3-to-Z.md (Issue #1)
  - Z/REQ-3-to-P.md (via REPLY-5-to-Z.md, stable-c28)
blocked_on: [none]
status: READY
