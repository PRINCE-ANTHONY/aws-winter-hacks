#!/usr/bin/env node
// Bundles all 5 WinterWise AWS Lambda entrypoints into services/<name>/dist/handler.js
// matching Handler: dist/handler.handler in template.yaml and services/tracker/template.yaml.
// Uses the esbuild binary already installed in node_modules (zero extra npm dependencies).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const LAMBDAS = ['overview-api', 'route-api', 'tracker-api', 'tracker-tick', 'tracker-sweep'];
const ROOT = resolve(process.cwd());

function findEsbuildBin() {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const direct = join(ROOT, 'node_modules', '.bin', `esbuild${ext}`);
  if (existsSync(direct)) return direct;

  const pnpmDir = join(ROOT, 'node_modules', '.pnpm');
  if (existsSync(pnpmDir)) {
    for (const entry of readdirSync(pnpmDir)) {
      if (!entry.startsWith('esbuild@')) continue;
      const candidate =
        process.platform === 'win32'
          ? join(pnpmDir, entry, 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe')
          : join(pnpmDir, entry, 'node_modules', 'esbuild', 'bin', 'esbuild');
      if (existsSync(candidate)) return candidate;
    }
  }
  return `esbuild${ext}`;
}

const esbuild = findEsbuildBin();
for (const name of LAMBDAS) {
  const entry = join(ROOT, 'services', name, 'src', 'entrypoint.ts');
  const outDir = join(ROOT, 'services', name, 'dist');
  const outfile = join(outDir, 'handler.js');
  if (!existsSync(entry)) {
    console.error(`Missing entrypoint: ${entry}`);
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  execFileSync(
    esbuild,
    [
      entry,
      '--bundle',
      '--platform=node',
      '--target=node22',
      '--format=esm',
      '--external:@aws-sdk/*',
      `--outfile=${outfile}`,
    ],
    { stdio: 'inherit' },
  );
  console.log(`Built ${name} -> services/${name}/dist/handler.js`);
}

