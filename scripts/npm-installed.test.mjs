import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  assertInstalledMatchesPinned,
  buildNpmSbom,
  collectInstalledPackages,
  compareGraphs,
  dedupeFindings,
  formatFindings,
  graphDigest,
  licenseOf,
  packageNameFromLockPath,
  readShrinkwrapGraph,
  scanOsv,
} from './lib/npm-installed.mjs';

const roots = [];

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'journey-npm-installed-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

function shrinkwrap(packages, overrides = {}) {
  return {
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'journey-demo',
        version: '0.4.0',
        dependencies: { alpha: '1.0.0' },
      },
      'node_modules/alpha': {
        version: '1.0.0',
        resolved: 'https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz',
        integrity: 'sha512-alpha',
      },
      ...packages,
    },
    ...overrides,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('packageNameFromLockPath', () => {
  it('reads scoped, unscoped and nested lock paths', () => {
    expect(packageNameFromLockPath('node_modules/alpha')).toBe('alpha');
    expect(packageNameFromLockPath('node_modules/@scope/beta')).toBe('@scope/beta');
    expect(packageNameFromLockPath('node_modules/alpha/node_modules/@scope/beta')).toBe(
      '@scope/beta',
    );
    expect(packageNameFromLockPath('')).toBeNull();
    expect(packageNameFromLockPath('other/alpha')).toBeNull();
  });
});

describe('licenseOf', () => {
  it('accepts string and object license declarations', () => {
    expect(licenseOf({ license: 'MIT' })).toBe('MIT');
    expect(licenseOf({ license: { type: 'Apache-2.0' } })).toBe('Apache-2.0');
    expect(licenseOf({ license: '' })).toBeNull();
    expect(licenseOf({})).toBeNull();
  });
});

describe('collectInstalledPackages', () => {
  it('walks scoped and nested packages, skips excluded roots and symlinks', () => {
    const root = fixture({
      'node_modules/alpha/package.json': JSON.stringify({
        name: 'alpha',
        version: '1.0.0',
        license: 'MIT',
      }),
      'node_modules/@scope/beta/package.json': JSON.stringify({
        name: '@scope/beta',
        version: '2.0.0',
        license: { type: 'Apache-2.0' },
      }),
      'node_modules/alpha/node_modules/gamma/package.json': JSON.stringify({
        name: 'gamma',
        version: '3.0.0',
      }),
      'node_modules/journey-demo/package.json': JSON.stringify({
        name: 'journey-demo',
        version: '0.4.0',
      }),
      'node_modules/journey-demo/node_modules/delta/package.json': JSON.stringify({
        name: 'delta',
        version: '4.0.0',
      }),
      'node_modules/.bin/alpha': 'binary',
    });
    const packages = collectInstalledPackages(join(root, 'node_modules'), {
      exclude: ['journey-demo'],
    });
    expect(packages.map((entry) => `${entry.name}@${entry.version}`)).toEqual([
      '@scope/beta@2.0.0',
      'alpha@1.0.0',
      'delta@4.0.0',
      'gamma@3.0.0',
    ]);
    expect(packages.find((entry) => entry.name === 'alpha')?.license).toBe('MIT');
    expect(packages.find((entry) => entry.name === '@scope/beta')?.license).toBe('Apache-2.0');
  });

  it('returns an empty list for a missing node_modules directory', () => {
    expect(collectInstalledPackages(join(tmpdir(), 'journey-no-such-node-modules'))).toEqual([]);
  });
});

describe('readShrinkwrapGraph', () => {
  it('parses a valid registry-only pin graph', () => {
    const graph = readShrinkwrapGraph(
      shrinkwrap({
        'node_modules/@scope/beta': {
          version: '2.0.0',
          resolved: 'https://registry.npmjs.org/@scope/beta/-/beta-2.0.0.tgz',
          integrity: 'sha512-beta',
          optional: true,
        },
      }),
    );
    expect(graph.root).toEqual({ name: 'journey-demo', version: '0.4.0' });
    expect(graph.packages.map((entry) => `${entry.name}@${entry.version}`)).toEqual([
      '@scope/beta@2.0.0',
      'alpha@1.0.0',
    ]);
    expect(graph.packages.find((entry) => entry.name === '@scope/beta')?.optional).toBe(true);
  });

  it.each([
    ['a non-v3 lockfile', shrinkwrap({}, { lockfileVersion: 2 }), /lockfile v3/],
    ['a missing root', { lockfileVersion: 3, packages: {} }, /root package/],
    [
      'a link entry',
      shrinkwrap({
        'node_modules/linked': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/linked/-/linked-1.0.0.tgz',
          integrity: 'sha512-x',
          link: true,
        },
      }),
      /link entries/,
    ],
    [
      'a private workspace package',
      shrinkwrap({
        'node_modules/@journey/core': {
          version: '0.4.0',
          resolved: 'https://registry.npmjs.org/@journey/core/-/core-0.4.0.tgz',
          integrity: 'sha512-x',
        },
      }),
      /private package/,
    ],
    [
      'a non-registry tarball URL',
      shrinkwrap({
        'node_modules/beta': {
          version: '1.0.0',
          resolved: 'https://example.com/beta-1.0.0.tgz',
          integrity: 'sha512-x',
        },
      }),
      /public npm registry/,
    ],
    [
      'a missing integrity value',
      shrinkwrap({
        'node_modules/beta': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/beta/-/beta-1.0.0.tgz',
        },
      }),
      /sha512 integrity/,
    ],
    [
      'an inexact version',
      shrinkwrap({
        'node_modules/beta': {
          version: '^1.0.0',
          resolved: 'https://registry.npmjs.org/beta/-/beta-1.0.0.tgz',
          integrity: 'sha512-x',
        },
      }),
      /exact version/,
    ],
  ])('rejects %s', (_name, document, pattern) => {
    expect(() => readShrinkwrapGraph(document)).toThrow(pattern);
  });
});

describe('compareGraphs', () => {
  const pinned = [
    { name: 'alpha', version: '1.0.0' },
    { name: 'beta', version: '2.0.0' },
  ];

  it('reports names absent from the shrinkwrap as uncovered', () => {
    const result = compareGraphs(
      [
        { name: 'alpha', version: '1.0.0' },
        { name: 'gamma', version: '3.0.0' },
      ],
      pinned,
    );
    expect(result.uncovered).toEqual(['gamma@3.0.0']);
    expect(result.versionDrift).toEqual([]);
  });

  it('reports a version drift separately from uncovered names', () => {
    const result = compareGraphs([{ name: 'beta', version: '2.1.0' }], pinned);

    expect(result.uncovered).toEqual([]);
    expect(result.versionDrift).toEqual([{ name: 'beta', installed: '2.1.0', pinned: ['2.0.0'] }]);
  });

  it('fails closed on uncovered packages or version drift', () => {
    expect(() => assertInstalledMatchesPinned({ uncovered: [], versionDrift: [] })).not.toThrow();
    expect(() => assertInstalledMatchesPinned({ uncovered: ['extra@1.0.0'], versionDrift: [] })).toThrow(
      /does not cover installed packages: extra@1.0.0/,
    );
    expect(() =>
      assertInstalledMatchesPinned({
        uncovered: [],
        versionDrift: [{ name: 'beta', installed: '2.1.0', pinned: ['2.0.0'] }],
      }),
    ).toThrow(/beta@2.1.0 \(pinned 2.0.0\)/);
  });
});

describe('graphDigest', () => {
  it('is stable across order, duplicates and versions', () => {
    const first = graphDigest([
      { name: 'b', version: '1.0.0' },
      { name: 'a', version: '1.0.0' },
      { name: 'a', version: '1.0.0' },
    ]);
    const second = graphDigest([
      { name: 'a', version: '1.0.0' },
      { name: 'b', version: '1.0.0' },
    ]);
    expect(first).toBe(second);
    expect(first).not.toBe(graphDigest([{ name: 'a', version: '1.0.1' }]));
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('scanOsv', () => {
  const packages = [
    { name: 'minimatch', version: '11.0.24' },
    { name: 'glob', version: '14.0.8' },
  ];

  function response(body, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  }

  it('queries the batch endpoint and reports advisories', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return response({
        results: [
          {},
          {
            vulns: [
              { id: 'GHSA-test-0001', summary: 'test advisory' },
              { id: 'GHSA-test-0001', summary: 'test advisory' },
            ],
          },
        ],
      });
    };
    const findings = await scanOsv(packages, { fetchImpl });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.osv.dev/v1/querybatch');
    expect(calls[0].body.queries).toEqual([
      { package: { ecosystem: 'npm', name: 'glob' }, version: '14.0.8' },
      { package: { ecosystem: 'npm', name: 'minimatch' }, version: '11.0.24' },
    ]);
    expect(findings).toEqual([
      {
        package: 'minimatch',
        version: '11.0.24',
        id: 'GHSA-test-0001',
        summary: 'test advisory',
      },
    ]);
  });

  it('returns no findings for an empty result set', async () => {
    const fetchImpl = async () => response({ results: [{}, {}] });
    expect(await scanOsv(packages, { fetchImpl })).toEqual([]);
  });

  it('retries transient failures and then succeeds', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls === 1) return response({}, 503);
      return response({ results: [{}, {}] });
    };
    await expect(scanOsv(packages, { fetchImpl, retries: 1, retryDelayMs: 0 })).resolves.toEqual(
      [],
    );
    expect(calls).toBe(2);
  });

  it('fails closed on a permanent HTTP error without retrying', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return response({}, 403);
    };
    await expect(scanOsv(packages, { fetchImpl, retries: 3, retryDelayMs: 0 })).rejects.toThrow(
      /Could not scan 2 package\(s\) with OSV: OSV query failed with HTTP 403/,
    );
    expect(calls).toBe(1);
  });

  it('rejects a malformed response instead of treating it as clean', async () => {
    const fetchImpl = async () => response({ results: [{}] });
    await expect(scanOsv(packages, { fetchImpl, retries: 0, retryDelayMs: 0 })).rejects.toThrow(
      /malformed response/,
    );
  });

  it('rejects a vulnerability entry without an id', async () => {
    const fetchImpl = async () => response({ results: [{ vulns: [{ summary: 'no id' }] }, {}] });
    await expect(scanOsv(packages, { fetchImpl, retries: 0, retryDelayMs: 0 })).rejects.toThrow(
      /without an id/,
    );
  });

  it('splits large graphs into bounded batches', async () => {
    const many = Array.from({ length: 5 }, (_, index) => ({
      name: `pkg-${index}`,
      version: '1.0.0',
    }));
    const sizes = [];
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body);
      sizes.push(body.queries.length);
      return response({ results: body.queries.map(() => ({})) });
    };
    await scanOsv(many, { fetchImpl, batchSize: 2 });
    expect(sizes).toEqual([2, 2, 1]);
  });
});

describe('findings formatting', () => {
  it('deduplicates and formats findings', () => {
    const findings = dedupeFindings([
      { package: 'b', version: '1.0.0', id: 'X' },
      { package: 'a', version: '2.0.0', id: 'Y', summary: 'summary text' },
      { package: 'b', version: '1.0.0', id: 'X' },
    ]);
    expect(findings.map((entry) => entry.id)).toEqual(['Y', 'X']);
    expect(formatFindings(findings)).toBe('- a@2.0.0: Y - summary text\n- b@1.0.0: X');
  });
});

describe('buildNpmSbom', () => {
  it('builds sorted CycloneDX components with npm purls and licenses', () => {
    const sbom = buildNpmSbom({
      name: 'journey-demo',
      version: '0.4.0',
      license: 'Apache-2.0',
      packages: [
        { name: 'zod', version: '4.6.7', license: 'MIT' },
        { name: '@scope/beta', version: '2.0.0', license: 'MIT OR Apache-2.0' },
      ],
    });
    expect(sbom.bomFormat).toBe('CycloneDX');
    expect(sbom.specVersion).toBe('1.5');
    expect(sbom.metadata.component).toMatchObject({
      name: 'journey-demo',
      version: '0.4.0',
      licenses: [{ license: { id: 'Apache-2.0' } }],
    });
    expect(sbom.metadata.properties).toEqual([{ name: 'journey:distribution', value: 'npm' }]);
    expect(sbom.components.map((component) => component.name)).toEqual(['@scope/beta', 'zod']);
    expect(sbom.components[0]).toMatchObject({
      'bom-ref': 'pkg:npm/%40scope/beta@2.0.0',
      purl: 'pkg:npm/%40scope/beta@2.0.0',
      licenses: [{ expression: 'MIT OR Apache-2.0' }],
    });
    expect(sbom.components[1]).toMatchObject({
      purl: 'pkg:npm/zod@4.6.7',
      licenses: [{ license: { id: 'MIT' } }],
    });
  });
});
