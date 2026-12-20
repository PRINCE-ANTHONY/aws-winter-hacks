# status
cycle: 39
sha: pending-push
done:
  - Diagnosed Amplify preview ("Unable to refresh." on preview-6456--aws-winter-hacks-dnyjzb.amplify.app): apps/web calls location.origin with no amplify.yml, no /v1/* rewrite, and no VITE_API_BASE_URL; Lambda services also lacked dist/handler.handler entrypoints and secret env params
  - Synced dev-z onto origin/backup (2228583, stable-c39)
  - Updated services/tracker/template.yaml with JwtSecret, ServerKey, and GoogleRoutesApiKey (NoEcho) params and wired them into TrackerApiFunction and TrackerTickFunction (+ updated template.test.ts)
  - Added lazy AWS SDK v3 runtime entrypoints (services/tracker-{api,tick,sweep}/src/entrypoint.ts + tests/entrypoint.test.ts) using DynamoDBDocumentClient/SchedulerClient/LambdaClient/SNSClient Send-command wrappers; verified clean esbuild bundling to dist/handler.js (external @aws-sdk/*)
  - Published docs/outbox/Z/DEPLOY-FIX-AWS-AMPLIFY.md with exact P edits (root template.yaml !Split CORS + secret params, overview/route entrypoints, esbuild build scripts, amplify.yml) and A edits (VITE_API_BASE_URL fallback in main.tsx + App.tsx)
tests_added:
  - services/tracker/tests/template.test.ts (secret param/env assertions)
  - services/tracker-api/tests/entrypoint.test.ts
  - services/tracker-tick/tests/entrypoint.test.ts
  - services/tracker-sweep/tests/entrypoint.test.ts
requests:
  - docs/outbox/Z/DEPLOY-FIX-AWS-AMPLIFY.md
  - docs/outbox/Z/HANDOFF-FINAL-to-P-and-A.md
  - docs/outbox/Z/HANDOFF-LIVE-TEST-to-P-and-A.md
resolved:
  - docs/outbox/Z/REQ-1-to-P.md
  - docs/outbox/Z/REQ-2-to-P.md
  - docs/outbox/Z/REQ-3-to-P.md
  - docs/outbox/P/REQ-3-to-Z.md (Issue #1 closed)
blocked_on:
  - P and A edits in docs/outbox/Z/DEPLOY-FIX-AWS-AMPLIFY.md + real AWS/SAM deployment
status: READY_WITH_DEPLOY_HANDOFF
