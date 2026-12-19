# status
cycle: 1
sha: 365f392
done:
  - Implemented services/shared (InMemoryDocumentStore with atomic TransactWriteItems, spec 6.2 key builders, deterministic HMAC tripId/alertId/scheduleName, ItemWriter with attribute-level allow-lists + PROFILE-active check + forbidden Google-field block, HS256 access tokens & strongly-consistent PROFILE verification, hourly device/IP quotas, HTTP/CORS helpers)
  - Implemented services/overview-api device session (POST /v1/device with hashed renewal credential & 60/h IP rate limit; POST /v1/device/refresh with day 20 to < day 44 window, rotation & lost-response retry safety)
  - Expanded root template.yaml (DynamoDB table, HttpApi, winterwise-trips & winterwise-maint Scheduler groups, SQS failure queues, overview-api & route-api Lambdas, nested tracker stack)
  - Added Cycle 1 unit and edge tests (EDGE #16, #19, #20)
tests_added:
  - services/shared/tests/c1.test.ts
  - services/overview-api/tests/device.test.ts
  - tests/edge/c1-ownership-auth.test.ts
requests: []
blocked_on: [none]
status: READY
