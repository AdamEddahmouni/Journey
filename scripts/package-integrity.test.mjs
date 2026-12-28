import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  assertSafeArtifactPath,
  parseSha256Sums,
  sha256Buffer,
  verifyPackagingDirectory,
} from './lib/package-integrity.mjs';

const COMMIT = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

const roots = [];

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'journey-packaging-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('parseSha256Sums', () => {
  it('parses GNU-style lines', () => {
    const digest = 'a'.repeat(64);
    const map = parseSha256Sums(`${digest}  file.tar.gz\n`);
    expect(map.get('file.tar.gz')).toBe(digest);
  });

  it('rejects single-space separators', () => {
    const digest = 'b'.repeat(64);
    expect(() => parseSha256Sums(`${digest} file.tar.gz\n`)).toThrow(/invalid SHA256SUMS/);
  });

  it('rejects duplicate artifact lines', () => {
    const digest = 'c'.repeat(64);
    const body = `${digest}  same.tar.gz\n${digest}  same.tar.gz\n`;
    expect(() => parseSha256Sums(body)).toThrow(/duplicate SHA256SUMS/);
  });
});

describe('assertSafeArtifactPath', () => {
  it('rejects absolute and traversal paths', () => {
    expect(() => assertSafeArtifactPath('/etc/passwd')).toThrow(/absolute/);
    expect(() => assertSafeArtifactPath('../outside.tar.gz')).toThrow(/traversal/);
    expect(() => assertSafeArtifactPath('nested/../../x')).toThrow(/traversal/);
    expect(() => assertSafeArtifactPath('C:\\temp\\x')).toThrow(/invalid/);
    expect(() => assertSafeArtifactPath('./artifact.txt')).toThrow(/invalid/);
    expect(() => assertSafeArtifactPath('artifact//file.txt')).toThrow(/invalid/);
  });
});

describe('verifyPackagingDirectory', () => {
  it('reports missing files and hash mismatches', () => {
    const content = 'payload';
    const hash = createHash('sha256').update(content).digest('hex');
    const sbom = JSON.stringify({
      bomFormat: 'CycloneDX',
      components: [{ name: 'x', version: '1' }],
      metadata: { component: { version: '1.0.0' } },
    });
    const sbomHash = createHash('sha256').update(sbom).digest('hex');
    const provenance = JSON.stringify({ version: '1.0.0', gitCommit: COMMIT });
    const provenanceHash = createHash('sha256').update(provenance).digest('hex');
    const dir = fixture({
      'artifact.txt': content,
      'sbom.cdx.json': sbom,
      'provenance.json': provenance,
      SHA256SUMS:
        [
          `${hash}  artifact.txt`,
          `${sbomHash}  sbom.cdx.json`,
          `${provenanceHash}  provenance.json`,
        ].join('\n') + '\n',
      'inventory.json': JSON.stringify({
        version: '1.0.0',
        artifacts: [
          { file: 'artifact.txt', bytes: content.length, sha256: hash },
          { file: 'sbom.cdx.json', bytes: Buffer.byteLength(sbom), sha256: sbomHash },
          { file: 'provenance.json', bytes: Buffer.byteLength(provenance), sha256: provenanceHash },
        ],
      }),
    });

    expect(verifyPackagingDirectory(dir, { verifySourceArchive: false })).toEqual([]);

    writeFileSync(join(dir, 'artifact.txt'), 'tampered');
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems.some((entry) => entry.includes('checksum mismatch'))).toBe(true);
  });

  it('requires inventory and SHA256SUMS to list the same artifacts', () => {
    const hash = sha256Buffer('x');
    const dir = fixture({
      'a.txt': 'x',
      SHA256SUMS: `${hash}  a.txt\n`,
      'inventory.json': JSON.stringify({
        version: '0.0.0',
        artifacts: [{ file: 'b.txt', bytes: 1, sha256: hash }],
      }),
      'provenance.json': JSON.stringify({ version: '0.0.0', gitCommit: COMMIT }),
      'sbom.cdx.json': JSON.stringify({
        bomFormat: 'CycloneDX',
        components: [{}],
        metadata: { component: { version: '0.0.0' } },
      }),
    });
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems.length).toBeGreaterThan(0);
  });

  it('rejects invalid provenance commit ids', () => {
    const hash = sha256Buffer('x');
    const dir = fixture({
      'a.txt': 'x',
      SHA256SUMS: `${hash}  a.txt\n`,
      'inventory.json': JSON.stringify({
        version: '0.0.0',
        artifacts: [{ file: 'a.txt', bytes: 1, sha256: hash }],
      }),
      'provenance.json': JSON.stringify({ version: '0.0.0', gitCommit: 'not-a-commit' }),
    });
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems.some((entry) => entry.includes('gitCommit'))).toBe(true);
  });

  it('rejects unsafe inventory paths', () => {
    const hash = sha256Buffer('x');
    const dir = fixture({
      'a.txt': 'x',
      SHA256SUMS: `${hash}  a.txt\n`,
      'inventory.json': JSON.stringify({
        version: '0.0.0',
        artifacts: [{ file: '../escape.txt', bytes: 1, sha256: hash }],
      }),
      'provenance.json': JSON.stringify({ version: '0.0.0', gitCommit: COMMIT }),
      'sbom.cdx.json': JSON.stringify({
        bomFormat: 'CycloneDX',
        components: [{}],
        metadata: { component: { version: '0.0.0' } },
      }),
    });
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems.some((entry) => entry.includes('traversal'))).toBe(true);
  });

  it('reports missing provenance and packaged artifacts', () => {
    const hash = sha256Buffer('x');
    const withoutProvenance = fixture({
      'a.txt': 'x',
      SHA256SUMS: `${hash}  a.txt\n`,
      'inventory.json': JSON.stringify({
        version: '0.0.0',
        artifacts: [{ file: 'a.txt', bytes: 1, sha256: hash }],
      }),
    });
    expect(
      verifyPackagingDirectory(withoutProvenance, { verifySourceArchive: false }).some((entry) =>
        entry.includes('provenance.json'),
      ),
    ).toBe(true);

    const missingFile = fixture({
      SHA256SUMS: `${hash}  gone.txt\n`,
      'inventory.json': JSON.stringify({
        version: '0.0.0',
        artifacts: [{ file: 'gone.txt', bytes: 1, sha256: hash }],
      }),
      'provenance.json': JSON.stringify({ version: '0.0.0', gitCommit: COMMIT }),
      'sbom.cdx.json': JSON.stringify({
        bomFormat: 'CycloneDX',
        components: [{}],
        metadata: { component: { version: '0.0.0' } },
      }),
    });
    const missingProblems = verifyPackagingDirectory(missingFile, { verifySourceArchive: false });
    expect(missingProblems.some((entry) => entry.includes('missing artifact'))).toBe(true);
  });

  it('reports incomplete inventory manifests and commit mismatches', () => {
    const hash = sha256Buffer('x');
    const badInventory = fixture({
      'a.txt': 'x',
      SHA256SUMS: `${hash}  a.txt\n`,
      'inventory.json': JSON.stringify({ version: '0.0.0' }),
      'provenance.json': JSON.stringify({ version: '0.0.0', gitCommit: COMMIT }),
    });
    expect(
      verifyPackagingDirectory(badInventory, { verifySourceArchive: false }).some((entry) =>
        entry.includes('inventory.json'),
      ),
    ).toBe(true);

    const provenance = JSON.stringify({ version: '0.0.0', gitCommit: COMMIT });
    const provenanceHash = sha256Buffer(provenance);
    const sbom = JSON.stringify({
      bomFormat: 'CycloneDX',
      components: [{}],
      metadata: { component: { version: '0.0.0' } },
    });
    const sbomHash = sha256Buffer(sbom);
    const dir = fixture({
      'a.txt': 'x',
      SHA256SUMS: `${hash}  a.txt\n${sbomHash}  sbom.cdx.json\n${provenanceHash}  provenance.json\n`,
      'inventory.json': JSON.stringify({
        version: '0.0.0',
        artifacts: [
          { file: 'a.txt', bytes: 1, sha256: hash },
          { file: 'sbom.cdx.json', bytes: Buffer.byteLength(sbom), sha256: sbomHash },
          { file: 'provenance.json', bytes: Buffer.byteLength(provenance), sha256: provenanceHash },
        ],
      }),
      'provenance.json': provenance,
      'sbom.cdx.json': sbom,
    });
    const wrongCommit = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const mismatch = verifyPackagingDirectory(dir, {
      gitCommit: wrongCommit,
      verifySourceArchive: false,
    });
    expect(mismatch.some((entry) => entry.includes('does not match expected'))).toBe(true);
  });
});
