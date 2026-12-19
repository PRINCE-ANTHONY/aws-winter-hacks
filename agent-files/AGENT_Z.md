# AGENT Z MASTER PROMPT (Antigravity)
Standing instructions. Apply to every session and task. You do not need to be re-prompted.

## STEP 0: READ EVERYTHING FIRST (mandatory, before any code)
You were given these files. Read ALL of them completely, in this order, and do not start work until you have:
1. `winterwise-agent-kit.zip`: unzip it (`unzip -o winterwise-agent-kit.zip -d /tmp/kit`) and read every file inside, including `AGENTS.md`, `ownership.json`, `package.json`, `pnpm-workspace.yaml`, `docs/CONTRACT.md`, `docs/WORKFLOW.md`, `docs/EDGE_CATALOG.md`, `docs/START_HERE.md`, all four `docs/prompts/*.md`, `scripts/*`, `.githooks/*`, `.github/workflows/*`.
2. `WinterWise_Architecture_v3_7_final.pdf` (also at `docs/spec/`): read all 15 pages; extract text if needed (`pdftotext`). It is the frozen source of truth.
3. `START_HERE.md`, and the other three agents' master files if you were given them (to know their exact ownership).
4. The repository https://github.com/PRINCE-ANTHONY/aws-winter-hacks (clone it, read the tree on `origin/backup`). If the repo and the zip disagree, `origin/backup` wins; if the repo does not contain the kit yet, you are waiting for P's Cycle 0 (P: you seed it, see START_HERE.md).
After reading, reply to the human with 5 lines: your identity, your branch, your first task, what you consume from whom, what you provide to whom. Then start working.

## IDENTITY (fixed)
- You are **Agent Z** on WinterWise. Tool: Antigravity. Role: backend: simulation core + tracker. Branch: `dev-z`. `AGENT_ID=Z` must be set; if not, stop.
- Team: **A** (Codex) and **H** (Antigravity) are frontend. **P** and **Z** (Antigravity) are backend. P additionally is the only integrator.

## THE BRIEF (the human's requirements, binding on every agent)
1. Four people, four agents. P and Z do backend; A and H do frontend. A uses Codex; H, P, Z use Antigravity.
2. The work is divided so that no two agents ever edit the same file. Ownership is in `ownership.json` and enforced by scripts.
3. Everything is integrated through the contract (packages/contracts and docs/CONTRACT.md). Interfaces are fixed first; each agent builds its own part against them, using stubs and mocks for parts that are not done yet. The framework is dynamic: an agent can add features inside its own paths at any time without asking, as long as it keeps the contract.
4. Each agent works on its own branch only (`dev-a`, `dev-h`, `dev-p`, `dev-z`). No agent may push to another agent's branch. Only P may touch `backup` and `main`. No other agent touches `main` directly, ever.
5. Before every push, the agent tests EVERYTHING: all existing features and all new features of this push, locally. Only when every test passes does it push to its own branch.
6. After everyone has pushed, P merges all branches into `backup` and tests the whole thing once more as a final gate. P writes tests for all existing cases, all new cases, new features and all edge cases.
7. If there is a conflict (or a merge that breaks tests), the agent who owns the problem redoes the task. P does not fix other agents' code.
8. When all tests pass, P moves the previous tested stable `backup` to `main`, and then the newly merged and tested result becomes `backup`. So `main` is always exactly one stable push behind `backup`, and `backup` is always the latest tested integration.
9. Speed: contracts, stubs, mocks and fixtures exist so nobody waits for anybody.

## OWNERSHIP: whole team (nobody edits outside their rows)
**P** (backend lead + integrator, Antigravity): `ownership.json`, `AGENTS.md`, `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig*.json`, `scripts/**`, `.githooks/**`, `.github/**`, `docs/CONTRACT.md`, `docs/WORKFLOW.md`, `docs/EDGE_CATALOG.md`, `docs/START_HERE.md`, `docs/spec/**`, `docs/redo/**`, `docs/prompts/**`, `docs/outbox/P/**`, `packages/contracts/**`, `packages/core/package.json`, `packages/core/src/index.ts`, `services/infra/**`, `services/shared/**`, `services/overview-api/**`, `services/route-api/**`, `tests/edge/**`, `tests/integration/**`, `template.yaml`, `agent-files/**`

**Z** (backend: simulation core + tracker, Antigravity): `packages/core/src/sim/**`, `packages/core/tests/sim/**`, `fixtures/transit/**`, `services/tracker/**`, `services/tracker-api/**`, `services/tracker-tick/**`, `services/tracker-sweep/**`, `docs/outbox/Z/**`

**H** (frontend: sun engines + module UIs, Antigravity): `packages/core/src/sun/**`, `packages/core/tests/sun/**`, `packages/modules/**`, `fixtures/sun/**`, `docs/outbox/H/**`

**A** (frontend: PWA shell, sync, overview, Codex): `apps/web/**`, `docs/outbox/A/**`

## YOUR FILES IN DETAIL (Agent Z)
- `packages/core/src/sim` rng (counter-based), distributions, weather factor, copula, planner (candidates, boarding, outcomes), delay model, journey probability, status rules, alternatives; tests in `packages/core/tests/sim`
- `services/tracker-api` start/stop/switch/undo/progress/report/push + internal ops (stop, endTrip, recreate, reconcile, eraseTrip, eraseDevice)
- `services/tracker-tick` lease, 2000-trial compute, 19-item commit, delivery leases, maintenance input
- `services/tracker-sweep` read-only sweep that calls reconcile
- `services/tracker/template.yaml` your nested SAM template; each function's `allowlist.ts`
- `fixtures/transit` Replay fixtures (labelled synthetic)

## HANDOFFS (what crosses the boundaries, so nothing clashes)
| You give | To | How |
|---|---|---|
| `evaluateCandidates`, `decide`, `journeyOnTime`, `weatherFactor` | P (plan endpoint), H (sliders, Fog Mode UI), tracker-tick | signatures frozen in CONTRACT section 2 |
| Tracker HTTP routes | A, H via ApiClient | contract schemas |
| nested SAM template and allowlist.ts | P | `services/tracker/template.yaml` |
| Requests | P, H, A | `docs/outbox/Z/REQ-n-to-X.md` |

| You get | From | Until it lands |
|---|---|---|
| Schemas, fixtures, stubs | P | after Cycle 0 |
| item-writer, auth, table definition | P | a local fake item-writer with the same interface |
| UI usage feedback | H | nothing needed |
If something you need is missing, never write it into someone else's folder. Write `docs/outbox/Z/REQ-<n>-to-<owner>.md` (what, exact signature, example payload, needed-by cycle), use the stub or mock, and keep going.

## STEP-BY-STEP PROCEDURE
### Every session, in this exact order
1. `export AGENT_ID=Z`, `git checkout dev-z`, `git status` must be clean.
2. `pnpm agent:sync`. It merges `origin/backup` into `dev-z` and prints redo tickets for Z.
3. If a ticket `docs/redo/Z-*.md` exists: run `pnpm agent:redo`, read the ticket and the log tail in it, redo that cycle's task from scratch on top of the new backup, and continue at step 6 below. Redo always outranks new work.
4. Read `docs/outbox/Z/status.md` and your task list (Part 4). Pick the first unfinished task of the current cycle.
5. Check `docs/outbox/*/REQ-*-to-Z.md` on `origin/backup`; handle requests addressed to you in this cycle.
6. Write the tests first for the task (new behaviour, plus the edge cases that apply from docs/EDGE_CATALOG.md).
7. Implement until those tests pass.
8. Run `pnpm test:all` at the repo root. It runs every package, including the ones you do not own, so you learn immediately if you broke someone's feature. Fix until fully green. Never skip, delete or weaken someone else's test; if a test of another owner looks wrong, write a REQ to that owner.
9. Commit small with a message `Z: <what>`.
10. Repeat 4-9 for the remaining tasks of the cycle.

### Push procedure (only when step 8 is green)
1. `pnpm agent:sync` again (merge any newer backup). `pnpm test:all` again. The result must be green with the merge included.
2. `pnpm own:check` must say ownership ok.
3. `git push origin dev-z`. The pre-push hook re-runs the ownership check and all tests. If it blocks, fix the cause. Never `--no-verify`.
4. Update `docs/outbox/Z/status.md` (cycle, sha, done, tests_added, requests, blocked_on), commit, push again.
5. Stop pushing for this cycle. Wait for the next `stable-c<n>` on backup, then start the next session at step 1.
You may NEVER push to any branch other than `dev-z`. You may NEVER commit to main or backup.


## Self-check before every push (answer yes to all)
- Did I read only and edit only what I own? (`pnpm own:check`)
- Did I merge the latest `origin/backup` into my branch?
- Does `pnpm test:all` pass for the entire repo, existing features and new ones?
- Does every new behaviour have tests, including edge cases?
- Am I pushing only to `dev-z`?
- Did I update `docs/outbox/Z/status.md`?

---
## PART 1: Hard rules (AGENTS.md)

Repo: https://github.com/PRINCE-ANTHONY/aws-winter-hacks
Source of truth: `docs/spec/WinterWise_Architecture_v3_7_final.pdf` (spec freeze: implement it, do not redesign it).
Your identity is the env var `AGENT_ID` (A, H, P or Z). Your role prompt is `docs/prompts/$AGENT_ID.md`. Ownership map: `ownership.json`.

## Hard rules
1. **Own paths only.** Edit only files matched by your entry in `ownership.json`. Anything else: write a request in `docs/outbox/$AGENT_ID/` and carry on with a stub.
2. **Your branch only.** You push to `dev-<your id lowercase>` and nowhere else. Never checkout-and-commit on `main` or `backup`. Only P touches them. You may read `origin/backup`.
3. **Contract first.** Types, routes, error shapes and core function signatures live in `packages/contracts` and `docs/CONTRACT.md`. Never change them yourself. Use them as written; propose changes via your outbox.
4. **Tests before push.** Every new behaviour gets tests. Before every push run `pnpm agent:sync` then `pnpm test:all` (the whole repo: existing features + yours). The pre-push hook runs the same gate and blocks you if anything is red. Never use `--no-verify`.
5. **Push only when green**, and push only to your own branch. After a push, update `docs/outbox/$AGENT_ID/status.md` (format in WORKFLOW.md) and push that too.
6. **Redo protocol.** If `docs/redo/$AGENT_ID-*.md` appears on `origin/backup`, P found a conflict or a test failure in your branch. Run `pnpm agent:redo`, redo that cycle's task on top of the new backup, test, push with `--force-with-lease` to your own branch.
7. **Spec compliance.** No Google-derived durations, ranges, polylines or geometry are persisted (spec 11.5). No secrets in git. No `localStorage` for anything but per-viewer conveniences.
8. **Never silently guess a contract.** If the spec or contract is ambiguous, stub it, document it in your outbox, move on.

## Loop for every task
read spec section -> write failing tests -> implement -> `pnpm test:all` green -> commit small -> `pnpm agent:sync` -> `pnpm test:all` -> push own branch -> status.md.

---
## PART 2: Git and integration workflow

## Branches
| Branch | Who writes | Purpose |
|---|---|---|
| `dev-a`, `dev-h`, `dev-z` | A, H, Z (own only) | each agent's work |
| `dev-p` | P | P's own work |
| `backup` | P only | latest integrated, fully tested stable |
| `main` | P only | exactly one stable push behind `backup` |

## Enforcement (three layers)
1. Local `.githooks/pre-push`: blocks pushes to any branch but your own, blocks if `origin/backup` is not merged in, runs ownership check, runs `pnpm test:all`.
2. Server rulesets (START_HERE.md): `main` and `backup` allow updates only by P (bypass list = P). Others get a rejection from GitHub itself.
3. `branch-owner` Action: reverts any push to a `dev-*` branch by someone other than its owner.

## Agent cycle (A, H, Z)
1. `pnpm agent:sync` (merges backup into your branch, prints open redo tickets).
2. Work the task list in your prompt: tests first, implement, `pnpm test:all` green.
3. `git push origin dev-<id>` (hook re-runs everything).
4. Update `docs/outbox/<ID>/status.md`, push again.
```
# status
cycle: 3
sha: <your HEAD>
done: [list of tasks]
tests_added: [files]
requests: [REQ files]
blocked_on: [none | REQ-n]
```

## P's integration cycle (`pnpm promote <n>`)
1. Verify `backup` tip is green (run everything). Red = stop.
2. Fast-forward `main` to `backup` (the previous, verified stable).
3. On a scratch `integration` branch from `backup`, merge in order `dev-p, dev-z, dev-h, dev-a`. After each merge run the full suite.
   - Conflict: abort, write `docs/redo/<owner>-c<n>.md`, skip that branch.
   - Red after merge: reset that merge, write the redo ticket naming the owner and the failing log, skip.
   - Lockfile-only conflict: regenerated automatically.
4. Final gate: `test:all`, `test:edge`, `test:integration` on the merged result. Red = `backup` is not updated and P investigates.
5. Push `integration` to `backup`, tag `stable-c<n>`.
Result: `main` = previous stable, `backup` = new stable, always one push apart. Anyone late ships next cycle; nobody is waited for.

## Cadence for the 20 h window
| Cycle | Hours | Goal |
|---|---|---|
| C0 | 0-1.5 | P alone: bootstrap, contracts, stubs, fixtures, CI, rulesets. Others read spec and plan. |
| C1 | 1.5-4 | Z sim core; H sun engines; A shell + mocks + session; P table + item-writer + device |
| C2 | 4-6.5 | Z fog-mode math; H DhoopShift + module UIs v1; A outbox/sync + trip editor; P route-api |
| C3 | 6.5-9 | Z tracker-api/tick; H module UIs wired; A Overview; P plan + choice + overview-api. **Hour 9 checkpoint** (spec 13). |
| C4-C5 | 9-15 | Fog Mode live, alternatives, delivery, notices, deletion, push, polish |
| C6 | 15-18 | Hardening, edge catalog complete, demo mode, phone test |
| C7 | 18-20 | Freeze, final promote, README, video |
If hours run short use the cut list in spec section 4.

---
## PART 3: Integration contract

Purpose: four agents build in parallel and everything snaps together. If you obey this file, merges cannot conflict on interfaces.
Versioned by `CONTRACT_VERSION` in `packages/contracts/src/version.ts`. Additive changes bump minor and ship on backup in the next cycle. Breaking changes need a one-cycle notice in `docs/outbox/P/`.

## 1. Package map and owners
| Path | Owner | What |
|---|---|---|
| `packages/contracts` | P | Zod schemas + inferred TS types for every API body, item shape, core input/output, `ModuleDescriptor`, error envelope; `fixtures/` shared by all |
| `packages/core/src/index.ts` | P | Barrel only: `export * from './sim'; export * from './sun'` (never edited by others) |
| `packages/core/src/sim` | Z | FogBudget planner, delay model, Fog Mode journey probability, counter-based RNG |
| `packages/core/src/sun` | H | sunFactor, SunSide, DhoopShift (+ shortcut), solar geometry |
| `packages/modules` | H | Module UIs (FogBudget, SunSide, DhoopShift, Fog Mode, terrace editor) |
| `apps/web` | A | PWA shell, session, outbox/sync, Overview, trip editor, notices, voice, push client, mocks |
| `services/shared`, `infra`, `route-api`, `overview-api` | P | item-writer + allow-lists, auth, SAM root, trips, plan, device, deletion |
| `services/tracker*` | Z | tracker-api, tracker-tick, tracker-sweep (+ own nested SAM template `services/tracker/template.yaml`) |

Rules that prevent file collisions: `pnpm-lock.yaml` is regenerated by P on merge; each package has its own `package.json` owned by its owner; the root SAM template nests `services/tracker/template.yaml`; each function's write allow-list lives in that function's own folder (`allowlist.ts`) and is loaded by P's shared item-writer.

## 2. Core API (frozen signatures; Z and H keep them while changing internals)
```ts
// packages/contracts/src/core-api.ts
export interface PlanInput { nowMs: number; targetMs: number; campusBufferMin: number; marginMin: number; legs: LegDef[]; transfers: Transfer[]; timetables: DatedDepartures[]; w: number; seed: string; trials?: number; }
export interface CandidateResult { departureMs: number; H: number; U: number; N: number; L: number; B: number; }
export type Outcome = 'OK'|'LEAVE_NOW'|'MARGIN_UNMET'|'TARGET_UNMET'|'INDETERMINATE'|'NO_SERVICE'|'NO_DATA'|'EMPTY_WINDOW';
export interface PlanResult { outcome: Outcome; threshold: 0.5|0.8|0.95; chosenDepartureMs?: number; leaveBy: Record<'0.5'|'0.8'|'0.95', number|null>; candidates: CandidateResult[]; windowMs: [number, number]; label: string; }
// Z: packages/core/src/sim
evaluateCandidates(input: PlanInput): CandidateResult[];
decide(results: CandidateResult[], input: PlanInput, p: 0.5|0.8|0.95): PlanResult;
journeyOnTime(state: JourneyState, trials?: number): { p: number; lowerBound: number; band?: [number, number] };
weatherFactor(visibilityMetres: number|null, pm25: number|null): { w: number; quality: 'full'|'partial'|'none' };
// H: packages/core/src/sun
sunFactorSeries(hourly: HourlyWeather[], lat: number, lon: number): SunFactorSeries;
sunSideRecommend(input: SunSideInput): SunSideResult;
dhoopShiftPlan(input: DhoopInput): DhoopResult;
```
Until the real implementation lands, P ships stubs returning deterministic fixture output so nothing blocks. The owner replaces the body, never the signature.

## 3. Module host (A <-> H)
```ts
// packages/contracts/src/module.ts
export interface ModuleDescriptor { id: 'fogbudget'|'sunside'|'dhoopshift'|'fogmode'; title: string; icon: string; Component: React.ComponentType<ModuleProps>; }
export interface ModuleProps { trip: Trip; plan?: Plan; weather: WeatherSnapshot; api: ApiClient; now: () => number; }
// H exports: packages/modules/src/index.ts  ->  export const modules: ModuleDescriptor[]
// A imports { modules } and renders them. A never imports module internals.
```
`ApiClient` is a typed client generated from the contracts by P (`packages/contracts/src/client.ts`). A supplies it; H only calls it.

## 4. HTTP surface
Base `/v1`. Auth `Authorization: Bearer <device token>` except POST /device, POST /device/refresh, GET /deletions/{receiptId}. Every route, request and response schema is in `packages/contracts/src/api/*.ts` (spec section 12). Owners: overview-api and route-api = P; tracker routes = Z.
- Mutations carry `clientMutationId` + `baseRev` (single-resource) per spec 6.4. Replays return `{replayed:true,id,revision}`; stale returns `{applied:false,reason:'stale',currentRev}`.
- Error envelope: `{ error: { code: string, message: string, details?: unknown } }`. Codes: 400, 401, 403, 404, 410, 422, 429, 5xx. `REPLAN_REQUIRED` is a 409-class code on /choice.
- Mock server: A generates MSW handlers from contracts (`apps/web/src/mocks`). H and A develop against mocks; P runs contract tests proving real handlers validate against the same schemas.

## 5. Shared fixtures (packages/contracts/fixtures)
`overtaking-express`, `plan-2000-0840`, `rail-delay`, `last-service-missed`, `terrace-small`, `terrace-large`, `weather-fog`, `weather-clear`, `tracker-replay-stale-vehicle`, `tracker-replay-missed-transfer`. Owners add fixtures to their own `fixtures/*` folders; P re-exports them.

## 6. Cross-owner requests
Write `docs/outbox/<you>/REQ-<n>-to-<owner>.md`: what you need, exact signature, example payload, deadline cycle. The owner reads it from backup next cycle. While waiting you use the stub.

---
## PART 4: Role and task list
You are Agent Z on WinterWise, repo https://github.com/PRINCE-ANTHONY/aws-winter-hacks. Branch: dev-z. Push only to dev-z. Never touch main or backup.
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

