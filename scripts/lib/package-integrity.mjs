import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, lstatSync, realpathSync } from 'node:fs';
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

function walkPackagingFiles(packagingDir, cliPrefix) {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (path.startsWith(cliPrefix + sep) || path === cliPrefix) continue;
        walk(path);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const rel = relative(packagingDir, path).split('\\').join('/');
      if (isDistributableArtifactPath(rel)) found.push(rel);
    }
  };
  walk(packagingDir);
  return found.sort();
}

function resolveWithinRoot(packagingRoot, file) {
  const path = resolve(packagingRoot, file);
  if (path !== packagingRoot && !path.startsWith(packagingRoot + sep)) {
    return { ok: false, path: null };
  }
  return { ok: true, path };
}

/**
 * @returns {string[]} human-readable problems; empty means OK
 */
export function verifyPackagingDirectory(packagingDir, options = {}) {
  const problems = [];
  const sumsPath = join(packagingDir, 'SHA256SUMS');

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
    inventory = readInventory(packagingDir);
  } catch (error) {
    problems.push(`inventory.json: ${error.message}`);
    return problems;
  }
  try {
    provenance = readProvenance(packagingDir);
  } catch (error) {
    problems.push(`provenance.json: ${error.message}`);
    return problems;
  }

  const expectedCommit = options.gitCommit ?? null;
  if (expectedCommit && provenance.gitCommit !== expectedCommit) {
    problems.push(
      `provenance gitCommit ${provenance.gitCommit} does not match expected ${expectedCommit}`,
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

  const packagingRoot = resolve(packagingDir);
  const cliDirName = `journey-cli-${provenance.version}`;
  const cliPrefix = join(packagingRoot, cliDirName);

  const resolveArtifact = (file) => {
    const { ok, path } = resolveWithinRoot(packagingRoot, file);
    if (!ok) {
      problems.push(`artifact path escapes packaging directory: ${file}`);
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
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      problems.push(`missing artifact file ${file}`);
      continue;
    }
    if (stat.isSymbolicLink()) {
      let resolved;
      try {
        resolved = realpathSync(path);
      } catch {
        problems.push(`broken symlink artifact: ${file}`);
        continue;
      }
      if (resolved !== packagingRoot && !resolved.startsWith(packagingRoot + sep)) {
        problems.push(`symlinked artifact escapes packaging directory: ${file}`);
        continue;
      }
    }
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

  const sbomPath = join(packagingDir, 'sbom.cdx.json');
  if (sums.has('sbom.cdx.json')) {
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
  } else {
    problems.push('SHA256SUMS does not include sbom.cdx.json');
  }

  const cliArchive = `journey-cli-${provenance.version}.tar.gz`;
  if (!sums.has(cliArchive)) {
    problems.push(`SHA256SUMS does not include CLI archive ${cliArchive}`);
  }

  const sourceArchive = `journey-${provenance.version}-source.tar.gz`;
  if (!sums.has(sourceArchive)) {
    problems.push(`SHA256SUMS does not include source archive ${sourceArchive}`);
  }

  const tarballEntries = [...sums.keys()].filter(
    (name) => name.startsWith('tarballs/') && name.endsWith('.tgz'),
  );
  if (tarballEntries.length === 0) {
    problems.push('SHA256SUMS does not include any tarballs/*.tgz package');
  }

  for (const onDisk of walkPackagingFiles(packagingDir, cliPrefix)) {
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
