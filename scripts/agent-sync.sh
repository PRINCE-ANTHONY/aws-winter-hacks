#!/usr/bin/env bash
# Run at the start of every cycle and before every push. Pulls the stable backup into YOUR branch only.
set -euo pipefail
: "${AGENT_ID:?set AGENT_ID}"
mine="dev-$(echo "$AGENT_ID" | tr 'A-Z' 'a-z')"
git checkout "$mine"
git fetch origin
git merge --no-edit origin/backup
pnpm install --frozen-lockfile=false
shopt -s nullglob
t=(docs/redo/${AGENT_ID}-*.md)
if [ ${#t[@]} -gt 0 ]; then
  echo "=== OPEN REDO TICKETS FOR $AGENT_ID ==="; for f in "${t[@]}"; do echo "--- $f"; cat "$f"; done
  echo "Run: pnpm agent:redo   (resets your branch to backup, then redo the task)"
fi
