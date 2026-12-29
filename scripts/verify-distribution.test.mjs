import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import {
  deploymentManifestProblems,
  distributionManifestProblems,
  distributionTreeProblems,
} from './lib/package-integrity.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repoRoot, 'scripts', 'verify-distribution.mjs');

const dirs = [];

function writeFiles(root, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function stagedTree(overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'journey-dist-'));
  dirs.push(directory);
  const manifest = {
    name: 'journey-demo',
    version: '0.4.0',
    license: 'Apache-2.0',
    type: 'module',
    bin: { journey: './cli/dist/bin.js' },
    dependencies: { playwright: '1.66.1', zod: '4.6.7' },
  };
  writeFiles(directory, {
    'package.json': `${JSON.stringify({ ...manifest, ...(overrides.manifest ?? {}) }, null, 2)}\n`,
    LICENSE: 'Apache License\n',
    NOTICE: 'Journey\n',
    'cli/dist/bin.js': "#!/usr/bin/env node\nimport('#journey/core');\n",
    'core/dist/index.js': 'export const x = 1;\n',
    'protocol/dist/index.js': 'export const y = 2;\n',
    'studio/dist/index.html': '<script type="module" src="./assets/index.js"></script>\n',
    'studio/dist-server/server/app.js': 'export const app = {};\n',
    ...(overrides.files ?? {}),
  });
  return directory;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('distribution manifest policy (A4)', () => {
  it('accepts a clean public manifest with exact dependencies', () => {
    expect(
      distributionManifestProblems({
        name: 'journey-demo',
        version: '0.4.0',
        dependencies: { playwright: '1.66.1' },
      }),
    ).toEqual([]);
  });

  it('rejects private manifests, private workspace dependencies and local ranges', () => {
    const problems = distributionManifestProblems({
      name: 'journey-demo',
      version: '0.4.0',
      private: true,
      dependencies: {
        '@journey/core': '0.4.0',
        local: 'workspace:*',
        tied: 'file:../local',
      },
      optionalDependencies: { linked: 'link:../x' },
      devDependencies: { vitest: '^5.0.0' },
    });
    expect(problems).toContain('manifest must not be private');
    expect(problems).toContain('dependencies.@journey/core depends on a private workspace package');
    expect(problems).toContain('dependencies.local uses a non-portable range workspace:*');
    expect(problems).toContain('dependencies.tied uses a non-portable range file:../local');
    expect(problems).toContain('optionalDependencies.linked uses a non-portable range link:../x');
    expect(problems).toContain('published package must not include devDependencies');
  });

  it('requires runtime dependencies to be pinned to exact versions', () => {
    expect(
      distributionManifestProblems({
        name: 'journey-demo',
        version: '0.4.0',
        dependencies: { playwright: '^1.66.1' },
      }),
    ).toContain('dependencies.playwright must be pinned to an exact version, got ^1.66.1');
  });

  it('flags workspace ranges left in a deployment manifest', () => {
    expect(deploymentManifestProblems({ dependencies: { '@journey/core': '0.4.0' } })).toEqual([]);
    expect(
      deploymentManifestProblems({
        dependencies: { '@journey/core': 'workspace:*' },
        optionalDependencies: { x: 'file:../x' },
      }),
    ).toEqual([
      'dependencies.@journey/core uses a non-portable range workspace:*',
      'optionalDependencies.x uses a non-portable range file:../x',
    ]);
  });
});

describe('staged distribution tree verification (A4)', () => {
  it('accepts a complete staged tree with rewritten private imports', () => {
    expect(distributionTreeProblems(stagedTree())).toEqual([]);
  });

  it('reports missing runtime files, bad manifests and unrewritten workspace imports', () => {
    const directory = stagedTree({
      manifest: { private: true, dependencies: { '@journey/core': '0.4.0' } },
      files: {
        'cli/dist/bin.js': "import { run } from '@journey/core';\n",
      },
    });
    const problems = distributionTreeProblems(directory);
    expect(problems).toContain('package.json: manifest must not be private');
    expect(problems).toContain(
      'package.json: dependencies.@journey/core depends on a private workspace package',
    );
    expect(problems).toContain('cli/dist/bin.js: unrewritten private workspace import');
  });

  it('reports a missing LICENSE and required entry file', () => {
    const directory = stagedTree();
    rmSync(join(directory, 'LICENSE'));
    rmSync(join(directory, 'studio/dist/index.html'));
    const problems = distributionTreeProblems(directory);
    expect(problems).toContain('missing required file LICENSE');
    expect(problems).toContain('missing required file studio/dist/index.html');
  });

  it('CLI exits 0 for a clean tree and 1 with listed problems for a bad one', () => {
    const good = stagedTree();
    const ok = spawnSync(process.execPath, [script, good], { encoding: 'utf8' });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('verify-distribution: OK');

    const bad = stagedTree({ manifest: { private: true } });
    const failed = spawnSync(process.execPath, [script, bad], { encoding: 'utf8' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('package.json: manifest must not be private');
  });
});
