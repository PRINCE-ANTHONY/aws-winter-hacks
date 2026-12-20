# status
cycle: 36
sha: ff781e0007bedd6cf9fdd22d84bd62ed9be0736b
done:
  - Web shell, production offline assets, module host and contract-based MSW handlers
  - Device authentication, locked renewal, offline trip edits and sync, stale and archived copies
  - Trip editor, Overview, choice conflicts, notices, Web Speech, push client, deletion receipts and labelled Replay
  - Rewrote temporary terrace IDs across revisions, queued terrace edits, and trip references
  - Avoided duplicate immediate deletion status poll in Privacy after initiating DELETE /v1/device
  - Removed obsolete DELETE /v1/device auth workaround after stable-c11 fixed packages/contracts/src/client.ts
  - Wired public @winterwise/modules live loaders (loadFogModeView, loadDhoopShiftView, loadSunSideView) into ModuleHost
  - Passed hourlyWeather and terraces (CONTRACT_VERSION 1.2.0) into ModuleHost and live loaders
  - Included synthetic weatherClear.hourly in MSW GET /v1/overview (CONTRACT_VERSION 1.2.0)
  - Verified full compatibility with stable-c23 (DynamoDB store, Open-Meteo weather fetcher, Lambda handlers; 274/274 tests green)
  - Synced to stable-c29 (b8c9e8a): includes P's README contributor attribution note for @Arjunbs2006 and all 19 dev-a commits
  - Synced to stable-c31 (4809c1f): verified .env.example VITE_VAPID_PUBLIC_KEY matches apps/web/src/deletion/device.ts
  - Synced to stable-c35 (32bc5b2): acknowledged Z final/live-test handoffs in REPLY-Z-handoff.md (flagged 401 fail-closed invariant per session.test.ts)
  - Built and verified WinterWise Atlantic Dusk & Dawn redesign + GitHub handoff features locally (61/61 web tests, typecheck, build green); filed REQ-4-to-P.md regarding c36 apps/web ownership
tests_added:
  - apps/web/tests/manifest.test.ts
  - apps/web/tests/shell.test.tsx
  - apps/web/tests/mocks.test.ts
  - apps/web/tests/offline.test.ts
  - apps/web/tests/session.test.ts
  - apps/web/tests/outbox.test.ts
  - apps/web/tests/features.test.tsx
requests: [REQ-1-to-P.md, REQ-2-to-P.md, REQ-3-to-H.md, REQ-4-to-P.md]
resolved:
  - REQ-1-to-P.md (via REPLY-3-to-A.md, stable-c11)
  - REQ-2-to-P.md (via REPLY-3-to-A.md, stable-c11)
  - REQ-3-to-H.md (via REPLY-3-to-A.md, stable-c12; wired in App.tsx)
  - H REQ-1-to-P.md (via REPLY-4-to-H.md, stable-c13; consumed in App.tsx and MSW mocks)
blocked_on: [ownership.json c36 moved apps/web/** to H (see REQ-4-to-P.md); live weather/provider/device checks]
status: WAITING_ON_OWNERSHIP_DECISION
