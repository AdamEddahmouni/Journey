import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Repository root: the scripts are always run from it (pnpm scripts, hooks, CI). */
export const root = process.cwd();

export const read = (path, rootDir = root) => readFileSync(join(rootDir, path), 'utf8');

export const exists = (path, rootDir = root) => existsSync(join(rootDir, path));

/**
 * Version manifests in lockstep: the root and every workspace package.
 * Independent per-package versioning would need a documented reason.
 */
export function manifests(rootDir = root) {
  const list = ['package.json'];
  for (const group of ['apps', 'packages']) {
    const directory = join(rootDir, group);
    if (!existsSync(directory)) continue;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(directory, entry.name, 'package.json'))) {
        list.push(`${group}/${entry.name}/package.json`);
      }
    }
  }
  return list.sort();
}

export const CORE_VERSION_FILE = 'packages/core/src/index.ts';

const CORE_VERSION = /export const CORE_VERSION = '([^']+)'/;

export function coreVersion(rootDir = root) {
  const match = CORE_VERSION.exec(read(CORE_VERSION_FILE, rootDir));
  return match ? match[1] : null;
}

export function setCoreVersion(version, rootDir = root) {
  const path = join(rootDir, CORE_VERSION_FILE);
  writeFileSync(
    path,
    read(CORE_VERSION_FILE, rootDir).replace(
      CORE_VERSION,
      `export const CORE_VERSION = '${version}'`,
    ),
  );
}

export function productVersion(rootDir = root) {
  return JSON.parse(read('package.json', rootDir)).version;
}

/**
 * The shields.io version badge in README.md: `version-v<version>-<hex color>`.
 * A dash inside a version is doubled (`v0.2.0--rc.1`), so the color stays the
 * last dash segment and a pre-release still parses.
 */
export const README_BADGE =
  /version-v(\d+\.\d+\.\d+(?:--[0-9A-Za-z.]+)?)-([0-9A-Fa-f]{6}\?labelColor)/;

export function readmeVersion(rootDir = root) {
  const match = README_BADGE.exec(read('README.md', rootDir));
  return match ? match[1].replaceAll('--', '-') : null;
}

export function setReadmeVersion(version, rootDir = root) {
  const encoded = version.replaceAll('-', '--');
  const text = read('README.md', rootDir);
  writeFileSync(join(rootDir, 'README.md'), text.replace(README_BADGE, `version-v${encoded}-$2`));
}

/** Every version source that must agree, as `{ source, version }` entries. */
export function versionSources(rootDir = root) {
  const sources = manifests(rootDir).map((path) => ({
    source: path,
    version: JSON.parse(read(path, rootDir)).version,
  }));
  if (exists('.release-please-manifest.json', rootDir)) {
    sources.push({
      source: '.release-please-manifest.json',
      version: JSON.parse(read('.release-please-manifest.json', rootDir))['.'],
    });
  }
  sources.push({ source: CORE_VERSION_FILE, version: coreVersion(rootDir) });
  sources.push({ source: 'README.md (version badge)', version: readmeVersion(rootDir) });
  return sources;
}
