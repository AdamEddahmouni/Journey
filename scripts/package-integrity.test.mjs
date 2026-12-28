import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';

import {
  assertSafeArtifactPath,
  parseSha256Sums,
  requiredWorkspaceTarballPaths,
  sha256Buffer,
  verifyPackagingDirectory,
  walkPackagingFiles,
} from './lib/package-integrity.mjs';

const COMMIT = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
const canCreateSymlinks =
  process.platform !== 'win32' ||
  (() => {
    const probe = join(tmpdir(), `journey-symlink-probe-${process.pid}`);
    try {
      mkdirSync(probe, { recursive: true });
      symlinkSync(probe, join(probe, 'link'));
      rmSync(join(probe, 'link'));
      rmSync(probe, { recursive: true });
      return true;
    } catch {
      try {
        rmSync(probe, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      return false;
    }
  })();

const roots = [];

function fixture(files, baseDir) {
  const root = baseDir ?? mkdtempSync(join(tmpdir(), 'journey-packaging-'));
  if (!baseDir) roots.push(root);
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
  cliArchiveName = `journey-cli-${'1.0.0'}.tar.gz`,
  cliArchiveContent = 'cli-payload',
  omitFromManifest = [],
} = {}) {
  const v = version;
  const cliName = cliArchiveName.replace('1.0.0', v);
  const sbom = JSON.stringify({
    bomFormat: 'CycloneDX',
    components: [{ name: 'x', version: '1' }],
    metadata: { component: { version: v } },
  });
  const provenance = JSON.stringify({ version: v, gitCommit: commit });
  const sourceArchive = `journey-${v}-source.tar.gz`;
  const fileMap = {
    [cliName]: cliArchiveContent,
    [sourceArchive]: sourceTarGzContent,
    'sbom.cdx.json': sbom,
    'provenance.json': provenance,
  };
  for (const tarball of requiredWorkspaceTarballPaths(v)) {
    fileMap[tarball] = `payload-${tarball}`;
  }
  for (const omitted of omitFromManifest) {
    delete fileMap[omitted];
  }
  const inventory = Object.entries(fileMap).map(([file, content]) => ({
    file,
    bytes: Buffer.byteLength(content),
    sha256: sha256Buffer(content),
  }));
  return {
    ...fileMap,
    SHA256SUMS: inventory.map((entry) => `${entry.sha256}  ${entry.file}`).join('\n') + '\n',
    'inventory.json': JSON.stringify({ version: v, artifacts: inventory }),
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

  it('reports missing artifact file explicitly', () => {
    const dir = fixture(packagingFiles());
    rmSync(join(dir, 'journey-cli-1.0.0.tar.gz'));
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain('missing artifact file journey-cli-1.0.0.tar.gz');
  });

  it('accepts a Windows-style CLI .zip archive', () => {
    const dir = fixture(
      packagingFiles({
        cliArchiveName: 'journey-cli-1.0.0.zip',
        cliArchiveContent: 'zip-bytes',
      }),
    );
    expect(verifyPackagingDirectory(dir, { verifySourceArchive: false })).toEqual([]);
  });

  it('rejects both CLI .tar.gz and .zip in SHA256SUMS', () => {
    const files = packagingFiles();
    const zip = 'zip-extra';
    files['journey-cli-1.0.0.zip'] = zip;
    const inventory = JSON.parse(files['inventory.json']);
    const hash = sha256Buffer(zip);
    inventory.artifacts.push({ file: 'journey-cli-1.0.0.zip', bytes: 9, sha256: hash });
    files['inventory.json'] = JSON.stringify(inventory);
    files.SHA256SUMS += `${hash}  journey-cli-1.0.0.zip\n`;
    const dir = fixture(files);
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain(
      'SHA256SUMS lists both CLI archives journey-cli-1.0.0.tar.gz and journey-cli-1.0.0.zip',
    );
  });

  it('requires each workspace tarball and flags one omitted from both manifests', () => {
    const omitted = 'tarballs/journey-core-1.0.0.tgz';
    const files = packagingFiles({ omitFromManifest: [omitted] });
    const dir = fixture(files);
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain(`SHA256SUMS does not include workspace tarball ${omitted}`);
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
    expect(problems).toContain(
      'SHA256SUMS lists journey-1.0.0-source.tar.gz but inventory.json does not',
    );
  });

  it('requires provenance.json, sbom.cdx.json and source archive in SHA256SUMS', () => {
    for (const omitted of ['provenance.json', 'sbom.cdx.json', 'journey-1.0.0-source.tar.gz']) {
      const files = packagingFiles();
      const inventory = JSON.parse(files['inventory.json']);
      inventory.artifacts = inventory.artifacts.filter((entry) => entry.file !== omitted);
      files['inventory.json'] = JSON.stringify(inventory);
      const sums = files.SHA256SUMS.split('\n')
        .filter((line) => line && !line.endsWith(`  ${omitted}`))
        .join('\n');
      files.SHA256SUMS = sums ? `${sums}\n` : '';
      const dir = fixture(files);
      const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
      if (omitted === 'provenance.json') {
        expect(problems).toContain('SHA256SUMS does not include provenance.json');
      } else if (omitted === 'sbom.cdx.json') {
        expect(problems).toContain('SHA256SUMS does not include sbom.cdx.json');
      } else {
        expect(problems).toContain(`SHA256SUMS does not include source archive ${omitted}`);
      }
    }
  });

  it('skips the CLI deployment tree when walking with a relative packaging directory', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'journey-packaging-root-'));
    roots.push(workspace);
    const absDir = join(workspace, 'pkg');
    const files = packagingFiles();
    mkdirSync(join(absDir, 'journey-cli-1.0.0', 'nested'), { recursive: true });
    writeFileSync(join(absDir, 'journey-cli-1.0.0', 'nested', 'secret.zip'), 'hidden');
    fixture(files, absDir);
    const found = walkPackagingFiles(absDir, 'journey-cli-1.0.0');
    expect(found).not.toContain('journey-cli-1.0.0/nested/secret.zip');
    const relDir = relative(process.cwd(), absDir);
    expect(verifyPackagingDirectory(relDir, { verifySourceArchive: false })).toEqual([]);
  });

  it('reports missing provenance.json on disk', () => {
    const dir = fixture(packagingFiles());
    rmSync(join(dir, 'provenance.json'));
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain('missing provenance.json');
  });

  it('rejects invalid provenance gitCommit', () => {
    const dir = fixture(packagingFiles());
    writeFileSync(
      join(dir, 'provenance.json'),
      JSON.stringify({ version: '1.0.0', gitCommit: 'bad' }),
    );
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems.some((entry) => entry.includes('gitCommit'))).toBe(true);
  });

  it('compares commit ids case-insensitively', () => {
    const dir = fixture(packagingFiles({ commit: 'ABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD' }));
    const problems = verifyPackagingDirectory(dir, {
      gitCommit: 'abcdefabcdefabcdefabcdefabcdefabcdefabcd',
      verifySourceArchive: false,
    });
    expect(problems.filter((entry) => entry.includes('does not match expected'))).toEqual([]);
  });

  it('reports expected commit mismatch', () => {
    const dir = fixture(packagingFiles());
    const problems = verifyPackagingDirectory(dir, {
      gitCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      verifySourceArchive: false,
    });
    expect(problems.some((entry) => entry.includes('does not match expected'))).toBe(true);
  });

  it('reports inventory hash and size disagreements', () => {
    const dir = fixture(packagingFiles());
    const inventory = JSON.parse(readFileSync(join(dir, 'inventory.json'), 'utf8'));
    inventory.artifacts.find((entry) => entry.file === 'journey-cli-1.0.0.tar.gz').sha256 =
      'a'.repeat(64);
    writeFileSync(join(dir, 'inventory.json'), JSON.stringify(inventory));
    expect(verifyPackagingDirectory(dir, { verifySourceArchive: false })).toContain(
      'inventory.json hash for journey-cli-1.0.0.tar.gz disagrees with SHA256SUMS',
    );

    const dir2 = fixture(packagingFiles());
    const inventory2 = JSON.parse(readFileSync(join(dir2, 'inventory.json'), 'utf8'));
    inventory2.artifacts.find((entry) => entry.file === 'journey-cli-1.0.0.tar.gz').bytes = 1;
    writeFileSync(join(dir2, 'inventory.json'), JSON.stringify(inventory2));
    expect(
      verifyPackagingDirectory(dir2, { verifySourceArchive: false }).some((entry) =>
        entry.includes('inventory.json size for journey-cli-1.0.0.tar.gz'),
      ),
    ).toBe(true);
  });

  it('validates the source archive against a temporary git repository', () => {
    const { repo, commit, version } = initGitRepo();
    const prefix = `journey-${version}/`;
    const archive = spawnSync('git', ['archive', '--format=tar.gz', `--prefix=${prefix}`, commit], {
      cwd: repo,
      encoding: 'buffer',
    }).stdout;
    const archiveHash = sha256Buffer(archive);
    const dir = fixture(
      packagingFiles({
        version,
        commit,
        sourceTarGzContent: archive,
        cliArchiveContent: 'cli',
      }),
    );
    expect(verifyPackagingDirectory(dir, { gitDir: repo, verifySourceArchive: true })).toEqual([]);

    writeFileSync(join(dir, `journey-${version}-source.tar.gz`), 'wrong bytes');
    const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8');
    writeFileSync(join(dir, 'SHA256SUMS'), sums.replace(archiveHash, 'f'.repeat(64)));
    const problems = verifyPackagingDirectory(dir, { gitDir: repo, verifySourceArchive: true });
    expect(problems.some((entry) => entry.includes('source archive hash does not match'))).toBe(
      true,
    );
  });

  it.runIf(canCreateSymlinks)('rejects symlinked artifacts and escaping parent directories', () => {
    const dir = fixture(packagingFiles());
    const outside = mkdtempSync(join(tmpdir(), 'journey-outside-'));
    roots.push(outside);
    writeFileSync(join(outside, 'leak.tgz'), 'outside');
    rmSync(join(dir, 'tarballs/journey-core-1.0.0.tgz'));
    symlinkSync(join(outside, 'leak.tgz'), join(dir, 'tarballs/journey-core-1.0.0.tgz'));
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems.some((entry) => entry.includes('symlink'))).toBe(true);
  });

  it.runIf(canCreateSymlinks)('rejects a symlinked manifest file', () => {
    const dir = fixture(packagingFiles());
    const target = join(dir, 'provenance-target.json');
    writeFileSync(target, readFileSync(join(dir, 'provenance.json')));
    rmSync(join(dir, 'provenance.json'));
    symlinkSync(target, join(dir, 'provenance.json'));
    const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
    expect(problems).toContain('provenance.json must not be a symlink');
  });

  it.runIf(canCreateSymlinks)(
    'rejects workspace tarballs under a symlinked tarballs directory',
    () => {
      const dir = fixture(packagingFiles());
      const external = mkdtempSync(join(tmpdir(), 'journey-external-tarballs-'));
      roots.push(external);
      for (const name of [
        'journey-protocol-1.0.0.tgz',
        'journey-core-1.0.0.tgz',
        'journey-studio-1.0.0.tgz',
        'journey-cli-1.0.0.tgz',
      ]) {
        renameSync(join(dir, 'tarballs', name), join(external, name));
      }
      rmSync(join(dir, 'tarballs'), { recursive: true });
      symlinkSync(external, join(dir, 'tarballs'));
      const problems = verifyPackagingDirectory(dir, { verifySourceArchive: false });
      expect(problems).toContain('symlink in artifact path: tarballs/journey-core-1.0.0.tgz');
    },
  );
});

describe('verify-package-local.mjs', () => {
  const script = () => join(process.cwd(), 'scripts', 'verify-package-local.mjs');

  it('rejects --commit without a value, invalid ids and equals forms', () => {
    const missing = spawnSync(process.execPath, [script(), '--dir', tmpdir(), '--commit'], {
      encoding: 'utf8',
    });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/--commit requires/);

    const invalid = spawnSync(
      process.execPath,
      [script(), '--dir', tmpdir(), '--commit', 'short'],
      {
        encoding: 'utf8',
      },
    );
    expect(invalid.status).not.toBe(0);
    expect(invalid.stderr).toMatch(/invalid --commit/);

    const equals = spawnSync(
      process.execPath,
      [script(), '--commit=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'],
      { encoding: 'utf8' },
    );
    expect(equals.status).not.toBe(0);
    expect(equals.stderr).toMatch(/separate tokens/);

    const dirEquals = spawnSync(process.execPath, [script(), '--dir=artifacts/packaging'], {
      encoding: 'utf8',
    });
    expect(dirEquals.status).not.toBe(0);
    expect(dirEquals.stderr).toMatch(/separate tokens/);
  });

  it('rejects --dir without a value and unknown flags', () => {
    const dir = spawnSync(process.execPath, [script(), '--dir'], { encoding: 'utf8' });
    expect(dir.status).not.toBe(0);
    expect(dir.stderr).toMatch(/--dir requires/);

    const unknown = spawnSync(process.execPath, [script(), '--typo'], { encoding: 'utf8' });
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toMatch(/unknown argument/);
  });
});
