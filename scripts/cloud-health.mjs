#!/usr/bin/env node
/**
 * Health check for a fresh Journey development or Cloud Agent environment.
 * Verifies the pinned toolchain, FFmpeg, Playwright Chromium, CLI build and
 * Studio build outputs. Prints a JSON report and exits non-zero on failure.
 *
 * Usage: node scripts/cloud-health.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

/* global window */
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
let failed = false;

function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) failed = true;
}

function commandVersion(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 15_000 });
  if (result.error || result.status !== 0) return null;
  return (result.stdout || result.stderr).split(/\r?\n/)[0]?.trim() ?? null;
}

const nodeVersion = process.versions.node;
const [major, minor] = nodeVersion.split('.').map(Number);
record(
  'node',
  (major === 22 && minor >= 13) || major === 24 || major === 26,
  `${nodeVersion} (supported: 22.13+, 24, 26)`,
);

const pnpmVersion = commandVersion('pnpm', ['--version']);
record(
  'pnpm',
  Boolean(pnpmVersion && Number(pnpmVersion.split('.')[0]) >= 11),
  pnpmVersion ?? 'missing',
);

const ffmpeg = commandVersion('ffmpeg', ['-version']);
const ffprobe = commandVersion('ffprobe', ['-version']);
record('ffmpeg', Boolean(ffmpeg), ffmpeg ?? 'missing');
record('ffprobe', Boolean(ffprobe), ffprobe ?? 'missing');

const cliVersion = commandVersion(process.execPath, [
  join(root, 'apps', 'cli', 'dist', 'bin.js'),
  '--version',
]);
record(
  'cli-build',
  Boolean(cliVersion),
  cliVersion ?? 'apps/cli/dist/bin.js is missing; run pnpm build',
);
record(
  'studio-web-build',
  existsSync(join(root, 'apps', 'studio', 'dist', 'index.html')),
  'apps/studio/dist/index.html',
);
record(
  'studio-server-build',
  existsSync(join(root, 'apps', 'studio', 'dist-server', 'server', 'main.js')),
  'apps/studio/dist-server/server/main.js',
);
record(
  'lockfile',
  existsSync(join(root, 'pnpm-lock.yaml')) &&
    readFileSync(join(root, '.nvmrc'), 'utf8').trim() === '26',
  '.nvmrc pins Node 26; pnpm-lock.yaml present',
);

const require = createRequire(join(root, 'package.json'));
let chromiumResult;
let browserOk = false;
try {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({
    headless: true,
    args: typeof process.getuid === 'function' && process.getuid() === 0 ? ['--no-sandbox'] : [],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 450, height: 800 } });
    await page.setContent('<main><h1>Journey health</h1></main>');
    const title = await page.locator('h1').textContent();
    chromiumResult = `${browser.version()} rendered ${JSON.stringify(title)} at ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)}`;
    browserOk = title === 'Journey health';
  } finally {
    await browser.close();
  }
} catch (error) {
  chromiumResult = error instanceof Error ? error.message : String(error);
}
record('chromium', browserOk, chromiumResult);

const docker = commandVersion('docker', ['--version']);
let dockerDaemon = false;
if (docker) {
  const info = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  dockerDaemon = info.status === 0;
}
record(
  'docker-optional',
  true,
  docker
    ? `${docker}; daemon ${dockerDaemon ? 'available' : 'not running (start it or use external Grafana mode)'}`
    : 'not installed (optional; use external Grafana mode)',
);

const report = {
  schema: 'journey-cloud-health/v1',
  generatedAt: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  node: nodeVersion,
  playwrightBrowsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH ?? null,
  dockerDaemon,
  ok: !failed,
  checks,
};
console.log(JSON.stringify(report, null, 2));
process.exit(failed ? 1 : 0);
