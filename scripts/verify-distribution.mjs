#!/usr/bin/env node
/**
 * Validate a staged npm distribution directory before it is packed:
 *
 *   node scripts/verify-distribution.mjs [artifacts/npm-release/package]
 *
 * Refuses a private manifest, private workspace dependencies or non-portable
 * workspace/file/link ranges, missing runtime files, and unrewritten imports
 * of @journey/* packages. It writes nothing and needs no network.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { distributionTreeProblems } from './lib/package-integrity.mjs';

export function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('usage: node scripts/verify-distribution.mjs [staged-package-dir]');
    return 0;
  }
  if (argv.length > 1) {
    console.error('verify-distribution: expected at most one directory argument');
    return 2;
  }
  const directory = resolve(argv[0] ?? 'artifacts/npm-release/package');
  const problems = distributionTreeProblems(directory);
  if (problems.length === 0) {
    console.log(`verify-distribution: OK (${directory})`);
    return 0;
  }
  console.error(`verify-distribution: ${problems.length} problem(s) in ${directory}:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
