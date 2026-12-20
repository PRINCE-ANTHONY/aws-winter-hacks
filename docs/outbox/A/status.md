# status
cycle: 37
sha: 30b8db8f1886c652eba88ca756fb712f558c6ad4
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
  - Shipped WinterWise Atlantic Dusk & Dawn redesign + GitHub handoff features on dev-a (30b8db8): Night/Auto/Day Canvas 2D hero, Make a wish, Clear snow, importance-sorted notices, 401 poll stop, FogBudget 50/80/95 ladder, SunSide diagram, DhoopShift card, Fog Mode band chip, TripEditor maxLength clamps (61/61 web tests, full pnpm test:all green)
tests_added:
  - apps/web/tests/manifest.test.ts
  - apps/web/tests/shell.test.tsx
  - apps/web/tests/mocks.test.ts
  - apps/web/tests/offline.test.ts
  - apps/web/tests/session.test.ts
  - apps/web/tests/outbox.test.ts
  - apps/web/tests/features.test.tsx
  - apps/web/tests/atlantic.test.tsx
requests: [REQ-1-to-P.md, REQ-2-to-P.md, REQ-3-to-H.md, REQ-4-to-P.md]
resolved:
  - REQ-1-to-P.md (via REPLY-3-to-A.md, stable-c11)
  - REQ-2-to-P.md (via REPLY-3-to-A.md, stable-c11)
  - REQ-3-to-H.md (via REPLY-3-to-A.md, stable-c12; wired in App.tsx)
  - H REQ-1-to-P.md (via REPLY-4-to-H.md, stable-c13; consumed in App.tsx and MSW mocks)
  - REQ-4-to-P.md (via REPLY-6-to-A.md, stable-c37; apps/web/** restored to A)
blocked_on: [live Chrome visual screenshots (remote debugging off), live weather/provider connections, real-device checks, deployed E2E verification]
status: READY FOR INTEGRATION
