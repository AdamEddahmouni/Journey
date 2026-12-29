/**
 * Build local packaging candidates (not published).
 *
 * Produces, under artifacts/packaging/ (gitignored):
 * - journey-cli-<version>/          a self-contained CLI deployment
 * - journey-cli-<version>.tar.gz    the same deployment as an archive
 * - tarballs/*.tgz                  per-package npm-style tarballs
 * - journey-<version>-source.tar.gz tracked source only (git archive)
 * - sbom.cdx.json                  CycloneDX SBOM of the actual deployment graph
 * - package-contents.json          inspected file list for every tarball
 * - provenance.json                git commit, version and build environment
 * - SHA256SUMS                     checksums for every produced artifact
 * - inventory.json                 name, size and hash of every artifact
 *
 * Nothing is published to any registry. Publication requires explicit
 * maintainer approval, so every artifact stays local (see
 * docs/engineering/release-and-maintenance.md).
 */
import { createHash, randomUUID } from 'node:crypto';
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
import { arch, platform } from 'node:os';
import { join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const out = join(root, 'artifacts', 'packaging');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const cliDir = join(out, `journey-cli-${version}`);
const tarballDir = join(out, 'tarballs');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function run(command, args, cwd = root, env = process.env) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env,
  });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`);
  return result;
}

function capture(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr ?? ''}`);
  }
  return result.stdout ?? '';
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
// The lockfile is authoritative: a packaging run must not upgrade anything.
run('pnpm', ['install', '--frozen-lockfile'], root, { ...process.env, CI: 'true' });
run('pnpm', ['build']);

// 2. A self-contained CLI deployment (workspace dependencies resolved).
// The hoisted linker is used deliberately: the default pnpm layout stores
// packages behind junctions, and Windows archive tools silently skip or
// recurse into those. Hoisted dependencies are real directories.
// The injected-workspace setting is what makes pnpm's modern deploy read the
// frozen workspace lockfile instead of re-resolving dependency ranges.
run('pnpm', [
  '--config.inject-workspace-packages=true',
  '--filter',
  '@journey/cli',
  'deploy',
  '--prod',
  '--node-linker=hoisted',
  '--frozen-lockfile',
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

// 2b. Prove the deployment is the audited graph. pnpm list reports the
// lockfile-resolved production graph of the workspace; the deployment is
// walked directly. No version may be newer or different, and the only allowed
// omissions are optional binaries for other operating systems.
function workspaceGraph() {
  const projects = JSON.parse(
    capture('pnpm', [
      'list',
      '--filter',
      '@journey/cli',
      '--prod',
      '--depth',
      'Infinity',
      '--json',
    ]),
  );
  const packages = new Set();
  const walk = (dependencies) => {
    for (const [name, value] of Object.entries(dependencies ?? {})) {
      const resolved =
        value && typeof value === 'object' && 'version' in value ? value.version : value;
      if (typeof resolved === 'string' && !resolved.startsWith('link:')) {
        packages.add(`${name}@${resolved}`);
      }
      if (value && typeof value === 'object' && value.dependencies) walk(value.dependencies);
    }
  };
  for (const project of projects) walk(project.dependencies);
  return packages;
}

function installedGraph(nodeModules) {
  const packages = new Map();
  const scan = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === '.bin' || entry.name === '.pnpm') continue;
      const path = join(directory, entry.name);
      if (entry.name.startsWith('@')) {
        scan(path);
        continue;
      }
      const manifestPath = join(path, 'package.json');
      if (existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        packages.set(`${manifest.name}@${manifest.version}`, { manifest, directory: path });
      }
      const nested = join(path, 'node_modules');
      if (existsSync(nested)) scan(nested);
    }
  };
  scan(nodeModules);
  return packages;
}

// Optional native binaries are installed only for the current platform.
function isMuslLinux() {
  const result = spawnSync('ldd', ['--version'], { encoding: 'utf8' });
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  return text.includes('musl');
}

function localCanvasOptionalPrefixes() {
  const system = platform();
  const cpu = arch();
  if (system === 'win32') {
    return [`@napi-rs/canvas-win32-${cpu === 'arm64' ? 'arm64' : 'x64'}-`];
  }
  if (system === 'darwin') {
    return [`@napi-rs/canvas-darwin-${cpu === 'arm64' ? 'arm64' : 'x64'}`];
  }
  if (system === 'linux') {
    const libc = isMuslLinux() ? 'musl' : 'gnu';
    if (cpu === 'x64') {
      return [`@napi-rs/canvas-linux-x64-${libc}`];
    }
    if (cpu === 'arm64') {
      return [`@napi-rs/canvas-linux-arm64-${libc}`];
    }
    if (cpu === 'arm') {
      return ['@napi-rs/canvas-linux-arm-gnueabihf'];
    }
    if (cpu === 'riscv64') {
      return ['@napi-rs/canvas-linux-riscv64-gnu'];
    }
  }
  if (system === 'android') {
    return ['@napi-rs/canvas-android-arm64'];
  }
  return [];
}

const isForeignOptionalBinary = (entry) => {
  if (!entry.startsWith('@napi-rs/canvas-')) return false;
  return !localCanvasOptionalPrefixes().some((prefix) => entry.startsWith(prefix));
};

const audited = workspaceGraph();
const deployed = installedGraph(join(cliDir, 'node_modules'));
if (cliManifest.version !== version) {
  throw new Error(`Deployment manifest version ${cliManifest.version} is not ${version}`);
}
for (const name of ['@journey/core', '@journey/protocol', '@journey/studio']) {
  if (!deployed.has(`${name}@${version}`)) {
    throw new Error(`Deployment is missing the workspace package ${name}@${version}`);
  }
}
const deployedExternal = [...deployed.keys()].filter((entry) => !entry.startsWith('@journey/'));
const extraVersions = deployedExternal.filter((entry) => !audited.has(entry)).sort();
const missingVersions = [...audited].filter((entry) => !deployed.has(entry));
const omittedForeignOptional = missingVersions.filter(isForeignOptionalBinary).sort();
const unexpectedMissing = missingVersions.filter((entry) => !isForeignOptionalBinary(entry)).sort();
if (extraVersions.length > 0 || unexpectedMissing.length > 0) {
  throw new Error(
    `Deployment does not match the audited lockfile.\nExtra: ${extraVersions.join(', ') || 'none'}\nMissing: ${unexpectedMissing.join(', ') || 'none'}`,
  );
}

// 2c. Third-party license material for the actual deployment graph. Every
// package in the archive carries its license and notice text; the inventory
// records what was collected and where it came from.
const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\..*)?$/i;
// Expected gaps, each with a documented source for the text. An unexplained
// gap fails packaging.
const canvasPlatformFallback = {
  fromPackage: '@napi-rs/canvas',
  reason: 'platform binary of the same project; its tarball ships no license file',
};
const licenseFallbacks = {
  '@napi-rs/canvas-win32-x64-msvc': canvasPlatformFallback,
  'abstract-logging': {
    mitCopyright: 'James Sumners',
    reason: 'tarball ships no license file; MIT declared in package.json',
  },
};
const mitText = (copyright) => `MIT License

Copyright (c) ${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
const licenseRoot = join(cliDir, 'licenses');
mkdirSync(licenseRoot, { recursive: true });
const licenseInventory = [];
const missingLicenses = [];
for (const [key, { manifest, directory }] of [...deployed.entries()].sort(([a], [b]) =>
  a.localeCompare(b),
)) {
  const fallback =
    licenseFallbacks[manifest.name] ??
    (manifest.name.startsWith('@napi-rs/canvas-') && manifest.name !== '@napi-rs/canvas'
      ? canvasPlatformFallback
      : undefined);
  const declared = licenseOf(manifest) ?? 'UNKNOWN';
  const entry = {
    name: manifest.name,
    version: manifest.version,
    license: declared,
    source: 'package',
    files: [],
    ...(fallback ? { note: fallback.reason } : {}),
  };
  const target = join(licenseRoot, key.replace(/[^A-Za-z0-9._-]/g, '_'));
  const copy = (name, contents) => {
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, name), contents);
    entry.files.push({ name, sha256: sha256(contents) });
  };
  const packaged = readdirSync(directory).filter(
    (name) => LICENSE_FILE.test(name) && statSync(join(directory, name)).isFile(),
  );
  if (packaged.length > 0) {
    for (const name of packaged) copy(name, readFileSync(join(directory, name)));
  } else if (manifest.name.startsWith('@journey/')) {
    copy('LICENSE', readFileSync(join(root, 'LICENSE')));
    copy('NOTICE', readFileSync(join(root, 'NOTICE')));
    entry.source = 'journey-repository';
  } else if (fallback?.fromPackage) {
    const parent = [...deployed.values()].find(
      ({ manifest: candidate }) => candidate.name === fallback.fromPackage,
    );
    const parentFiles = parent
      ? readdirSync(parent.directory).filter(
          (name) => LICENSE_FILE.test(name) && statSync(join(parent.directory, name)).isFile(),
        )
      : [];
    if (parentFiles.length === 0) {
      missingLicenses.push(`${key} (fallback ${fallback.fromPackage} has no license file)`);
    }
    for (const name of parentFiles) copy(name, readFileSync(join(parent.directory, name)));
    entry.source = `fallback:${fallback.fromPackage}`;
  } else if (fallback?.mitCopyright) {
    copy('LICENSE', mitText(fallback.mitCopyright));
    entry.source = 'reconstructed:package.json MIT declaration';
  } else {
    missingLicenses.push(`${key} (${declared})`);
  }
  licenseInventory.push(entry);
}
if (missingLicenses.length > 0) {
  throw new Error(`Missing license material for deployed packages: ${missingLicenses.join(', ')}`);
}
writeFileSync(
  join(licenseRoot, 'inventory.json'),
  `${JSON.stringify({ generatedAt: new Date().toISOString(), components: licenseInventory }, null, 2)}\n`,
);
writeFileSync(
  join(licenseRoot, 'README.md'),
  [
    '# Third-party license material',
    '',
    'Collected from the actual CLI deployment graph at packaging time. Each directory',
    'is one package; `inventory.json` records its name, version, license and file hashes.',
    '',
    ...licenseInventory.map(
      (entry) => `- ${entry.name}@${entry.version} - ${entry.license} (${entry.source})`,
    ),
    '',
  ].join('\n'),
);
const licenseInventorySha256 = sha256(readFileSync(join(licenseRoot, 'inventory.json')));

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
const workspaceLockfile = readFileSync(join(root, 'pnpm-lock.yaml'));
const deploymentLockfilePath = join(cliDir, 'pnpm-lock.yaml');
const deploymentLockfile = existsSync(deploymentLockfilePath)
  ? readFileSync(deploymentLockfilePath)
  : Buffer.from('');
writeFileSync(
  join(cliDir, 'deployment-manifest.json'),
  `${JSON.stringify(
    {
      version,
      deploy: { method: 'pnpm deploy', injectWorkspacePackages: true, nodeLinker: 'hoisted' },
      resolvedDependencies: resolved,
      dependencyGraph: {
        matchesAuditedLockfile: true,
        auditedPackages: audited.size,
        deployedPackages: deployedExternal.length,
        deployedWorkspacePackages: deployed.size - deployedExternal.length,
        extraVersions: [],
        omittedForeignOptionalPackages: omittedForeignOptional,
      },
      licenseMaterials: {
        packages: licenseInventory.length,
        fromPackage: licenseInventory.filter((entry) => entry.source === 'package').length,
        fallbacks: licenseInventory
          .filter((entry) => entry.source !== 'package')
          .map((entry) => `${entry.name}@${entry.version}:${entry.source}`),
        inventorySha256: licenseInventorySha256,
      },
      lockfileSha256: sha256(workspaceLockfile),
      deploymentLockfileSha256: sha256(deploymentLockfile),
    },
    null,
    2,
  )}\n`,
);

// The distribution ships the license, notice and third-party notices alongside the CLI.
copyFileSync(join(root, 'LICENSE'), join(cliDir, 'LICENSE'));
copyFileSync(join(root, 'NOTICE'), join(cliDir, 'NOTICE'));
copyFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), join(cliDir, 'THIRD_PARTY_NOTICES.md'));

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

// 4. Per-package tarballs, unpublishable but installable from disk. Each is
// inspected: no source maps, tests, artifacts, session files or project data.
// Studio ships one intentional sample project for its bundled Signal demo;
// it is part of the package and contains no user data.
const bundledSampleProjects = new Set([
  'package/assets/signal/demo.journey.json',
  'package/demo/signal/demo.journey.json',
]);
const requiredEntries = {
  'journey-protocol': ['package/dist/index.js', 'package/dist/index.d.ts'],
  'journey-core': ['package/dist/index.js', 'package/dist/index.d.ts'],
  'journey-studio': ['package/dist/index.html', 'package/dist-server/server/app.js'],
  'journey-cli': [
    'package/dist/bin.js',
    'package/demo/signal/index.html',
    'package/demo/signal/demo.journey.json',
  ],
};
for (const workspace of ['@journey/protocol', '@journey/core', '@journey/studio', '@journey/cli']) {
  run('pnpm', ['--filter', workspace, 'pack', '--pack-destination', tarballDir]);
}
const packageContents = {};
for (const file of readdirSync(tarballDir)
  .filter((entry) => entry.endsWith('.tgz'))
  .sort()) {
  const listing = capture('tar', ['-tzf', join(tarballDir, file)]);
  const entries = listing.split(/\r?\n/).filter(Boolean);
  packageContents[file] = entries;
  const forbidden = entries.filter(
    (entry) =>
      /\.map$/.test(entry) ||
      /(^|\/)(test|tests)\//.test(entry) ||
      /(^|\/)artifacts\//.test(entry) ||
      /(^|\/)(session|storage-state)\.(json|txt)$/i.test(entry) ||
      (/\.journey\.json$/.test(entry) && !bundledSampleProjects.has(entry)),
  );
  if (forbidden.length > 0) {
    throw new Error(`${file} contains forbidden entries: ${forbidden.join(', ')}`);
  }
  if (!entries.includes('package/package.json')) {
    throw new Error(`${file} has no package.json`);
  }
  const packageName = Object.keys(requiredEntries).find((name) => file.startsWith(name));
  if (!packageName) throw new Error(`Unexpected tarball ${file}`);
  for (const required of requiredEntries[packageName]) {
    if (!entries.includes(required)) throw new Error(`${file} is missing ${required}`);
  }
}
writeFileSync(join(out, 'package-contents.json'), `${JSON.stringify(packageContents, null, 2)}\n`);

// 5. Source distribution: tracked files at this revision only.
run('git', [
  'archive',
  `--format=tar.gz`,
  `--prefix=journey-${version}/`,
  '-o',
  join(out, `journey-${version}-source.tar.gz`),
  'HEAD',
]);

// 6. Companion release assets: brand artwork.
mkdirSync(join(out, 'brand'), { recursive: true });
for (const file of readdirSync(join(root, '.github', 'assets'))) {
  if (file.endsWith('.png')) {
    copyFileSync(join(root, '.github', 'assets', file), join(out, 'brand', file));
  }
}

// 7a. Revision record for reviewers (included in SHA256SUMS below).
const gitCommit = capture('git', ['rev-parse', 'HEAD']).trim();
writeFileSync(
  join(out, 'provenance.json'),
  `${JSON.stringify(
    {
      version,
      gitCommit,
      builtAt: new Date().toISOString(),
      nodeVersion: process.version,
      platform: `${process.platform}-${process.arch}`,
      packagingScript: 'scripts/package-local.mjs',
    },
    null,
    2,
  )}\n`,
);

// 7b. SBOM of the actual deployed graph (not of a stale root install).
function licenseOf(manifest) {
  const value = manifest.license;
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.type === 'string') return value.type;
  return null;
}

const components = [];
for (const { manifest } of [...deployed.values()].sort(
  (a, b) =>
    a.manifest.name.localeCompare(b.manifest.name) ||
    a.manifest.version.localeCompare(b.manifest.version),
)) {
  const workspace = manifest.name.startsWith('@journey/');
  const license = licenseOf(manifest);
  const component = {
    type: workspace
      ? manifest.name.includes('studio') || manifest.name.includes('cli')
        ? 'application'
        : 'library'
      : 'library',
    'bom-ref': workspace
      ? `pkg:generic/${manifest.name}@${manifest.version}`
      : `pkg:npm/${manifest.name}@${manifest.version}`,
    name: manifest.name,
    version: manifest.version,
    purl: workspace
      ? `pkg:generic/${manifest.name}@${manifest.version}`
      : `pkg:npm/${manifest.name.replace('@', '%40')}@${manifest.version}`,
    ...(license
      ? {
          licenses: [
            /[\s()]| OR | AND /.test(license)
              ? { expression: license }
              : { license: { id: license } },
          ],
        }
      : {}),
  };
  if (workspace) component.properties = [{ name: 'journey:workspacePackage', value: 'true' }];
  components.push(component);
}
const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber: `urn:uuid:${randomUUID()}`,
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    tools: [{ vendor: 'Journey', name: 'package-local', version: '2' }],
    component: {
      type: 'application',
      'bom-ref': `pkg:generic/@journey/cli@${version}`,
      name: '@journey/cli',
      version,
    },
  },
  components,
};
writeFileSync(join(out, 'sbom.cdx.json'), `${JSON.stringify(bom, null, 2)}\n`);
mkdirSync(join(root, 'artifacts'), { recursive: true });
writeFileSync(join(root, 'artifacts', 'sbom.cdx.json'), `${JSON.stringify(bom, null, 2)}\n`);

// 8. Checksums and inventory.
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
      path.endsWith('sbom.cdx.json') ||
      path.endsWith('provenance.json')),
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
run('pnpm', ['install', '--frozen-lockfile'], root, { ...process.env, CI: 'true' });
console.log(`Prepared ${inventory.length} local packaging candidate(s) in ${out}`);
