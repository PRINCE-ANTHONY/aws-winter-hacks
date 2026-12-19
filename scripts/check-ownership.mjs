#!/usr/bin/env node
// Fails if the current branch changed files it does not own, changed src without tests, or AGENT_ID is wrong.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const own = JSON.parse(readFileSync('ownership.json', 'utf8'));
const toRe = (g) =>
  new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
const rules = Object.entries(own.agents).flatMap(([a, v]) => v.paths.map((p) => [a, toRe(p)]));
const ownerOf = (f) => (rules.find(([, re]) => re.test(f)) || [])[0];

if (process.argv.includes('--self-test')) {
  // sanity: every agent has paths; no path is claimed by two different agents
  const seen = new Map();
  for (const [a, v] of Object.entries(own.agents)) for (const p of v.paths) {
    if (seen.has(p) && seen.get(p) !== a) { console.error(`ownership.json: ${p} claimed by ${seen.get(p)} and ${a}`); process.exit(1); }
    seen.set(p, a);
  }
  process.exit(0);
}

const id = process.env.AGENT_ID;
if (!id || !own.agents[id]) { console.error('Set AGENT_ID to one of: ' + Object.keys(own.agents).join(', ')); process.exit(1); }
const base = process.env.BASE_REF || 'origin/backup';
let files = [];
try { files = execSync(`git diff --name-only ${base}...HEAD`).toString().split('\n').filter(Boolean); }
catch { console.error(`Cannot diff against ${base}. Run: git fetch origin`); process.exit(1); }

const bad = files.filter((f) => ownerOf(f) !== id);
if (bad.length) {
  console.error(`OWNERSHIP VIOLATION (agent ${id}). These files are not yours:`);
  for (const f of bad) console.error(`  ${f}  -> owner: ${ownerOf(f) || 'NOBODY (ask P to add to ownership.json)'}`);
  console.error('Revert them, or file a request in docs/outbox/' + id + '/ addressed to the owner.');
  process.exit(1);
}
const srcChanged = files.some((f) => /(^|\/)src\//.test(f) && !/\.(test|spec)\./.test(f));
const testChanged = files.some((f) => /\.(test|spec)\.|(^|\/)tests?\//.test(f));
if (srcChanged && !testChanged && !process.env.ALLOW_NO_TESTS) {
  console.error('You changed src/ files but added or changed no tests. Add tests for every new behaviour.');
  process.exit(1);
}
console.log(`ownership ok for ${id} (${files.length} files)`);
