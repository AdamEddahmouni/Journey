/** Inspect an installed npm distribution and scan its resolved graph with OSV. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const OSV_BATCH_URL = 'https://api.osv.dev/v1/querybatch';
const OSV_BATCH_SIZE = 500;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';

/** License identifier from a package manifest or lock entry, or null. */
export function licenseOf(entry) {
  const value = entry?.license;
  if (typeof value === 'string' && value.trim() !== '') return value;
  if (
    value &&
    typeof value === 'object' &&
    typeof value.type === 'string' &&
    value.type.trim() !== ''
  ) {
    return value.type;
  }
  return null;
}

/** Package name from an npm lock path such as `node_modules/@scope/name`. */
export function packageNameFromLockPath(path) {
  const marker = 'node_modules/';
  const index = path.lastIndexOf(marker);
  if (index === -1) return null;
  const rest = path.slice(index + marker.length);
  const segments = rest.split('/');
  if (rest.startsWith('@')) {
    return segments.length >= 2 && segments[1] ? `${segments[0]}/${segments[1]}` : null;
  }
  return segments[0] || null;
}

/**
 * Walk an installed `node_modules` tree and return each resolved third-party
 * package once. Nested `node_modules` directories are included; symlinks are
 * not followed so a linked checkout cannot pull in unrelated files.
 */
export function collectInstalledPackages(nodeModulesDir, { exclude = [] } = {}) {
  const skipped = new Set(exclude);
  const packages = new Map();
  if (!existsSync(nodeModulesDir)) return [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === '.bin') continue;
      const path = join(directory, entry.name);
      if (entry.name.startsWith('@')) {
        walk(path);
        continue;
      }
      const manifestPath = join(path, 'package.json');
      if (!existsSync(manifestPath)) continue;
      let manifest;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      } catch {
        continue;
      }
      if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string') continue;
      if (!skipped.has(manifest.name)) {
        const key = `${manifest.name}@${manifest.version}`;
        if (!packages.has(key)) {
          packages.set(key, {
            name: manifest.name,
            version: manifest.version,
            license: licenseOf(manifest),
            path,
          });
        }
      }
      const nested = join(path, 'node_modules');
      if (existsSync(nested)) walk(nested);
    }
  };
  walk(nodeModulesDir);
  return [...packages.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

/**
 * Validate an `npm-shrinkwrap.json` v3 document and return the pinned
 * third-party graph. Every entry must come from the public npm registry with
 * an exact version and sha512 integrity; private workspace packages and links
 * are rejected so a published tarball cannot reference unbundled code.
 */
export function readShrinkwrapGraph(shrinkwrap) {
  if (
    !shrinkwrap ||
    typeof shrinkwrap !== 'object' ||
    shrinkwrap.lockfileVersion !== 3 ||
    !shrinkwrap.packages ||
    typeof shrinkwrap.packages !== 'object'
  ) {
    throw new Error('npm-shrinkwrap.json must be a lockfile v3 document with packages');
  }
  const root = shrinkwrap.packages[''];
  if (!root || typeof root.name !== 'string' || typeof root.version !== 'string') {
    throw new Error('npm-shrinkwrap.json has no root package entry');
  }
  const packages = new Map();
  for (const [path, entry] of Object.entries(shrinkwrap.packages)) {
    if (path === '') continue;
    if (!path.startsWith('node_modules/') || !entry || typeof entry !== 'object') {
      throw new Error(`Unexpected npm-shrinkwrap.json entry: ${path}`);
    }
    if (entry.link) {
      throw new Error(`npm-shrinkwrap.json must not contain link entries: ${path}`);
    }
    const name = typeof entry.name === 'string' ? entry.name : packageNameFromLockPath(path);
    if (!name) {
      throw new Error(`Cannot resolve package name from npm-shrinkwrap.json entry: ${path}`);
    }
    if (name === 'journey-demo' || name.startsWith('@journey/')) {
      throw new Error(`npm-shrinkwrap.json contains a private package: ${name}`);
    }
    if (typeof entry.version !== 'string' || !EXACT_VERSION.test(entry.version)) {
      throw new Error(`npm-shrinkwrap.json entry has no exact version: ${path}`);
    }
    if (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(PUBLIC_REGISTRY)) {
      throw new Error(
        `npm-shrinkwrap.json entry is not resolved from the public npm registry: ${path}`,
      );
    }
    if (typeof entry.integrity !== 'string' || !entry.integrity.startsWith('sha512-')) {
      throw new Error(`npm-shrinkwrap.json entry has no sha512 integrity: ${path}`);
    }
    const key = `${name}@${entry.version}`;
    if (!packages.has(key)) {
      packages.set(key, {
        name,
        version: entry.version,
        license: licenseOf(entry),
        path,
        resolved: entry.resolved,
        integrity: entry.integrity,
        optional: entry.optional === true,
      });
    }
  }
  return {
    lockfileVersion: shrinkwrap.lockfileVersion,
    root: { name: root.name, version: root.version },
    packages: [...packages.values()].sort(
      (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
    ),
  };
}

/**
 * Compare the actually installed package names/versions with the pinned
 * shrinkwrap graph. A package name absent from the shrinkwrap is uncovered;
 * a version difference is reported separately because a local tarball install
 * has no registry `_hasShrinkwrap` metadata and resolves ranges fresh.
 * `assertInstalledMatchesPinned` fails closed on either case before metadata
 * is written, because the SBOM and provenance describe the pinned graph.
 */
export function compareGraphs(installed, pinned) {
  const pinnedNames = new Set(pinned.map((entry) => entry.name));
  const pinnedVersions = new Set(pinned.map((entry) => `${entry.name}@${entry.version}`));
  return {
    uncovered: installed
      .filter((entry) => !pinnedNames.has(entry.name))
      .map((entry) => `${entry.name}@${entry.version}`),
    versionDrift: installed
      .filter(
        (entry) =>
          pinnedNames.has(entry.name) && !pinnedVersions.has(`${entry.name}@${entry.version}`),
      )
      .map((entry) => ({
        name: entry.name,
        installed: entry.version,
        pinned: [
          ...new Set(
            pinned.filter((candidate) => candidate.name === entry.name).map((c) => c.version),
          ),
        ].sort(),
      })),
  };
}

/** Fail when the installed graph is uncovered or differs from the shrinkwrap pins. */
export function assertInstalledMatchesPinned(comparison) {
  if (comparison.uncovered.length > 0) {
    throw new Error(
      `npm-shrinkwrap.json does not cover installed packages: ${comparison.uncovered.join(', ')}`,
    );
  }
  if (comparison.versionDrift.length > 0) {
    throw new Error(
      'Installed packages differ from npm-shrinkwrap.json pins: ' +
        comparison.versionDrift
          .map((entry) => `${entry.name}@${entry.installed} (pinned ${entry.pinned.join(', ')})`)
          .join('; '),
    );
  }
}

/** Stable sha256 over the sorted `name@version` set of a graph. */
export function graphDigest(packages) {
  const entries = [...new Set(packages.map((entry) => `${entry.name}@${entry.version}`))].sort();
  const hash = createHash('sha256');
  for (const entry of entries) hash.update(`${entry}\n`);
  return hash.digest('hex');
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function sha512Integrity(value) {
  return `sha512-${createHash('sha512').update(value).digest('base64')}`;
}

/** Deduplicate findings by package, version and advisory id. */
export function dedupeFindings(findings) {
  const unique = new Map(
    findings.map((finding) => [`${finding.package}@${finding.version}:${finding.id}`, finding]),
  );
  return [...unique.values()].sort(
    (a, b) =>
      a.package.localeCompare(b.package) ||
      a.version.localeCompare(b.version) ||
      a.id.localeCompare(b.id),
  );
}

export function formatFindings(findings) {
  return findings
    .map(
      (finding) =>
        `- ${finding.package}@${finding.version}: ${finding.id}` +
        (finding.summary ? ` - ${finding.summary}` : ''),
    )
    .join('\n');
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function queryOsvBatch(chunk, { fetchImpl, url, retries, retryDelayMs, timeoutMs }) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          queries: chunk.map((entry) => ({
            package: { ecosystem: 'npm', name: entry.name },
            version: entry.version,
          })),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const message = `OSV query failed with HTTP ${response.status}`;
        if (response.status >= 500 || response.status === 429) {
          lastError = new Error(message);
        } else {
          throw Object.assign(new Error(message), { permanent: true });
        }
      } else {
        const body = await response.json();
        if (!body || !Array.isArray(body.results) || body.results.length !== chunk.length) {
          throw new Error('OSV query returned a malformed response');
        }
        return body.results;
      }
    } catch (error) {
      if (error && error.permanent) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
    }
    if (attempt < retries) await delay(retryDelayMs * 2 ** attempt);
  }
  throw lastError ?? new Error('OSV query failed');
}

/**
 * Query OSV for every `name@version` pair. Transient failures (network, 429,
 * 5xx) are retried with backoff; permanent errors and malformed responses fail
 * closed. Returns sorted findings; an empty array means no known advisories.
 */
export async function scanOsv(packages, options = {}) {
  const {
    fetchImpl = fetch,
    url = OSV_BATCH_URL,
    retries = 3,
    retryDelayMs = 500,
    timeoutMs = 30_000,
    batchSize = OSV_BATCH_SIZE,
  } = options;
  const unique = [
    ...new Map(
      packages.map((entry) => [
        `${entry.name}@${entry.version}`,
        { name: entry.name, version: entry.version },
      ]),
    ).values(),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const findings = [];
  for (let offset = 0; offset < unique.length; offset += batchSize) {
    const chunk = unique.slice(offset, offset + batchSize);
    let results;
    try {
      results = await queryOsvBatch(chunk, {
        fetchImpl,
        url,
        retries,
        retryDelayMs,
        timeoutMs,
      });
    } catch (error) {
      throw new Error(
        `Could not scan ${chunk.length} package(s) with OSV: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    results.forEach((result, index) => {
      const { name, version } = chunk[index];
      for (const vuln of result?.vulns ?? []) {
        if (typeof vuln?.id !== 'string' || vuln.id === '') {
          throw new Error(`OSV returned a vulnerability without an id for ${name}@${version}`);
        }
        findings.push({
          package: name,
          version,
          id: vuln.id,
          ...(typeof vuln.summary === 'string' && vuln.summary !== ''
            ? { summary: vuln.summary }
            : {}),
        });
      }
    });
  }
  return dedupeFindings(findings);
}

function licenseEntry(license) {
  if (!license) return undefined;
  return /[\s()]| OR | AND /.test(license) ? { expression: license } : { license: { id: license } };
}

/** Build a CycloneDX 1.5 SBOM for the pinned npm distribution graph. */
export function buildNpmSbom({ name, version, license, packages, tool = 'npm-artifact' }) {
  const components = [...packages]
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
    .map((entry) => {
      const purl = `pkg:npm/${entry.name.replaceAll('@', '%40')}@${entry.version}`;
      const component = {
        type: 'library',
        'bom-ref': purl,
        name: entry.name,
        version: entry.version,
        purl,
      };
      const licenses = licenseEntry(entry.license);
      if (licenses) component.licenses = [licenses];
      return component;
    });
  const rootLicense = licenseEntry(license);
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: [{ vendor: 'Journey', name: tool, version: '1' }],
      component: {
        type: 'application',
        'bom-ref': `pkg:npm/${name}@${version}`,
        name,
        version,
        ...(rootLicense ? { licenses: [rootLicense] } : {}),
      },
      properties: [{ name: 'journey:distribution', value: 'npm' }],
    },
    components,
  };
}
