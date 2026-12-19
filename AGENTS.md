# WinterWise - rules for every agent (read first, every session)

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
