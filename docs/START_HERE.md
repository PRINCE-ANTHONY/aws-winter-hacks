# START HERE (P does steps 1-3 once; everyone does 4-5)
Repo: https://github.com/PRINCE-ANTHONY/aws-winter-hacks

## 1. Seed the repo (P, one time, before rulesets exist)
```bash
git clone https://github.com/PRINCE-ANTHONY/aws-winter-hacks && cd aws-winter-hacks
# copy the kit contents into the repo root (keep any existing files; do not overwrite README unless intended)
cp /path/to/WinterWise_Architecture_v3_7_final.pdf docs/spec/
# edit ownership.json: set the four githubUser values
git checkout -B main && git add . && git commit -m "kit: rules, ownership, scripts, contract skeleton"
git branch backup && for b in dev-a dev-h dev-p dev-z; do git branch $b; done
git push origin main backup dev-a dev-h dev-p dev-z
```
## 2. Make the four GitHub accounts collaborators with Write. Then Settings -> Rules -> Rulesets:
- **protect-stable**: target `main` and `backup`; Restrict updates, Restrict deletions, Block force pushes; **Bypass list: P's account only**.
- **dev-branches**: target `dev-*`; Restrict deletions. (Force-push stays allowed for redo.)
- Actions -> General: workflow permissions Read and write (the branch-owner Action needs it).
Note: GitHub has no free per-user-per-branch write ACL, so the dev-branch wall is the hook plus the `branch-owner` Action, which reverts a foreign push. For a hard wall, give each agent a fine-grained token scoped to this repo and have only P hold admin.

## 3. P's Cycle 0
Open `docs/prompts/P.md` in Antigravity and run it. Wait for `stable-c0` before others start coding (they can read the spec meanwhile).

## 4. Each person clones their own copy and sets identity
```bash
git clone https://github.com/PRINCE-ANTHONY/aws-winter-hacks && cd aws-winter-hacks
export AGENT_ID=A      # H, P or Z for the others. Put it in the shell profile that the agent terminal uses.
pnpm install           # installs the git hooks automatically
git checkout dev-a     # your own branch
```
## 5. Launch your agent and paste the first message
- A: Codex, from the repo root, with `AGENT_ID=A`. First message: contents of `docs/prompts/A.md`.
- H: Antigravity, `AGENT_ID=H`, contents of `docs/prompts/H.md`.
- P: Antigravity, `AGENT_ID=P`, contents of `docs/prompts/P.md`.
- Z: Antigravity, `AGENT_ID=Z`, contents of `docs/prompts/Z.md`.
Codex reads `AGENTS.md` from the repo root automatically. For Antigravity, the prompt tells the agent to read `AGENTS.md` itself, so it works even if your build does not auto-load it. If your Antigravity version has a rules/workflows folder, also paste the "Hard rules" section of AGENTS.md there.
