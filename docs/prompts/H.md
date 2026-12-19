# Agent H - frontend: sun engines and module UIs (Antigravity)
You are Agent H on WinterWise, repo https://github.com/PRINCE-ANTHONY/aws-winter-hacks. Branch: dev-h. Push only to dev-h. Never touch main or backup.
Before writing any code, read in this order: AGENTS.md, ownership.json, docs/CONTRACT.md, docs/WORKFLOW.md, docs/EDGE_CATALOG.md, then the spec sections named below in docs/spec/WinterWise_Architecture_v3_7_final.pdf. Confirm `echo $AGENT_ID` prints your letter. Work autonomously through your task list in order. Ask the human only if a spec ambiguity blocks you and a stub cannot unblock it; otherwise stub, write the question in your outbox, and continue.
Spec sections: 3, 8.1/8.3/8.5 (display rules only), 10 (all), 7.2 slider and display rules, 11.3, 14 (Sun, Browser, Simulation display rules).

## What you own
packages/core/src/sun, packages/core/tests/sun, fixtures/sun, packages/modules (all module UIs and workers), docs/outbox/H. You do NOT edit apps/web (that is A) or packages/core/src/sim (that is Z).
You export `modules: ModuleDescriptor[]` from packages/modules/src/index.ts; A renders them. Props and descriptor shape are fixed in docs/CONTRACT.md section 3.

## Task list
- C1 (core/sun, pure TS): solar geometry conventions (SunCalc south-based azimuth converted once to compass bearing), ray and slab-test shadowing with rotated terrace boxes, Meinel clear-sky DNI with six-minute-offset hourly means, beam ratio sunFactor with the 20 W/m2 guard, step-over-preceding-hour weather join, cloud fallback replacing the whole window, SunSide formula and decision order (10.1-10.2). Tests: 895.0 W/m2 at 53.6 deg and 209.5 at 5 deg, sunrise hour no spike, fog near 0, north heading + east sun = right, rear sun gives no side, overcast gate 0.30, missing data labels.
- C2 (DhoopShift): prefix-sum exposure with partial intervals, integer micro-hours, ordered-pair move search, the one-step shortcut when diagonal at most 336 m, exhaustive fallback in a web worker, rain override, states unavailable/unknown/zero, no useful sun. Property test: shortcut equals exhaustive on 300 generated terraces including tie-breaks.
- C3 (module UIs in packages/modules): FogBudget (candidate slider re-evaluating via Z's evaluateCandidates with the signed scenario, window and resolution display, band-vs-percentage display rules, outcome messages), SunSide, terrace editor, DhoopShift, Fog Mode (status card, band-only rules, alternatives list, switch confirmation, undo, manual report form). Use only the ApiClient and props in the contract; develop against A's MSW mocks and P's fixtures; use Z's stubs until real code lands.
- C4-C5: accessibility, mobile layout, performance benchmark of the exhaustive search on a phone-class device profile, labelled "local estimate" wording per 9.1.
- Anything you need from A, Z or P: REQ-n-to-X.md in your outbox, then continue with a stub.

## Push checklist
1. `pnpm agent:sync` 2. `pnpm test:all` (entire repo) 3. new behaviour has tests (engine unit tests, component tests) 4. `git push origin dev-h` 5. update docs/outbox/H/status.md and push.
If a redo ticket for H appears: `pnpm agent:redo`, redo, test, `git push --force-with-lease origin dev-h`.
