/** Qualify the actual npm tarball in directories outside the repository. */
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  collectInstalledPackages,
  compareGraphs,
  dedupeFindings,
  formatFindings,
  readShrinkwrapGraph,
  scanOsv,
} from './lib/npm-installed.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) throw new Error(command + ' failed');
}

async function qualify() {
  const tarball = resolve(process.argv[2]);
  const temp = mkdtempSync(join(tmpdir(), 'journey-npm-smoke-'));
  try {
    copyFileSync(tarball, join(temp, 'journey-demo.tgz'));
    run('npm', ['install', './journey-demo.tgz', '--no-audit', '--no-fund'], temp);
    const installed = join(temp, 'node_modules/journey-demo');
    const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
    if (
      manifest.name !== 'journey-demo' ||
      Object.keys(manifest.dependencies).some(
        (name) => name.startsWith('@journey/') || name === 'journey-demo',
      )
    ) {
      throw new Error('Invalid public manifest');
    }
    await verifyInstalledDistribution(temp, manifest);
    const bin = join(
      temp,
      'node_modules/.bin',
      process.platform === 'win32' ? 'journey.cmd' : 'journey',
    );
    if (!existsSync(bin)) throw new Error('npm did not create the journey binary');
    for (const asset of [
      'studio/assets/signal/index.html',
      'studio/assets/signal/demo.journey.json',
      'cli/demo/signal/index.html',
      'cli/demo/signal/demo.journey.json',
    ]) {
      if (!existsSync(join(installed, asset))) {
        throw new Error('Installed package is missing bundled Signal asset: ' + asset);
      }
    }
    run('npm', ['exec', '--offline', '--', 'journey', '--version'], temp);
    run('npm', ['exec', '--offline', '--', 'journey', '--help'], temp);
    run('npx', ['--no-install', 'journey', '--version'], temp);
    run('npm', ['exec', '--offline', '--', 'journey', 'init'], temp);
    run('npm', ['exec', '--offline', '--', 'journey', 'validate', 'demo.journey.json'], temp);
    run('npm', ['exec', '--offline', '--', 'journey', 'demo', '--help'], temp);
    await qualifyExistingConsumer(tarball);
    // Native libraries remain locked until the child process exits on Windows.
    const child = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), '--runtime', installed],
      {
        cwd: temp,
        stdio: 'inherit',
        timeout: 60_000,
      },
    );
    if (child.status !== 0) throw child.error ?? new Error('Installed runtime checks failed');
    console.log('Installed CLI, Studio, security gate and existing consumer install passed.');
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/**
 * Gate the actual artifact: license/notice preservation, a shrinkwrap that
 * pins every direct dependency and covers every installed production package,
 * and OSV scans of both the pinned registry graph and the locally installed
 * graph. A local tarball install has no registry `_hasShrinkwrap` metadata, so
 * it resolves ranges fresh; both graphs must be clean.
 */
async function verifyInstalledDistribution(temp, manifest) {
  const installedDir = join(temp, 'node_modules', 'journey-demo');
  for (const file of ['LICENSE', 'NOTICE']) {
    const expected = readFileSync(join(repoRoot, file));
    const path = join(installedDir, file);
    if (!existsSync(path) || Buffer.compare(readFileSync(path), expected) !== 0) {
      throw new Error(`Installed package does not preserve ${file}`);
    }
  }
  const shrinkwrapPath = join(installedDir, 'npm-shrinkwrap.json');
  if (!existsSync(shrinkwrapPath)) {
    throw new Error('Installed package is missing npm-shrinkwrap.json');
  }
  const graph = readShrinkwrapGraph(JSON.parse(readFileSync(shrinkwrapPath, 'utf8')));
  if (graph.root.name !== manifest.name || graph.root.version !== manifest.version) {
    throw new Error('npm-shrinkwrap.json root does not match the distribution manifest');
  }
  const pinnedNames = new Set(graph.packages.map((entry) => entry.name));
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (!pinnedNames.has(name)) {
      throw new Error(`npm-shrinkwrap.json does not pin direct dependency ${name}`);
    }
  }
  const installedPackages = collectInstalledPackages(join(temp, 'node_modules'), {
    exclude: ['journey-demo'],
  });
  if (installedPackages.length === 0) {
    throw new Error('No installed production packages were found');
  }
  const comparison = compareGraphs(installedPackages, graph.packages);
  if (comparison.uncovered.length > 0) {
    throw new Error(
      `npm-shrinkwrap.json does not cover installed packages: ${comparison.uncovered.join(', ')}`,
    );
  }
  const findings = dedupeFindings([
    ...(await scanOsv(graph.packages)),
    ...(await scanOsv(installedPackages)),
  ]);
  if (findings.length > 0) {
    throw new Error(
      `OSV reported vulnerabilities in the npm distribution:\n${formatFindings(findings)}`,
    );
  }
  if (comparison.versionDrift.length > 0) {
    console.log(
      'Note: local install resolved versions that differ from the pinned graph for: ' +
        comparison.versionDrift
          .map((entry) => `${entry.name} ${entry.installed} (pinned ${entry.pinned.join(', ')})`)
          .join('; ') +
        '. Both graphs passed the OSV scan.',
    );
  }
  console.log(
    `Installed distribution security gate passed: ${graph.packages.length} pinned, ${installedPackages.length} installed, 0 OSV findings.`,
  );
}

/** Install the tarball into a project that already has its own glob@9 tree. */
async function qualifyExistingConsumer(tarball) {
  const temp = mkdtempSync(join(tmpdir(), 'journey-npm-consumer-'));
  try {
    copyFileSync(tarball, join(temp, 'journey-demo.tgz'));
    writeFileSync(
      join(temp, 'package.json'),
      `${JSON.stringify({ name: 'journey-npm-consumer', version: '1.0.0', private: true }, null, 2)}\n`,
    );
    writeFileSync(
      join(temp, 'consumer-check.cjs'),
      "const glob = require('glob');\nif (typeof glob.sync !== 'function') process.exit(1);\n",
    );
    run('npm', ['install', 'glob@9', '--no-audit', '--no-fund', '--ignore-scripts'], temp);
    const before = JSON.parse(
      readFileSync(join(temp, 'node_modules/glob/package.json'), 'utf8'),
    ).version;
    if (!before.startsWith('9.')) {
      throw new Error(`Consumer setup installed unexpected glob ${before}`);
    }
    run('npm', ['install', './journey-demo.tgz', '--no-audit', '--no-fund'], temp);
    const after = JSON.parse(
      readFileSync(join(temp, 'node_modules/glob/package.json'), 'utf8'),
    ).version;
    if (after !== before) {
      throw new Error(`Existing consumer glob changed from ${before} to ${after}`);
    }
    run('node', ['consumer-check.cjs'], temp);
    run('npm', ['exec', '--offline', '--', 'journey', '--version'], temp);
    run('npm', ['exec', '--offline', '--', 'journey', 'demo', '--help'], temp);
    console.log(`Existing consumer project install passed (consumer glob ${before} preserved).`);
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function runtimeCheck(installed) {
  const require = createRequire(join(installed, 'package.json'));
  const { createCanvas } = require('@napi-rs/canvas');
  if (!createCanvas(2, 2).toBuffer('image/png').length) throw new Error('Native canvas failed');
  const { startStudioServer } = await import(
    pathToFileURL(join(installed, 'studio/dist-server/server/app.js')).href
  );
  const handle = await startStudioServer({ port: 0, openBrowser: false });
  try {
    const health = await fetch(new URL('/api/health', handle.url), {
      headers: { connection: 'close' },
    });
    if (!health.ok || !(await health.json()).ok) throw new Error('Studio health failed');
    const home = await fetch(handle.url, { headers: { connection: 'close' } });
    const html = await home.text();
    if (!home.ok || !html.includes('<script')) throw new Error('Studio UI is missing');
    const asset = html.match(/<script[^>]+src="([^"]+)"/)?.[1];
    if (
      !asset ||
      !(await fetch(new URL(asset, handle.url), { headers: { connection: 'close' } })).ok
    )
      throw new Error('Studio JS asset is missing');
  } finally {
    await handle.close();
  }
  await checkBundledDemo(join(installed, 'cli', 'dist', 'bin.js'));
}

/** Start `journey demo` from the installed package and load the sample on loopback. */
async function checkBundledDemo(bin) {
  const child = spawn(process.execPath, [bin, 'demo', '--serve', '--no-open', '--port', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  try {
    const url = await new Promise((resolveUrl, rejectUrl) => {
      const timer = setTimeout(() => {
        rejectUrl(new Error('journey demo did not print a loopback URL: ' + output));
      }, 20_000);
      const onData = (chunk) => {
        output += chunk.toString();
        const match = /Journey demo running at (http:\/\/127\.0\.0\.1:\d+\/signal\/)/.exec(output);
        if (match) {
          clearTimeout(timer);
          resolveUrl(match[1]);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('error', (error) => {
        clearTimeout(timer);
        rejectUrl(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        rejectUrl(new Error('journey demo exited early (' + code + '): ' + output));
      });
    });
    const page = await fetch(url, { headers: { connection: 'close' } });
    const html = await page.text();
    if (!page.ok || !html.includes('Signal')) throw new Error('Bundled demo page failed');
    const projectUrl = new URL('/signal/demo.journey.json', url);
    const sample = await fetch(projectUrl, { headers: { connection: 'close' } });
    const project = await sample.json();
    if (!sample.ok || project.name !== 'Signal audience') {
      throw new Error('Bundled demo project file failed');
    }
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolveExit();
      }, 5_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolveExit();
      });
    });
  }
}

if (process.argv[2] === '--runtime') {
  await runtimeCheck(resolve(process.argv[3]));
} else {
  await qualify();
}
