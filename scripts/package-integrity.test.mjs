import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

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

function packagingFiles({
  version = '1.0.0',
  commit = COMMIT,
  sourceTarGzContent = 'source-payload',
  cliTarGz = 'cli-payload',
  tarball = 'npm-payload',
  extraFiles = {},
} = {}) {
  const sbom = JSON.stringify({
    bomFormat: 'CycloneDX',
    components: [{ name: 'x', version: '1' }],
    metadata: { component: { version } },
  });
  const provenance = JSON.stringify({ version, gitCommit: commit });
  const cliArchive = `journey-cli-${version}.tar.gz`;
  const sourceArchive = `journey-${version}-source.tar.gz`;
  const tarballPath = 'tarballs/pkg.tgz';
  const fileMap = {
    [cliArchive]: cliTarGz,
    [sourceArchive]: sourceTarGzContent,
    [tarballPath]: tarball,
    'sbom.cdx.json': sbom,
    'provenance.json': provenance,
    ...extraFiles,
  };
  const inventory = Object.entries(fileMap).map(([file, content]) => ({
    file,
    bytes: Buffer.byteLength(content),
    sha256: sha256Buffer(content),
  }));
  return {
    ...fileMap,
    SHA256SUMS: inventory.map((entry) => `${entry.sha256}  ${entry.file}`).join('\n') + '\n',
    'inventory.json': JSON.stringify({ version, artifacts: inventory }),
  };
}

function initGitRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'journey-git-'));
  roots.push(repo);
  const run = (args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr || result.stdout);
    return result.stdout;
  };
  run(['init']);
  run(['config', 'user.email', 'test@example.com']);
  run(['config', 'user.name', 'Test']);
  writeFileSync(join(repo, 'README.md'), 'fixture\n');
  run(['add', 'README.md']);
  run(['commit', '-m', 'init']);
  const commit = run(['rev-parse', 'HEAD']).trim();
  return { repo, commit, version: '0.1.0' };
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
    const dir = fixture(packagingFiles());
    expect(verifyPackagingDirectory(dir, { verifySourceArchive: false })).toEqual([]);

    writeFileSync(join(dir, 'journey-cli-1.0.0.tar.gz'), 'tampered');
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain('checksum mismatch for journey-cli-1.0.0.tar.gz (SHA256SUMS)');
  });

  it('requires inventory and SHA256SUMS to list the same artifacts', () => {
    const files = packagingFiles();
    files['inventory.json'] = JSON.stringify({
      version: '1.0.0',
      artifacts: [
        {
          file: 'journey-cli-1.0.0.tar.gz',
          bytes: 1,
          sha256: sha256Buffer(files['journey-cli-1.0.0.tar.gz']),
        },
      ],
    });
    const dir = fixture(files);
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain('SHA256SUMS lists journey-1.0.0-source.tar.gz but inventory.json does not');
  });

  it('rejects invalid provenance commit ids', () => {
    const files = packagingFiles({ commit: 'not-a-commit' });
    const dir = fixture(files);
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems.some((entry) => entry.includes('gitCommit'))).toBe(true);
  });

  it('rejects unsafe inventory paths', () => {
    const files = packagingFiles();
    const inventory = JSON.parse(files['inventory.json']);
    inventory.artifacts[0].file = '../escape.txt';
    files['inventory.json'] = JSON.stringify(inventory);
    const dir = fixture(files);
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems.some((entry) => entry.includes('traversal'))).toBe(true);
  });

  it('reports missing provenance and packaged artifacts', () => {
    const files = packagingFiles();
    delete files['provenance.json'];
    const withoutProvenance = fixture(files);
    expect(
      verifyPackagingDirectory(withoutProvenance, { verifySourceArchive: false }).some((entry) =>
        entry.includes('provenance.json'),
      ),
    ).toBe(true);

    const missing = packagingFiles();
    const hash = sha256Buffer('ghost');
    missing.SHA256SUMS = `${hash}  gone.tgz\n`;
    missing['inventory.json'] = JSON.stringify({
      version: '1.0.0',
      artifacts: [{ file: 'gone.tgz', bytes: 1, sha256: hash }],
    });
    const missingFile = fixture(missing);
    const missingProblems = verifyPackagingDirectory(missingFile, { verifySourceArchive: false });
    expect(missingProblems.some((entry) => entry.includes('CLI archive'))).toBe(true);
  });

  it('reports incomplete inventory manifests and commit mismatches', () => {
    const badInventory = fixture({
      SHA256SUMS: `${sha256Buffer('x')}  a.txt\n`,
      'inventory.json': JSON.stringify({ version: '0.0.0' }),
      'provenance.json': JSON.stringify({ version: '0.0.0', gitCommit: COMMIT }),
    });
    expect(
      verifyPackagingDirectory(badInventory, { verifySourceArchive: false }).some((entry) =>
        entry.includes('inventory.json'),
      ),
    ).toBe(true);

    const dir = fixture(packagingFiles());
    const wrongCommit = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const mismatch = verifyPackagingDirectory(dir, {
      gitCommit: wrongCommit,
      verifySourceArchive: false,
    });
    expect(mismatch.some((entry) => entry.includes('does not match expected'))).toBe(true);
  });

  it('rejects symlinked artifacts that escape the packaging directory', () => {
    const files = packagingFiles();
    const dir = fixture(files);
    const outside = join(tmpdir(), `journey-outside-${Date.now()}.tgz`);
    writeFileSync(outside, 'outside');
    roots.push(outside);
    rmSync(join(dir, 'tarballs/pkg.tgz'));
    symlinkSync(outside, join(dir, 'tarballs/pkg.tgz'));
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain('symlinked artifact escapes packaging directory: tarballs/pkg.tgz');
  });

  it('flags distributable files missing from SHA256SUMS', () => {
    const dir = fixture(packagingFiles());
    writeFileSync(join(dir, 'extra-release.tar.gz'), 'orphan');
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain('distributable file extra-release.tar.gz is not listed in SHA256SUMS');
  });

  it('validates the source archive against a temporary git repository', () => {
    const { repo, commit, version } = initGitRepo();
    const prefix = `journey-${version}/`;
    const archive = spawnSync(
      'git',
      ['archive', '--format=tar.gz', `--prefix=${prefix}`, commit],
      { cwd: repo, encoding: 'buffer' },
    ).stdout;
    const archiveHash = sha256Buffer(archive);
    const dir = fixture(
      packagingFiles({
        version,
        commit,
        sourceTarGzContent: archive,
        cliTarGz: 'cli',
        tarball: 'tgz',
      }),
    );
    expect(
      verifyPackagingDirectory(dir, { gitDir: repo, verifySourceArchive: true }),
    ).toEqual([]);

    writeFileSync(join(dir, `journey-${version}-source.tar.gz`), 'wrong bytes');
    const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8');
    writeFileSync(
      join(dir, 'SHA256SUMS'),
      sums.replace(archiveHash, 'f'.repeat(64)),
    );
    const problems = verifyPackagingDirectory(dir, { gitDir: repo, verifySourceArchive: true });
    expect(problems.some((entry) => entry.includes('source archive hash does not match'))).toBe(
      true,
    );
  });
});

describe('verify-package-local.mjs', () => {
  it('rejects --commit without a value or with an invalid id', () => {
    const script = join(process.cwd(), 'scripts', 'verify-package-local.mjs');
    const missing = spawnSync(process.execPath, [script, '--dir', tmpdir(), '--commit'], {
      encoding: 'utf8',
    });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/--commit requires/);

    const invalid = spawnSync(
      process.execPath,
      [script, '--dir', tmpdir(), '--commit', 'short'],
      { encoding: 'utf8' },
    );
    expect(invalid.status).not.toBe(0);
    expect(invalid.stderr).toMatch(/invalid --commit/);
  });
});