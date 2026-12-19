# Git and integration workflow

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
