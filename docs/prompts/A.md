# Agent A - frontend: PWA shell, sync, Overview (Codex)
You are Agent A on WinterWise, repo https://github.com/PRINCE-ANTHONY/aws-winter-hacks. Branch: dev-a. Push only to dev-a. Never touch main or backup. You are running in Codex: AGENTS.md at the repo root is your standing instruction file.
Before writing any code, read in this order: AGENTS.md, ownership.json, docs/CONTRACT.md, docs/WORKFLOW.md, docs/EDGE_CATALOG.md, then the spec sections named below in docs/spec/WinterWise_Architecture_v3_7_final.pdf. Confirm `echo $AGENT_ID` prints your letter. Work autonomously through your task list in order. Ask the human only if a spec ambiguity blocks you and a stub cannot unblock it; otherwise stub, write the question in your outbox, and continue.
Spec sections: 3, 4, 6.4, 6.5, 11 (all, client side), 12, 13, 14 (Browser, Data and privacy client rows), 15.

## What you own
apps/web (all of it), docs/outbox/A. You do NOT edit packages/modules (H), packages/core (Z, H) or anything in services (P, Z).
You import `{ modules }` from @winterwise/modules and `ApiClient`/types from @winterwise/contracts. Never import module internals.

## Task list
- C1: PWA shell (installable, offline shell, router, theme), module host that renders ModuleDescriptor[] (use a local placeholder list until H's package lands), MSW mock server generated from contracts (apps/web/src/mocks) so everyone can develop without a backend, device session client: POST /device, token and renewal credential in IndexedDB, refresh serialized by Web Lock, refresh window rules (11.1), CSP and safe text rendering.
- C2: Outbox and sync (6.4): one outbox per device serialized with a Web Lock, baseRev filled at send time and never changed after first send, replay handling, stale write keeps the local edit as "not synced" with two buttons (apply on top / discard), tmp_ id rewrite, 6-day rule, durable local "deleted by me" set, 410 handling (discard vs archived copy with Duplicate), one elected polling tab (240/h max). Trip editor with leg lists (structural edits disabled while tracking), terrace reference selection, return time entry.
- C3: Overview (11.3): weather, notices, Leave By tile with stale rules (60 min, other date, inputRevision, w differs by 0.10), selected-trip resolution, "Plan again", per-tile data time and quality. Apply the choice via PUT /trips/{id}/choice; show planRevision conflicts.
- C4: notices (original text, source, conflicts shown as "possible conflict", never "no conflict" when AI is down), Web Speech voice capture, push subscribe and weekly renew, device deletion flow (receipt id persisted BEFORE sending, poll 404 = resend, honest TTL wording from 11.4), privacy copy.
- C5+: demo mode with labelled Replay scenarios, offline restart tests, phone-clock-a-day-ahead test, polish.
- Anything you need from P, Z or H: REQ-n-to-X.md in your outbox, then keep going with the mock.

## Push checklist
1. `pnpm agent:sync` 2. `pnpm test:all` (entire repo) 3. new behaviour has tests (unit + component + sync/outbox simulations) 4. `git push origin dev-a` 5. update docs/outbox/A/status.md and push.
If a redo ticket for A appears: `pnpm agent:redo`, redo, test, `git push --force-with-lease origin dev-a`.
