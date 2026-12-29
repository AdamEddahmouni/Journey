/** Qualify the actual npm tarball in a directory outside the repository. */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.argv[2] === '--runtime') {
  await runtimeCheck(resolve(process.argv[3]));
} else {
  qualify();
}

function qualify() {
  const tarball = resolve(process.argv[2]);
  const temp = mkdtempSync(join(tmpdir(), 'journey-npm-smoke-'));
  function run(command, args) {
    const result = spawnSync(command, args, {
      cwd: temp,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    if (result.status !== 0) throw new Error(command + ' failed');
  }
  try {
    copyFileSync(tarball, join(temp, 'journey-demo.tgz'));
    run('npm', ['install', './journey-demo.tgz', '--no-audit', '--no-fund']);
    const installed = join(temp, 'node_modules/journey-demo');
    const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
    if (
      manifest.name !== 'journey-demo' ||
      Object.keys(manifest.dependencies).some((name) => name.startsWith('@journey/'))
    ) {
      throw new Error('Invalid public manifest');
    }
    const bin = join(
      temp,
      'node_modules/.bin',
      process.platform === 'win32' ? 'journey.cmd' : 'journey',
    );
    if (!existsSync(bin)) throw new Error('npm did not create the journey binary');
    run('npm', ['exec', '--offline', '--', 'journey', '--version']);
    run('npm', ['exec', '--offline', '--', 'journey', '--help']);
    run('npm', ['exec', '--offline', '--', 'journey', 'init']);
    run('npm', ['exec', '--offline', '--', 'journey', 'validate', 'demo.journey.json']);
    run('npm', ['exec', '--offline', '--', 'journey', 'demo', '--help']);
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
    console.log('Installed CLI and Studio passed.');
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function runtimeCheck(installed) {
  // The bundled Signal fixture ships with the CLI and must stay small.
  const fixtureDir = join(installed, 'cli/demo/signal');
  let fixtureBytes = 0;
  for (const file of ['index.html', 'demo.journey.json']) {
    const path = join(fixtureDir, file);
    if (!existsSync(path)) throw new Error('Bundled Signal fixture is missing: ' + file);
    fixtureBytes += readFileSync(path).length;
  }
  if (fixtureBytes > 20 * 1024) {
    throw new Error('Bundled Signal fixture exceeds its 20 KiB budget: ' + fixtureBytes + ' bytes');
  }
  // The bundled sans font and its license must ship with the package.
  const fontsDir = join(installed, 'core/assets/fonts');
  for (const file of ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf', 'LICENSE.txt']) {
    if (!existsSync(join(fontsDir, file)))
      throw new Error('Bundled font asset is missing: ' + file);
  }
  const require = createRequire(join(installed, 'package.json'));
  const { GlobalFonts, createCanvas } = require('@napi-rs/canvas');
  if (!createCanvas(2, 2).toBuffer('image/png').length) throw new Error('Native canvas failed');
  const sans = GlobalFonts.registerFromPath(
    join(fontsDir, 'LiberationSans-Regular.ttf'),
    'SmokeLiberationSans',
  );
  if (!sans) throw new Error('Bundled font failed to register in @napi-rs/canvas');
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
}
