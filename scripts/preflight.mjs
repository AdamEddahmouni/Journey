#!/usr/bin/env node
/**
 * Local environment preflight for Journey development and tests.
 *
 * Checks the tools the repository needs before a long run: supported Node and
 * pnpm, FFmpeg/ffprobe, a launchable Playwright Chromium, and a canvas that
 * can actually rasterize text (fonts present). Prints one line per check and
 * exits 1 when a required check fails. Use `--json` for machine output.
 *
 * This is a developer preflight, not a replacement for installing tools:
 * every failing line names the command or package that fixes it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Node versions allowed by the root package engines field. */
export function nodeVersionSupported(version) {
  const match = /^v?(\d+)\.(\d+)\./.exec(String(version).trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return (major === 22 && minor >= 13) || major === 24 || major === 26;
}

/**
 * Evaluate a probe into checks. Pure so tests can cover every branch without
 * installing tools.
 */
export function evaluatePreflight(probe) {
  const checks = [];
  checks.push(
    nodeVersionSupported(probe.nodeVersion)
      ? {
          name: 'node',
          status: 'pass',
          detail: `Node ${probe.nodeVersion} is supported.`,
        }
      : {
          name: 'node',
          status: 'fail',
          detail: `Node ${String(probe.nodeVersion)} is not supported.`,
          hint: 'Use Node 22.13+, 24 or 26.',
        },
  );
  const pnpmMajor = Number(/^(\d+)/.exec(probe.pnpmVersion ?? '')?.[1] ?? '0');
  checks.push(
    pnpmMajor >= 11
      ? { name: 'pnpm', status: 'pass', detail: `pnpm ${probe.pnpmVersion} is available.` }
      : {
          name: 'pnpm',
          status: 'fail',
          detail: probe.pnpmVersion
            ? `pnpm ${probe.pnpmVersion} is too old.`
            : 'pnpm is not on PATH.',
          hint: 'Enable corepack (corepack enable) or add pnpm 11 to PATH.',
        },
  );
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const available = Boolean(probe.tools?.[tool]);
    checks.push(
      available
        ? { name: tool, status: 'pass', detail: `${tool} is on PATH.` }
        : {
            name: tool,
            status: 'fail',
            detail: `${tool} is not on PATH.`,
            hint: 'Install FFmpeg and ffprobe from the same installation (https://ffmpeg.org/download.html).',
          },
    );
  }
  checks.push(
    probe.chromium?.available
      ? { name: 'chromium', status: 'pass', detail: probe.chromium.detail }
      : {
          name: 'chromium',
          status: 'fail',
          detail: `Playwright Chromium did not start: ${probe.chromium?.detail ?? 'unknown error'}`,
          hint: 'Run: pnpm exec playwright install chromium (and install the system libraries it needs).',
        },
  );
  const canvas = probe.canvas;
  if (!canvas?.loaded) {
    checks.push({
      name: 'canvas',
      status: 'fail',
      detail: `The canvas native module did not load: ${canvas?.detail ?? 'unknown error'}`,
      hint: 'Run pnpm install --frozen-lockfile and check the @napi-rs/canvas platform binary.',
    });
  } else if (canvas.fontFamilies <= 0 || !(canvas.sampleTextWidth > 0)) {
    checks.push({
      name: 'fonts',
      status: 'fail',
      detail: `Canvas sees ${canvas.fontFamilies} font families and measured text width ${canvas.sampleTextWidth}.`,
      hint: 'Install system fonts (fonts-dejavu-core or Liberation) or copy TTF files into $HOME/.fonts, then rerun.',
    });
  } else {
    checks.push({
      name: 'fonts',
      status: 'pass',
      detail: `Canvas loaded ${canvas.fontFamilies} font families; sample text width ${canvas.sampleTextWidth.toFixed(1)} px.`,
    });
  }
  return { ok: checks.every((check) => check.status !== 'fail'), checks };
}

export async function probeEnvironment(root = defaultRoot) {
  const tools = {};
  for (const tool of ['ffmpeg', 'ffprobe']) {
    tools[tool] =
      spawnSync(tool, ['-version'], {
        stdio: 'ignore',
        shell: process.platform === 'win32',
      }).status === 0;
  }
  const pnpm = spawnSync('pnpm', ['--version'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const pnpmVersion = pnpm.status === 0 ? pnpm.stdout.trim() : null;

  let chromium;
  try {
    const { chromium: launcher } = await import('playwright');
    const executable = launcher.executablePath();
    if (!executable || !existsSync(executable)) {
      chromium = {
        available: false,
        detail: `executable not installed at ${executable || 'unknown path'}`,
      };
    } else {
      const browser = await launcher.launch({ headless: true, timeout: 15_000 });
      await browser.close();
      chromium = { available: true, detail: `Chromium starts (${executable}).` };
    }
  } catch (error) {
    chromium = {
      available: false,
      detail: error instanceof Error ? error.message.split('\n')[0] : String(error),
    };
  }

  let canvas = { loaded: false, fontFamilies: 0, sampleTextWidth: 0, detail: '' };
  try {
    const require = createRequire(join(root, 'packages', 'core', 'package.json'));
    const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
    const fontFamilies = GlobalFonts.families.length;
    const context = createCanvas(64, 32).getContext('2d');
    context.font = '600 16px sans-serif';
    const sampleTextWidth = context.measureText('Journey preflight').width;
    canvas = { loaded: true, fontFamilies, sampleTextWidth, detail: '' };
  } catch (error) {
    canvas.detail = error instanceof Error ? error.message : String(error);
  }

  return { nodeVersion: process.version, pnpmVersion, tools, chromium, canvas };
}

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function main() {
  const probe = await probeEnvironment();
  const report = evaluatePreflight(probe);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const check of report.checks) {
      console.log(`[${check.status.toUpperCase()}] ${check.name}: ${check.detail}`);
      if (check.hint && check.status !== 'pass') console.log(`       fix: ${check.hint}`);
    }
    console.log(report.ok ? 'Preflight passed.' : 'Preflight failed.');
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
