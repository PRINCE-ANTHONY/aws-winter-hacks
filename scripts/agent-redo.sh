#!/usr/bin/env bash
# Used by an agent whose work conflicted or broke tests. Keeps a LOCAL reference copy, resets own branch to backup.
set -euo pipefail
: "${AGENT_ID:?set AGENT_ID}"
mine="dev-$(echo "$AGENT_ID" | tr 'A-Z' 'a-z')"
git checkout "$mine"
git fetch origin
git branch -f "redo-ref-$(date +%s)" HEAD     # local only, never pushed: read it to remember what you did
git reset --hard origin/backup
echo "Branch $mine reset to origin/backup. Redo the ticket's task on top of it, run tests, then: git push --force-with-lease origin $mine"
