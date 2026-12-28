#!/usr/bin/env node
/**
 * Verify local packaging candidates produced by scripts/package-local.mjs.
 *
 *   node scripts/verify-package-local.mjs [--dir artifacts/packaging] [--commit <sha>]
 *
 * Checks SHA256SUMS, inventory.json, provenance.json, the CycloneDX SBOM, and
 * (when git is available) that the source archive matches `git archive` at the
 * recorded commit. Nothing is published; this is maintainer-side integrity only.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { verifyPackagingDirectory } from './lib/package-integrity.mjs';

const root = process.cwd();
const args = process.argv.slice(2);

function flag(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const packagingDir = flag('--dir') ?? join(root, 'artifacts', 'packaging');

const commitFlagIndex = args.indexOf('--commit');
let expectedCommit;
if (commitFlagIndex >= 0) {
  const value = args[commitFlagIndex + 1];
  if (value === undefined || value.startsWith('--')) {
    console.error('verify-package: --commit requires a full 40-character git commit id');
    process.exit(1);
  }
  if (!/^[0-9a-f]{40}$/i.test(value)) {
    console.error(`verify-package: invalid --commit value (expected 40 hex chars): ${value}`);
    process.exit(1);
  }
  expectedCommit = value;
}

if (!existsSync(packagingDir)) {
  console.error(`verify-package: directory not found: ${packagingDir}`);
  console.error('Run node scripts/package-local.mjs on a clean commit first.');
  process.exit(1);
}

const problems = verifyPackagingDirectory(packagingDir, {
  gitCommit: expectedCommit,
  gitDir: root,
  verifySourceArchive: true,
});

if (problems.length === 0) {
  console.log(`verify-package: OK (${packagingDir})`);
  process.exit(0);
}

console.error(`verify-package: ${problems.length} problem(s) in ${packagingDir}:`);
for (const problem of problems) console.error(`  - ${problem}`);
process.exit(1);
