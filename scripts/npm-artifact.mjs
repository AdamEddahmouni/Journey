#!/usr/bin/env node
/**
 * Qualify an npm distribution tarball and write its release evidence beside it.
 *
 *   node scripts/npm-artifact.mjs <tarball> [--commit <sha>]
 *
 * Installs the tarball in an isolated directory, verifies license and notice
 * preservation, checks that npm-shrinkwrap.json pins every direct dependency
 * and covers the installed production graph, scans both the pinned and the
 * actually installed graphs with OSV, and writes:
 *
 * - sbom.cdx.json          CycloneDX 1.5 SBOM of the pinned distribution graph
 * - provenance.json        commit, tarball size/digests and graph summaries
 * - installed-graph.json   pinned and installed package lists for review
 * - SHA256SUMS             digests of the tarball and metadata files
 *
 * Nothing is published. Any vulnerability or a shrinkwrap gap fails the run.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildNpmSbom,
  collectInstalledPackages,
  compareGraphs,
  dedupeFindings,
  formatFindings,
  graphDigest,
  readShrinkwrapGraph,
  scanOsv,
  sha256Hex,
  sha512Integrity,
} from './lib/npm-installed.mjs';

const args = process.argv.slice(2);
let tarballArg;
let expectedCommit;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--commit') {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      console.error('npm-artifact: --commit requires a 40-character commit id');
      process.exit(1);
    }
    if (!/^[0-9a-f]{40}$/i.test(value)) {
      console.error(`npm-artifact: invalid --commit value: ${value}`);
      process.exit(1);
    }
    expectedCommit = value.toLowerCase();
    index += 1;
    continue;
  }
  if (arg.startsWith('--')) {
    console.error(`npm-artifact: unknown argument ${arg}`);
    process.exit(1);
  }
  if (tarballArg !== undefined) {
    console.error('npm-artifact: only one tarball may be inspected at a time');
    process.exit(1);
  }
  tarballArg = arg;
}
if (!tarballArg) {
  console.error('Usage: node scripts/npm-artifact.mjs <tarball> [--commit <sha>]');
  process.exit(1);
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const tarballPath = resolve(tarballArg);
if (!existsSync(tarballPath) || !statSync(tarballPath).isFile()) {
  console.error(`npm-artifact: tarball not found: ${tarballPath}`);
  process.exit(1);
}
const rootVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0 || !/^[0-9a-f]{40}$/i.test((result.stdout ?? '').trim())) {
    throw new Error('Could not resolve the git commit; pass --commit <sha>');
  }
  return result.stdout.trim().toLowerCase();
}

function runNpm(installDir) {
  const result = spawnSync(
    'npm',
    ['install', './journey-demo.tgz', '--no-audit', '--no-fund', '--ignore-scripts'],
    {
      cwd: installDir,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    },
  );
  if (result.status !== 0) {
    throw new Error(
      'npm install failed: ' + (result.stderr || result.stdout || 'unknown error').slice(-2_000),
    );
  }
}

async function main() {
  const commit = expectedCommit ?? gitCommit();
  const tarball = readFileSync(tarballPath);
  const tarballSha256 = sha256Hex(tarball);
  const tarballIntegrity = sha512Integrity(tarball);
  const repoLicense = readFileSync(join(repoRoot, 'LICENSE'));
  const repoNotice = readFileSync(join(repoRoot, 'NOTICE'));

  const temp = mkdtempSync(join(tmpdir(), 'journey-npm-artifact-'));
  try {
    copyFileSync(tarballPath, join(temp, 'journey-demo.tgz'));
    writeFileSync(
      join(temp, 'package.json'),
      `${JSON.stringify({ name: 'journey-npm-artifact-probe', version: '1.0.0', private: true }, null, 2)}\n`,
    );
    runNpm(temp);

    const installedDir = join(temp, 'node_modules', 'journey-demo');
    const manifest = JSON.parse(readFileSync(join(installedDir, 'package.json'), 'utf8'));
    if (manifest.name !== 'journey-demo' || manifest.version !== rootVersion) {
      throw new Error(
        `Unexpected package identity ${manifest.name}@${manifest.version}; expected journey-demo@${rootVersion}`,
      );
    }
    if (
      Object.keys(manifest.dependencies ?? {}).some(
        (name) => name.startsWith('@journey/') || name === 'journey-demo',
      )
    ) {
      throw new Error('Public manifest contains a private dependency');
    }
    for (const [file, expected] of [
      ['LICENSE', repoLicense],
      ['NOTICE', repoNotice],
    ]) {
      const path = join(installedDir, file);
      if (!existsSync(path) || Buffer.compare(readFileSync(path), expected) !== 0) {
        throw new Error(`Installed package does not preserve ${file}`);
      }
    }

    const shrinkwrapPath = join(installedDir, 'npm-shrinkwrap.json');
    if (!existsSync(shrinkwrapPath)) {
      throw new Error('Installed package is missing npm-shrinkwrap.json');
    }
    const graph = readShrinkwrapGraph(JSON.parse(readFileSync(shrinkwrapPath, 'utf8')));
    if (graph.root.name !== manifest.name || graph.root.version !== manifest.version) {
      throw new Error('npm-shrinkwrap.json root package does not match the distribution manifest');
    }
    const pinnedNames = new Set(graph.packages.map((entry) => entry.name));
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (!pinnedNames.has(name)) {
        throw new Error(`npm-shrinkwrap.json does not pin direct dependency ${name}`);
      }
    }
    const installed = collectInstalledPackages(join(temp, 'node_modules'), {
      exclude: ['journey-demo'],
    });
    if (installed.length === 0) throw new Error('No installed production packages were found');
    const comparison = compareGraphs(installed, graph.packages);
    if (comparison.uncovered.length > 0) {
      throw new Error(
        `npm-shrinkwrap.json does not cover installed packages: ${comparison.uncovered.join(', ')}`,
      );
    }

    const findings = dedupeFindings([
      ...(await scanOsv(graph.packages)),
      ...(await scanOsv(installed)),
    ]);
    if (findings.length > 0) {
      throw new Error(
        `OSV reported vulnerabilities in the npm distribution:\n${formatFindings(findings)}`,
      );
    }

    const installedByKey = new Map(
      installed.map((entry) => [`${entry.name}@${entry.version}`, entry]),
    );
    const sbom = buildNpmSbom({
      name: manifest.name,
      version: manifest.version,
      license: typeof manifest.license === 'string' ? manifest.license : null,
      packages: graph.packages.map((entry) => ({
        ...entry,
        license:
          entry.license ?? installedByKey.get(`${entry.name}@${entry.version}`)?.license ?? null,
      })),
    });
    const outDir = dirname(tarballPath);
    const scannedAt = new Date().toISOString();
    const files = {
      'sbom.cdx.json': `${JSON.stringify(sbom, null, 2)}\n`,
      'installed-graph.json': `${JSON.stringify(
        {
          generatedAt: scannedAt,
          package: { name: manifest.name, version: manifest.version },
          pinned: {
            lockfileVersion: graph.lockfileVersion,
            packages: graph.packages.map((entry) => ({
              name: entry.name,
              version: entry.version,
              optional: entry.optional,
            })),
          },
          installed: installed.map((entry) => ({
            name: entry.name,
            version: entry.version,
            license: entry.license,
          })),
          comparison: {
            uncovered: comparison.uncovered,
            versionDrift: comparison.versionDrift,
            pinnedCoversInstalled: true,
          },
        },
        null,
        2,
      )}\n`,
      'provenance.json': `${JSON.stringify(
        {
          schemaVersion: 1,
          distribution: 'npm',
          package: manifest.name,
          version: manifest.version,
          gitCommit: commit,
          builtAt: scannedAt,
          nodeVersion: process.version,
          platform: `${process.platform}-${process.arch}`,
          tool: 'scripts/npm-artifact.mjs',
          tarball: {
            file: basename(tarballPath),
            bytes: tarball.length,
            sha256: tarballSha256,
            integrity: tarballIntegrity,
          },
          dependencyGraph: {
            shrinkwrap: 'npm-shrinkwrap.json',
            lockfileVersion: graph.lockfileVersion,
            pinnedPackages: graph.packages.length,
            installedPackages: installed.length,
            pinnedDigestSha256: graphDigest(graph.packages),
            installedDigestSha256: graphDigest(installed),
            pinnedCoversInstalled: true,
            versionDrift: comparison.versionDrift,
          },
          securityScan: {
            provider: 'OSV',
            endpoint: 'https://api.osv.dev/v1/querybatch',
            scannedAt,
            queriedPinnedPackages: graph.packages.length,
            queriedInstalledPackages: installed.length,
            findings: 0,
          },
          licenseMaterial: {
            licenseSha256: sha256Hex(repoLicense),
            noticeSha256: sha256Hex(repoNotice),
            installedMatchesRepository: true,
          },
        },
        null,
        2,
      )}\n`,
    };
    for (const [file, contents] of Object.entries(files)) {
      writeFileSync(join(outDir, file), contents);
    }
    const sums = [
      [`${basename(tarballPath)}`, tarballSha256],
      ...Object.entries(files).map(([file, contents]) => [
        file,
        sha256Hex(Buffer.from(contents, 'utf8')),
      ]),
    ]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, digest]) => `${digest}  ${file}`)
      .join('\n');
    writeFileSync(join(outDir, 'SHA256SUMS'), `${sums}\n`);
    console.log(
      `npm-artifact: ${manifest.name}@${manifest.version} has ${graph.packages.length} pinned and ${installed.length} installed packages; OSV findings: 0; metadata written to ${outDir}`,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

try {
  await main();
} catch (error) {
  console.error(`npm-artifact: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
