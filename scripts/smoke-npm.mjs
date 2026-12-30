/** Qualify the actual npm tarball in a directory outside the repository. */
import { spawn, spawnSync } from 'node:child_process';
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
