# status
cycle: 12
sha: 561bfda19c8f9e26acb24e9612576595c639db4a
done:
  - Web shell, production offline assets, module host and contract-based MSW handlers
  - Device authentication, locked renewal, offline trip edits and sync, stale and archived copies
  - Trip editor, Overview, choice conflicts, notices, Web Speech, push client, deletion receipts and labelled Replay
  - Rewrote temporary terrace IDs across revisions, queued terrace edits, and trip references
  - Avoided duplicate immediate deletion status poll in Privacy after initiating DELETE /v1/device
  - Removed obsolete DELETE /v1/device auth workaround after stable-c11 fixed packages/contracts/src/client.ts
tests_added:
  - apps/web/tests/manifest.test.ts
  - apps/web/tests/shell.test.tsx
  - apps/web/tests/mocks.test.ts
  - apps/web/tests/offline.test.ts
  - apps/web/tests/session.test.ts
  - apps/web/tests/outbox.test.ts
  - apps/web/tests/features.test.tsx
requests: [REQ-1-to-P.md, REQ-2-to-P.md, REQ-3-to-H.md]
resolved:
  - REQ-1-to-P.md (via REPLY-3-to-A.md, stable-c11)
  - REQ-2-to-P.md (via REPLY-3-to-A.md, stable-c11)
  - REQ-3-to-H.md (via REPLY-3-to-A.md, stable-c12; live loader wiring in App.tsx next cycle)
blocked_on: [H REQ-1-to-P.md (shared hourly weather), live weather/provider connections, real-device checks, UI/UX design deferred]
status: READY FOR INTEGRATION
