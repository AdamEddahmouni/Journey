/**
 * Build the private v0.2.0 packaging candidates.
 *
 * Produces, under artifacts/packaging/ (gitignored):
 * - journey-cli-<version>/          a self-contained CLI deployment
 * - journey-cli-<version>.tar.gz    the same deployment as an archive
 * - tarballs/*.tgz                  per-package npm-style tarballs
 * - journey-<version>-source.tar.gz tracked source only (git archive)
 * - SHA256SUMS                     checksums for every produced artifact
 * - inventory.json                 name, size and hash of every artifact
 *
 * Nothing is published to any registry. The final license is not approved,
 * so every artifact is a private candidate (see docs/release/).
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const out = join(root, 'artifacts', 'packaging');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const cliDir = join(out, `journey-cli-${version}`);
const tarballDir = join(out, 'tarballs');

function run(command, args, cwd = root, env = process.env) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env,
  });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`);
}

// Every artifact must describe one revision: the source archive comes from
// HEAD, so the deployment and tarballs must not come from uncommitted code.
const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
if ((dirty.stdout ?? '').trim() !== '') {
  throw new Error(
    'Refusing to package a dirty working tree. Commit the changes first so every artifact describes the same revision.',
  );
}

rmSync(out, { recursive: true, force: true });
mkdirSync(tarballDir, { recursive: true });

// 1. Build everything first: an artifact must not contain stale output.
// A previous deploy can leave the workspace store in a production state, so
// the workspace is normalized before building.
run('pnpm', ['install'], root, { ...process.env, CI: 'true' });
run('pnpm', ['build']);

// 2. A self-contained CLI deployment (workspace dependencies resolved).
// The hoisted linker is used deliberately: the default pnpm layout stores
// packages behind junctions, and Windows archive tools silently skip or
// recurse into those. Hoisted dependencies are real directories.
run('pnpm', [
  '--filter',
  '@journey/cli',
  'deploy',
  '--prod',
  '--legacy',
  '--node-linker=hoisted',
  cliDir,
]);

// The deployment is standalone because its node_modules is resolved; rewrite
// the workspace protocol so the manifest is honest if inspected.
const cliManifestPath = join(cliDir, 'package.json');
const cliManifest = JSON.parse(readFileSync(cliManifestPath, 'utf8'));
for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
  for (const [name, range] of Object.entries(cliManifest[field] ?? {})) {
    if (typeof range === 'string' && range.startsWith('workspace:')) {
      cliManifest[field][name] = version;
    }
  }
}
writeFileSync(cliManifestPath, `${JSON.stringify(cliManifest, null, 2)}\n`);

// The deployment resolves dependency ranges at packaging time rather than
// from the workspace lockfile, so record exactly what was installed.
const resolved = {};
for (const name of Object.keys(cliManifest.dependencies ?? {})) {
  try {
    resolved[name] = JSON.parse(
      readFileSync(join(cliDir, 'node_modules', name, 'package.json'), 'utf8'),
    ).version;
  } catch {
    resolved[name] = 'not installed';
  }
}
writeFileSync(
  join(cliDir, 'deployment-manifest.json'),
  `${JSON.stringify({ version, resolvedDependencies: resolved }, null, 2)}\n`,
);

// 3. Archive the deployment. Windows bsdtar crashes on the pnpm store's
// junctions, so Windows uses a zip; POSIX keeps a plain tar.gz.
const cliArchive =
  process.platform === 'win32'
    ? join(out, `journey-cli-${version}.zip`)
    : join(out, `journey-cli-${version}.tar.gz`);
if (process.platform === 'win32') {
  run('powershell', [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path '${cliDir}' -DestinationPath '${cliArchive}' -Force`,
  ]);
} else {
  run('tar', ['-czf', cliArchive, `journey-cli-${version}`], out);
}

// 4. Per-package tarballs, unpublishable but installable from disk.
for (const workspace of ['@journey/protocol', '@journey/core', '@journey/studio', '@journey/cli']) {
  run('pnpm', ['--filter', workspace, 'pack', '--pack-destination', tarballDir]);
}

// 5. Source distribution: tracked files at this revision only.
run('git', [
  'archive',
  `--format=tar.gz`,
  `--prefix=journey-${version}/`,
  '-o',
  join(out, `journey-${version}-source.tar.gz`),
  'HEAD',
]);

// 6. Companion release assets: brand artwork and the SBOM when available.
mkdirSync(join(out, 'brand'), { recursive: true });
for (const file of readdirSync(join(root, '.github', 'assets'))) {
  if (file.endsWith('.png')) {
    copyFileSync(join(root, '.github', 'assets', file), join(out, 'brand', file));
  }
}
const sbom = join(root, 'artifacts', 'sbom.cdx.json');
if (existsSync(sbom)) copyFileSync(sbom, join(out, 'sbom.cdx.json'));

// 7. Checksums and inventory.
function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

const artifacts = walk(out).filter(
  (path) =>
    // The deployment directory is an input to the archive, not an artifact:
    // its dependencies' own PNGs and SBOMs are not ours to inventory.
    !path.startsWith(cliDir + sep) &&
    (path.endsWith('.tar.gz') ||
      path.endsWith('.tgz') ||
      path.endsWith('.zip') ||
      path.endsWith('.mp4') ||
      path.endsWith('.png') ||
      path.endsWith('sbom.cdx.json')),
);
const inventory = artifacts.sort().map((path) => ({
  file: relative(out, path).split('\\').join('/'),
  bytes: statSync(path).size,
  sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
}));
writeFileSync(
  join(out, 'SHA256SUMS'),
  inventory.map((entry) => `${entry.sha256}  ${entry.file}`).join('\n') + '\n',
);
writeFileSync(
  join(out, 'inventory.json'),
  `${JSON.stringify({ version, artifacts: inventory }, null, 2)}\n`,
);
// Leave the workspace usable after the deploy's production install.
run('pnpm', ['install'], root, { ...process.env, CI: 'true' });
console.log(`Prepared ${inventory.length} private packaging candidate(s) in ${out}`);
