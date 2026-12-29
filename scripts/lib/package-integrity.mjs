import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, lstatSync, realpathSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const SHA256SUMS_LINE = /^([a-f0-9]{64})\s{2}(.+)$/;

const DISTRIBUTABLE_SUFFIXES = [
  '.tar.gz',
  '.tgz',
  '.zip',
  '.mp4',
  '.png',
  'sbom.cdx.json',
  'provenance.json',
];

export const WORKSPACE_TARBALL_NAMES = [
  'journey-protocol',
  'journey-core',
  'journey-studio',
  'journey-cli',
];

export function requiredWorkspaceTarballPaths(version) {
  return WORKSPACE_TARBALL_NAMES.map((name) => `tarballs/${name}-${version}.tgz`);
}

/** Private workspace packages that must never appear as public install dependencies. */
export const PRIVATE_WORKSPACE_PACKAGE_NAMES = [
  '@journey/protocol',
  '@journey/core',
  '@journey/studio',
  '@journey/cli',
  '@journey/desktop',
];

const RUNTIME_DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies'];
const LOCAL_RANGE = /^(?:workspace|file|link):/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * Problems with a staged public distribution manifest. The published package
 * must not be private, must not rely on private workspace packages, and must
 * not ship local workspace/file/link ranges that only resolve in this checkout.
 */
export function distributionManifestProblems(manifest, options = {}) {
  const problems = [];
  const workspaceNames = new Set(options.workspaceNames ?? PRIVATE_WORKSPACE_PACKAGE_NAMES);
  if (!manifest || typeof manifest !== 'object') return ['manifest is not an object'];
  if (manifest.private === true) problems.push('manifest must not be private');
  for (const field of RUNTIME_DEPENDENCY_FIELDS) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (workspaceNames.has(name) || name.startsWith('@journey/')) {
        problems.push(`${field}.${name} depends on a private workspace package`);
      }
      if (typeof range !== 'string' || LOCAL_RANGE.test(range)) {
        problems.push(`${field}.${name} uses a non-portable range ${String(range)}`);
      } else if (field === 'dependencies' && !EXACT_VERSION.test(range)) {
        problems.push(`${field}.${name} must be pinned to an exact version, got ${range}`);
      }
    }
  }
  for (const [name, range] of Object.entries(manifest.devDependencies ?? {})) {
    if (typeof range === 'string' && LOCAL_RANGE.test(range)) {
      problems.push(`devDependencies.${name} uses a non-portable range ${range}`);
    }
  }
  if (manifest.devDependencies && Object.keys(manifest.devDependencies).length > 0) {
    problems.push('published package must not include devDependencies');
  }
  return problems;
}

/**
 * Problems with a bundled deployment manifest (for example the `journey-cli`
 * deployment tree): every runtime dependency must be a resolved registry
 * version, never a workspace/file/link range.
 */
export function deploymentManifestProblems(manifest, options = {}) {
  const problems = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest is not an object'];
  const prefix = options.label ? `${options.label}: ` : '';
  for (const field of RUNTIME_DEPENDENCY_FIELDS) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (typeof range !== 'string' || LOCAL_RANGE.test(range)) {
        problems.push(`${prefix}${field}.${name} uses a non-portable range ${String(range)}`);
      }
    }
  }
  return problems;
}

const REQUIRED_DISTRIBUTION_FILES = [
  'package.json',
  'LICENSE',
  'NOTICE',
  'cli/dist/bin.js',
  'core/dist/index.js',
  'protocol/dist/index.js',
  'studio/dist/index.html',
  'studio/dist-server/server/app.js',
];

/**
 * Validate a staged npm distribution tree before it is packed: manifest
 * rules, required runtime files, and no unrewritten imports of private
 * workspace packages.
 */
export function distributionTreeProblems(directory) {
  const problems = [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  } catch (error) {
    return [`package.json: ${error.message}`];
  }
  for (const problem of distributionManifestProblems(manifest)) {
    problems.push(`package.json: ${problem}`);
  }
  for (const file of REQUIRED_DISTRIBUTION_FILES) {
    if (!existsSync(join(directory, file))) problems.push(`missing required file ${file}`);
  }
  const workspaceImport = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]@journey\//g;
  const walk = (current) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.(?:js|mjs|cjs|d\.ts)$/.test(entry.name)) continue;
      const text = readFileSync(path, 'utf8');
      if (workspaceImport.test(text)) {
        workspaceImport.lastIndex = 0;
        const rel = relative(directory, path).split('\\').join('/');
        problems.push(`${rel}: unrewritten private workspace import`);
      }
      workspaceImport.lastIndex = 0;
    }
  };
  walk(directory);
  return problems;
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(path) {
  return sha256Buffer(readFileSync(path));
}

/** Relative artifact paths only; rejects traversal and absolute paths. */
export function assertSafeArtifactPath(file) {
  if (!file || typeof file !== 'string') throw new Error('invalid artifact path');
  if (file.includes('\\')) throw new Error(`invalid artifact path: ${file}`);
  if (file.startsWith('/')) throw new Error(`absolute artifact path: ${file}`);
  if (/^[a-zA-Z]:/.test(file)) throw new Error(`absolute artifact path: ${file}`);
  for (const segment of file.split('/')) {
    if (segment === '..') throw new Error(`path traversal in artifact path: ${file}`);
    if (segment === '' || segment === '.') {
      throw new Error(`invalid artifact path: ${file}`);
    }
  }
}

/** Parse GNU-style `SHA256SUMS` (two spaces before the filename). */
export function parseSha256Sums(text) {
  const entries = new Map();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = SHA256SUMS_LINE.exec(line);
    if (!match) throw new Error(`invalid SHA256SUMS line: ${line}`);
    assertSafeArtifactPath(match[2]);
    if (entries.has(match[2])) throw new Error(`duplicate SHA256SUMS entry: ${match[2]}`);
    entries.set(match[2], match[1]);
  }
  return entries;
}

export function readInventory(packagingDir) {
  const path = join(packagingDir, 'inventory.json');
  const document = JSON.parse(readFileSync(path, 'utf8'));
  if (!document || typeof document !== 'object' || !Array.isArray(document.artifacts)) {
    throw new Error('inventory.json is missing an artifacts array');
  }
  return document;
}

export function readProvenance(packagingDir) {
  const path = join(packagingDir, 'provenance.json');
  const document = JSON.parse(readFileSync(path, 'utf8'));
  if (!document?.gitCommit || typeof document.gitCommit !== 'string') {
    throw new Error('provenance.json is missing gitCommit');
  }
  if (!/^[0-9a-f]{40}$/i.test(document.gitCommit)) {
    throw new Error('provenance.json gitCommit is not a full commit id');
  }
  if (!document?.version || typeof document.version !== 'string') {
    throw new Error('provenance.json is missing version');
  }
  return document;
}

function isDistributableArtifactPath(relativePath) {
  return DISTRIBUTABLE_SUFFIXES.some((suffix) => relativePath.endsWith(suffix));
}

/** Walk resolved packaging root; skip the CLI deployment tree by relative directory name. */
export function walkPackagingFiles(packagingRoot, cliDirName) {
  const found = [];
  const walk = (directory) => {
    const relDir = relative(packagingRoot, directory).split('\\').join('/') || '';
    if (relDir === cliDirName || relDir.startsWith(`${cliDirName}/`)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const rel = relative(packagingRoot, path).split('\\').join('/');
      if (isDistributableArtifactPath(rel)) found.push(rel);
    }
  };
  walk(packagingRoot);
  return found.sort();
}

function resolveWithinRoot(packagingRoot, file) {
  const path = resolve(packagingRoot, file);
  if (path !== packagingRoot && !path.startsWith(packagingRoot + sep)) {
    return { ok: false, path: null };
  }
  return { ok: true, path };
}

function parentPathHasSymlink(packagingRoot, relativePath) {
  let current = packagingRoot;
  const segments = relativePath.split('/');
  for (let index = 0; index < segments.length - 1; index += 1) {
    current = join(current, segments[index]);
    try {
      if (lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function assertContainedRealPath(packagingRootReal, absolutePath) {
  let resolved;
  try {
    resolved = realpathSync(absolutePath);
  } catch {
    return 'broken path';
  }
  if (resolved !== packagingRootReal && !resolved.startsWith(packagingRootReal + sep)) {
    return 'escapes packaging directory';
  }
  return null;
}

/**
 * @returns {string[]} human-readable problems; empty means OK
 */
export function verifyPackagingDirectory(packagingDir, options = {}) {
  const problems = [];
  let packagingRoot;
  let packagingRootReal;
  try {
    packagingRoot = resolve(packagingDir);
    packagingRootReal = realpathSync(packagingRoot);
  } catch (error) {
    problems.push(`packaging directory: ${error.message}`);
    return problems;
  }

  for (const manifest of ['SHA256SUMS', 'inventory.json', 'provenance.json']) {
    const path = join(packagingRoot, manifest);
    try {
      if (lstatSync(path).isSymbolicLink()) {
        problems.push(`${manifest} must not be a symlink`);
        return problems;
      }
      const containment = assertContainedRealPath(packagingRootReal, path);
      if (containment) {
        problems.push(`${manifest} ${containment}`);
        return problems;
      }
    } catch {
      problems.push(`missing ${manifest}`);
      return problems;
    }
  }

  const sumsPath = join(packagingRoot, 'SHA256SUMS');

  let sums;
  let inventory;
  let provenance;
  try {
    sums = parseSha256Sums(readFileSync(sumsPath, 'utf8'));
  } catch (error) {
    problems.push(`SHA256SUMS: ${error.message}`);
    return problems;
  }
  try {
    inventory = readInventory(packagingRoot);
  } catch (error) {
    problems.push(`inventory.json: ${error.message}`);
    return problems;
  }
  try {
    provenance = readProvenance(packagingRoot);
  } catch (error) {
    problems.push(`provenance.json: ${error.message}`);
    return problems;
  }

  const expectedCommit = options.gitCommit?.toLowerCase() ?? null;
  const provenanceCommit = provenance.gitCommit.toLowerCase();
  if (expectedCommit && provenanceCommit !== expectedCommit) {
    problems.push(
      `provenance gitCommit ${provenance.gitCommit} does not match expected ${options.gitCommit}`,
    );
  }

  if (inventory.version && inventory.version !== provenance.version) {
    problems.push(
      `inventory version ${inventory.version} disagrees with provenance ${provenance.version}`,
    );
  }

  const inventoryByFile = new Map();
  for (const entry of inventory.artifacts) {
    if (!entry?.file || typeof entry.file !== 'string') {
      problems.push('inventory.json artifact is missing file');
      continue;
    }
    try {
      assertSafeArtifactPath(entry.file);
    } catch (error) {
      problems.push(`inventory.json: ${error.message}`);
      continue;
    }
    if (inventoryByFile.has(entry.file)) {
      problems.push(`inventory.json lists duplicate artifact path ${entry.file}`);
    } else {
      inventoryByFile.set(entry.file, entry);
    }
  }

  const cliDirName = `journey-cli-${provenance.version}`;

  const resolveArtifact = (file) => {
    const { ok, path } = resolveWithinRoot(packagingRoot, file);
    if (!ok) {
      problems.push(`artifact path escapes packaging directory: ${file}`);
      return null;
    }
    if (parentPathHasSymlink(packagingRoot, file)) {
      problems.push(`symlink in artifact path: ${file}`);
      return null;
    }
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      problems.push(`missing artifact file ${file}`);
      return null;
    }
    if (stat.isSymbolicLink()) {
      problems.push(`symlinked artifact not allowed: ${file}`);
      return null;
    }
    const containment = assertContainedRealPath(packagingRootReal, path);
    if (containment) {
      problems.push(`artifact path ${containment}: ${file}`);
      return null;
    }
    return path;
  };

  const sumFiles = new Set(sums.keys());
  const inventoryFiles = new Set(inventoryByFile.keys());
  for (const file of sumFiles) {
    if (!inventoryFiles.has(file)) {
      problems.push(`SHA256SUMS lists ${file} but inventory.json does not`);
    }
  }
  for (const file of inventoryFiles) {
    if (!sumFiles.has(file)) {
      problems.push(`inventory.json lists ${file} but SHA256SUMS does not`);
    }
  }

  for (const [file, expected] of sums) {
    const path = resolveArtifact(file);
    if (!path) continue;
    try {
      const onDisk = sha256File(path);
      if (onDisk !== expected) {
        problems.push(`checksum mismatch for ${file} (SHA256SUMS)`);
      }
    } catch {
      problems.push(`missing artifact file ${file}`);
      continue;
    }
    const recorded = inventoryByFile.get(file);
    if (recorded && recorded.sha256 !== expected) {
      problems.push(`inventory.json hash for ${file} disagrees with SHA256SUMS`);
    }
    if (recorded) {
      try {
        const bytes = statSync(path).size;
        if (recorded.bytes !== bytes) {
          problems.push(
            `inventory.json size for ${file} is ${recorded.bytes}, file is ${bytes} bytes`,
          );
        }
      } catch {
        /* missing file already reported */
      }
    }
  }

  if (!sums.has('provenance.json')) {
    problems.push('SHA256SUMS does not include provenance.json');
  }

  if (sums.has('sbom.cdx.json')) {
    const sbomPath = resolveArtifact('sbom.cdx.json');
    if (!sbomPath) {
      /* resolveArtifact already reported a problem */
    } else {
      try {
        const bom = JSON.parse(readFileSync(sbomPath, 'utf8'));
        if (bom.bomFormat !== 'CycloneDX') problems.push('sbom.cdx.json is not CycloneDX');
        if (!Array.isArray(bom.components) || bom.components.length === 0) {
          problems.push('sbom.cdx.json has no components');
        }
        const cliVersion = bom.metadata?.component?.version;
        if (cliVersion && cliVersion !== provenance.version) {
          problems.push(
            `SBOM CLI version ${cliVersion} disagrees with provenance ${provenance.version}`,
          );
        }
      } catch (error) {
        problems.push(`sbom.cdx.json: ${error.message}`);
      }
    }
  } else {
    problems.push('SHA256SUMS does not include sbom.cdx.json');
  }

  const cliTar = `journey-cli-${provenance.version}.tar.gz`;
  const cliZip = `journey-cli-${provenance.version}.zip`;
  const hasCliTar = sums.has(cliTar);
  const hasCliZip = sums.has(cliZip);
  if (hasCliTar && hasCliZip) {
    problems.push(`SHA256SUMS lists both CLI archives ${cliTar} and ${cliZip}`);
  } else if (!hasCliTar && !hasCliZip) {
    problems.push(`SHA256SUMS does not include CLI archive (${cliTar} or ${cliZip})`);
  }

  const sourceArchive = `journey-${provenance.version}-source.tar.gz`;
  if (!sums.has(sourceArchive)) {
    problems.push(`SHA256SUMS does not include source archive ${sourceArchive}`);
  }

  for (const tarball of requiredWorkspaceTarballPaths(provenance.version)) {
    if (!sums.has(tarball)) {
      problems.push(`SHA256SUMS does not include workspace tarball ${tarball}`);
    }
  }

  for (const onDisk of walkPackagingFiles(packagingRootReal, cliDirName)) {
    if (!sums.has(onDisk)) {
      problems.push(`distributable file ${onDisk} is not listed in SHA256SUMS`);
    }
  }

  if (options.verifySourceArchive !== false) {
    const sourceEntry = sums.has(sourceArchive) ? sourceArchive : null;
    if (sourceEntry && options.gitDir) {
      const prefix = `journey-${provenance.version}/`;
      const archiveHash = gitArchiveSha256(options.gitDir, provenance.gitCommit, prefix);
      if (archiveHash === null) {
        problems.push('could not compute git archive hash (is git available?)');
      } else {
        const expected = sums.get(sourceEntry);
        if (archiveHash !== expected) {
          problems.push(
            `source archive hash does not match git archive at ${provenance.gitCommit} (prefix ${prefix})`,
          );
        }
      }
    }
  }

  return problems;
}

function gitArchiveSha256(cwd, commit, prefix) {
  const result = spawnSync('git', ['archive', '--format=tar.gz', `--prefix=${prefix}`, commit], {
    cwd,
    encoding: 'buffer',
    maxBuffer: 1024 * 1024 * 256,
  });
  if (result.status !== 0 || !result.stdout) return null;
  return sha256Buffer(result.stdout);
}
