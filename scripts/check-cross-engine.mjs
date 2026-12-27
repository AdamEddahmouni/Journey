/**
 * Cross-engine check (Journey Next Engine, Phase 4).
 *
 * Blood discovers and plans a demonstration; Chromium then runs a headless
 * preview of the same plan, which verifies that every target in the plan is
 * present and executable before recording. This measures whether
 * preview-before-record already covers targets produced by a different
 * engine, instead of adding a separate target-presence check.
 *
 * Usage:
 *   node scripts/check-cross-engine.mjs [--cdp http://127.0.0.1:9222]
 *     [--fixture landing] [--max-steps 6] [--out artifacts/engine-cross.json]
 *
 * Requires a prior `pnpm build`. Run inside WSL2 Ubuntu with Blood Browser on
 * loopback and a Linux Playwright Chromium so both engines share the fixture
 * namespace. Exits 0 only when Blood plans steps and Chromium's preview
 * completes them without recoveries.
 */
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { arch, cpus, platform as osPlatform, release, tmpdir, totalmem } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const cdpUrl = argValue('--cdp', process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222');
const fixture = argValue('--fixture', 'landing');
const maxSteps = argValue('--max-steps', '6');
const outFile = argValue('--out', join(root, 'artifacts', 'engine-cross.json'));
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');
const fixtureRoot = join(root, 'tests', 'fixtures');
if (!existsSync(cli)) {
  console.error('Missing apps/cli/dist/bin.js. Run "pnpm build" first.');
  process.exit(2);
}
const round1 = (value) => Math.round(value * 10) / 10;
const errorText = (error) => (error instanceof Error ? error.message : String(error));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function startFixtureServer() {
  const server = createServer((request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
      let relative = normalize(pathname).replace(/^([/\\]|\.\.[/\\])+/, '');
      let target = join(fixtureRoot, relative);
      if (pathname.endsWith('/')) target = join(target, 'index.html');
      if (!target.startsWith(fixtureRoot) || !existsSync(target) || !statSync(target).isFile()) {
        response.writeHead(404).end('not found');
        return;
      }
      response.writeHead(200, {
        'content-type': MIME[extname(target)] ?? 'application/octet-stream',
      });
      response.end(readFileSync(target));
    } catch {
      response.writeHead(400).end('bad request');
    }
  });
  return new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolveListen({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

// Async child processes keep the in-process fixture server answering while
// the CLI's browser is running.
function runCli(cliArgs, timeoutMs = 180_000) {
  const started = performance.now();
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [cli, ...cliArgs], {
      cwd: root,
      env: { ...process.env, JOURNEY_BLOOD_CDP_URL: cdpUrl },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let spawnError = null;
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      spawnError = error;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveRun({
        exitCode: code,
        wallMs: round1(performance.now() - started),
        stdout,
        stderr,
        error:
          code === 0
            ? null
            : (stderr || stdout || errorText(spawnError)).trim().slice(-700) || 'command failed',
      });
    });
  });
}

function parseCiEnvelope(stdout) {
  const trimmed = stdout.trim();
  if (trimmed === '') return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall back to the last complete JSON line if anything else was printed.
    const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().startsWith('{'));
    try {
      return JSON.parse(lines[lines.length - 1] ?? '');
    } catch {
      return null;
    }
  }
}

const started = await startFixtureServer();
const targetUrl = `${started.origin}/${fixture.replace(/^\/+|\/+$/g, '')}/`;
const workDir = mkdtempSync(join(tmpdir(), 'journey-cross-engine-'));
const planPath = join(workDir, 'plan.journey.json');
const result = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  host: {
    platform: osPlatform(),
    release: release(),
    arch: arch(),
    node: process.version,
    cpuModel: cpus()[0]?.model ?? 'unknown',
    cpuCount: cpus().length,
    totalMemMB: Math.round(totalmem() / 1024 / 1024),
  },
  cdpUrl,
  fixture,
  targetUrl,
  engines: { plan: 'blood', preview: 'chromium' },
  measurement:
    'Built CLI: plan runs headless on Blood over loopback CDP; preview runs headless on Playwright Chromium against the same fixture. Both child processes are included in wallMs (CLI startup, browser work, no recording or export).',
  plan: null,
  preview: null,
  checks: [],
  pass: false,
};

try {
  const planRun = await runCli([
    'plan',
    targetUrl,
    '--planner',
    'automatic',
    '--max-steps',
    String(maxSteps),
    '--engine',
    'blood',
    '--blood-cdp-url',
    cdpUrl,
    '--out',
    planPath,
  ]);
  let steps = [];
  let planError = null;
  if (planRun.exitCode === 0 && existsSync(planPath)) {
    try {
      const parsed = JSON.parse(readFileSync(planPath, 'utf8'));
      steps = Array.isArray(parsed.steps) ? parsed.steps : [];
    } catch (error) {
      planError = `could not parse plan: ${errorText(error)}`;
    }
  } else if (planRun.exitCode === 0) {
    planError = 'plan command succeeded but wrote no plan file';
  }
  result.plan = {
    exitCode: planRun.exitCode,
    wallMs: planRun.wallMs,
    steps: steps.length,
    stepSummary: steps.map((step) => ({
      id: step.id ?? null,
      action: step.action ?? null,
      target: step.target
        ? `${step.target.role ?? ''}:${step.target.name ?? step.target.text ?? ''}`
        : null,
    })),
    error: planRun.exitCode === 0 ? planError : (planError ?? planRun.error),
  };

  if (steps.length > 0 && planRun.exitCode === 0) {
    const previewRun = await runCli([
      '--ci',
      'preview',
      planPath,
      '--headless',
      '--engine',
      'chromium',
    ]);
    const envelope = parseCiEnvelope(previewRun.stdout);
    const previewResult = envelope?.result ?? null;
    result.preview = {
      exitCode: previewRun.exitCode,
      wallMs: previewRun.wallMs,
      ok: envelope?.ok === true,
      events: typeof previewResult?.events === 'number' ? previewResult.events : null,
      recoveries: Array.isArray(previewResult?.recoveries) ? previewResult.recoveries : null,
      recoveriesCount: Array.isArray(previewResult?.recoveries)
        ? previewResult.recoveries.length
        : null,
      browserEngine: previewResult?.browserEngine ?? null,
      guard: previewResult?.guard ?? null,
      error:
        previewRun.exitCode === 0 && envelope === null
          ? `could not parse CI output: ${previewRun.stdout.trim().slice(-300)}`
          : previewRun.exitCode === 0
            ? null
            : (envelope?.error?.message ?? previewRun.error),
    };
  } else {
    result.preview = {
      exitCode: null,
      wallMs: null,
      ok: false,
      events: null,
      recoveries: null,
      recoveriesCount: null,
      browserEngine: null,
      guard: null,
      error: 'skipped: Blood plan produced no steps',
    };
  }

  const check = (id, pass, detail = {}) => result.checks.push({ id, pass, ...detail });
  check('cross-plan-blood-runs', planRun.exitCode === 0, {
    exitCode: planRun.exitCode,
    wallMs: planRun.wallMs,
  });
  check('cross-plan-produces-steps', steps.length > 0, { steps: steps.length });
  check('cross-preview-chromium-completes', result.preview.ok === true, {
    exitCode: result.preview.exitCode,
    wallMs: result.preview.wallMs,
  });
  check('cross-preview-uses-chromium', result.preview.browserEngine === 'chromium', {
    browserEngine: result.preview.browserEngine,
  });
  check('cross-preview-has-events', (result.preview.events ?? 0) > 0, {
    events: result.preview.events,
  });
  check('cross-preview-no-recoveries', result.preview.recoveriesCount === 0, {
    recoveries: result.preview.recoveriesCount,
    details: result.preview.recoveries,
  });
  result.pass = result.checks.every((entry) => entry.pass);
} catch (error) {
  result.checks.push({ id: 'cross-check-completed', pass: false, error: errorText(error) });
  result.pass = false;
} finally {
  started.server.close();
  rmSync(workDir, { recursive: true, force: true });
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);

for (const entry of result.checks) {
  console.log(`${entry.pass ? 'PASS' : 'FAIL'}  ${entry.id}  ${JSON.stringify(entry)}`);
}
console.log(
  `plan (blood): exit ${result.plan?.exitCode}, ${result.plan?.steps} step(s), ${result.plan?.wallMs} ms; ` +
    `preview (chromium): exit ${result.preview?.exitCode}, ${result.preview?.events} event(s), ` +
    `${result.preview?.recoveriesCount} recoveries, ${result.preview?.wallMs} ms`,
);
if (result.plan?.error) console.error(`plan error: ${result.plan.error}`);
if (result.preview?.error) console.error(`preview error: ${result.preview.error}`);
console.log(`Wrote ${outFile}`);
process.exit(result.pass ? 0 : 1);
