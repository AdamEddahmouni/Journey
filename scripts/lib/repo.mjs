import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Repository root: the scripts are always run from it (pnpm scripts, hooks, CI). */
export const root = process.cwd();

export const read = (path) => readFileSync(join(root, path), 'utf8');

export const exists = (path) => existsSync(join(root, path));

/**
 * Version manifests in lockstep: the root and every workspace package.
 * Independent per-package versioning would need a documented reason.
 */
export function manifests() {
  const list = ['package.json'];
  for (const group of ['apps', 'packages']) {
    const directory = join(root, group);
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

export function coreVersion() {
  const match = CORE_VERSION.exec(read(CORE_VERSION_FILE));
  return match ? match[1] : null;
}

export function setCoreVersion(version) {
  const path = join(root, CORE_VERSION_FILE);
  writeFileSync(
    path,
    read(CORE_VERSION_FILE).replace(CORE_VERSION, `export const CORE_VERSION = '${version}'`),
  );
}

export function productVersion() {
  return JSON.parse(read('package.json')).version;
}

/**
 * The shields.io version badge in README.md: `version-v<version>-<hex color>`.
 * A dash inside a version is doubled (`v0.2.0--rc.1`), so the color stays the
 * last dash segment and a pre-release still parses.
 */
export const README_BADGE =
  /version-v(\d+\.\d+\.\d+(?:--[0-9A-Za-z.]+)?)-([0-9A-Fa-f]{6}\?labelColor)/;

export function readmeVersion() {
  const match = README_BADGE.exec(read('README.md'));
  return match ? match[1].replaceAll('--', '-') : null;
}

export function setReadmeVersion(version) {
  const encoded = version.replaceAll('-', '--');
  const text = read('README.md');
  writeFileSync(join(root, 'README.md'), text.replace(README_BADGE, `version-v${encoded}-$2`));
}

/** Every version source that must agree, as `{ source, version }` entries. */
export function versionSources() {
  const sources = manifests().map((path) => ({
    source: path,
    version: JSON.parse(read(path)).version,
  }));
  if (exists('.release-please-manifest.json')) {
    sources.push({
      source: '.release-please-manifest.json',
      version: JSON.parse(read('.release-please-manifest.json'))['.'],
    });
  }
  sources.push({ source: CORE_VERSION_FILE, version: coreVersion() });
  sources.push({ source: 'README.md (version badge)', version: readmeVersion() });
  return sources;
}
