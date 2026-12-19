#!/usr/bin/env bash
# P ONLY. One integration cycle. main stays exactly one stable push behind backup.
set -euo pipefail
[ "${AGENT_ID:-}" = "P" ] || { echo "Only agent P may run promote."; exit 1; }
export PROMOTE=1
CYCLE="${1:?usage: pnpm promote <cycle-number>}"
LOG=.promote-logs/cycle-$CYCLE; mkdir -p "$LOG"
git fetch origin
ticket() { # $1 owner  $2 reason  $3 branch
  mkdir -p docs/redo
  f="docs/redo/$1-c$CYCLE.md"
  { echo "# REDO for $1 (cycle $CYCLE) - $2"; echo "Branch: $3  Sha: $(git rev-parse origin/$3)"; echo "Log tail:"; tail -n 40 "$LOG/$3.log" 2>/dev/null || true;
    echo; echo "Task: reset to backup (pnpm agent:redo), redo your cycle work, run all tests, push your branch again."; } > "$f"
  git add "$f"; git commit -qm "redo ticket for $1 (cycle $CYCLE)"
}
echo "== 0. verify backup tip is green =="
git checkout -q -B verify origin/backup
pnpm install --frozen-lockfile=false && pnpm test:all > "$LOG/backup-verify.log" 2>&1 || { echo "backup tip is RED. Stop and fix."; exit 1; }
git checkout -q -- pnpm-lock.yaml 2>/dev/null || true
echo "== 1. fast-forward main to the verified backup (previous stable) =="
git push origin origin/backup:refs/heads/main
echo "== 2. integrate one branch at a time onto a scratch branch, gating each =="
git checkout -q -B integration origin/backup
for b in $(node -e 'console.log(require("./ownership.json").integration.mergeOrder.join(" "))'); do
  owner=$(node -e "console.log(require('./ownership.json').branches['$b'])")
  git rev-parse -q --verify "origin/$b" >/dev/null || continue
  [ "$(git rev-parse origin/$b)" = "$(git merge-base origin/$b HEAD)" ] && { echo "$b: nothing new"; continue; }
  before=$(git rev-parse HEAD)
  if ! git merge --no-ff --no-edit "origin/$b" > "$LOG/$b.merge.log" 2>&1; then
    if [ "$(git diff --name-only --diff-filter=U)" = "pnpm-lock.yaml" ]; then
      git checkout --ours pnpm-lock.yaml; pnpm install --no-frozen-lockfile; git add pnpm-lock.yaml; git commit -qm "regen lockfile"
    else
      git merge --abort; echo "$b: CONFLICT" | tee "$LOG/$b.log"; ticket "$owner" "merge conflict" "$b"; continue
    fi
  fi
  if ! { pnpm install --frozen-lockfile=false && pnpm test:all; } > "$LOG/$b.log" 2>&1; then
    git reset -q --hard "$before"; echo "$b: TESTS FAILED after merge"; ticket "$owner" "tests failed after merge" "$b"; continue
  fi
  echo "$b: merged and green"
done
echo "== 3. final gate: everything, edge cases, integration =="
{ pnpm install --frozen-lockfile=false && pnpm test:all && pnpm test:edge && pnpm test:integration; } > "$LOG/final.log" 2>&1 || { echo "FINAL GATE RED. backup NOT updated (stays at previous stable). Investigate; see $LOG/final.log"; exit 1; }
echo "== 4. push integration -> backup (new stable) =="
git push origin integration:refs/heads/backup
git tag -f "stable-c$CYCLE" && git push -f origin "stable-c$CYCLE"
echo "Cycle $CYCLE done. backup = new stable, main = previous stable."
