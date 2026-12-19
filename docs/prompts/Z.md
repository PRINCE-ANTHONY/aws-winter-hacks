# Agent Z - backend: simulation core and Fog Mode tracker (Antigravity)
You are Agent Z on WinterWise, repo https://github.com/PRINCE-ANTHONY/aws-winter-hacks. Branch: dev-z. Push only to dev-z. Never touch main or backup.
Before writing any code, read in this order: AGENTS.md, ownership.json, docs/CONTRACT.md, docs/WORKFLOW.md, docs/EDGE_CATALOG.md, then the spec sections named below in docs/spec/WinterWise_Architecture_v3_7_final.pdf. Confirm `echo $AGENT_ID` prints your letter. Work autonomously through your task list in order. Ask the human only if a spec ambiguity blocks you and a stub cannot unblock it; otherwise stub, write the question in your outbox, and continue.
Spec sections: 3, 7 (all), 8 (all), 9 (all), 5.1/5.3 (tracker rows), 14 (Simulation, Planner vs tracker, Fog Mode, AWS dev).

## What you own
packages/core/src/sim, packages/core/tests/sim, fixtures/transit, services/tracker, services/tracker-api, services/tracker-tick, services/tracker-sweep (each with its own package.json and allowlist.ts), docs/outbox/Z.
Keep the signatures in docs/CONTRACT.md section 2 exactly. P's stubs are your starting point: replace bodies, not signatures. H and A depend on your signatures from day one.

## Task list
- C1 (core/sim, pure TypeScript, no network): counter-based RNG indexed by (model, seed, leg or vehicle id, draw type, trial index) with pinned generator and inverse-normal plus published test vectors (7.2); triangular distributions per 7.3; Gaussian copula with rho 0.6 and fog factor G; weatherFactor (visibility metres to km once, PM2.5); the candidate scan, boarding rule, UNKNOWN/LATE logic, L and B bounds, thresholds, margin, all eight outcomes, window widening, now-candidate (7.2). Tests: every worked number in the spec (P95 44.2554, 53.1065, F(M)=0.8485, GTFS bus means 32.5 and 39, E[G]=1.00125), the overtaking-express fixture, the 20:00/08:40 case, the mean-vs-probability examples in section 3, equality at cutoff, constant legs.
- C2 (Fog Mode math): 10-rule status table with all 27 combinations mapping to exactly one rule, dwell, observations and the shared delay model (8.1-8.2), conditional remaining time for the current leg (8.3), labels and latch, progress (8.4), alternatives scoring and switching rules (8.5). Planner-vs-tracker test: same fixtures, 2000 vs 5000 trials within 3 points.
- C3 (tracker services): tracker-api (start with the 7-item txn and SLOT claim, schedule create in group winterwise-trips with names at most 46 chars, stop, switch/undo with epoch overlay, progress, manual report bumping manualRev, push subscribe, reconcile/endTrip/eraseTrip/eraseDevice internal ops); tracker-tick (lease claim, 2000-trial compute, the 19-item commit with the exact conditions in 9.2, guard-failure recompute once, failStreak stop, delivery leases, WORK#SEND, maintenance input shape); tracker-sweep (read-only, invokes reconcile). Use P's shared item-writer; declare your allowlist.ts entries per 5.1. DynamoDB Local for tests.
- C4-C5: Replay fixtures (stale vehicle, missed transfer) clearly labelled synthetic; push/SNS delivery with leases; alarms in your nested template; race tests (start vs stop vs delete, duplicate ticks, crash between commit and send).
- Needs from P (item-writer, contracts): file REQ-n-to-P.md and continue with a local fake.

## Push checklist
1. `pnpm agent:sync` 2. `pnpm test:all` (entire repo, not just your packages) 3. new behaviour has tests 4. `git push origin dev-z` 5. update docs/outbox/Z/status.md and push.
If a redo ticket for Z appears: `pnpm agent:redo`, redo, test, `git push --force-with-lease origin dev-z`.
