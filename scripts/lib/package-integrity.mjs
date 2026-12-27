import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SHA256SUMS_LINE = /^([a-f0-9]{64})\s{2}(.+)$/;

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(path) {
  return sha256Buffer(readFileSync(path));
}

/** Parse GNU-style `SHA256SUMS` (two spaces before the filename). */
export function parseSha256Sums(text) {
  const entries = new Map();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = SHA256SUMS_LINE.exec(line);
    if (!match) throw new Error(`invalid SHA256SUMS line: ${line}`);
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
  if (!document?.version || typeof document.version !== 'string') {
    throw new Error('provenance.json is missing version');
  }
  return document;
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

  const inventoryByFile = new Map(inventory.artifacts.map((entry) => [entry.file, entry]));
  if (inventoryByFile.size !== inventory.artifacts.length) {
    problems.push('inventory.json lists duplicate artifact paths');
  }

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
    const path = join(packagingDir, file);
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
      const path = join(packagingDir, file);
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

  if (options.verifySourceArchive !== false) {
    const sourceEntry = [...sums.keys()].find((name) => /-source\.tar\.gz$/.test(name));
    if (!sourceEntry) {
      problems.push('no journey-*-source.tar.gz artifact in SHA256SUMS');
    } else if (options.gitDir) {
      const match = /^journey-(.+)-source\.tar\.gz$/.exec(sourceEntry);
      const archiveVersion = match?.[1];
      if (archiveVersion && archiveVersion !== provenance.version) {
        problems.push(
          `source archive version ${archiveVersion} disagrees with provenance ${provenance.version}`,
        );
      }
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

/** Stream a file hash (for large archives) without loading entirely into memory. */
export function sha256FileStream(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}
