/**
 * CPU profile of Journey's JavaScript across plan, record, export and
 * validate (Journey Next Engine, Phase 2).
 *
 * Runs the built CLI with `node --cpu-prof` for each command against the
 * local landing fixture, parses the `.cpuprofile` files and ranks functions
 * by self samples and by bucket (Journey core/protocol/CLI, Node internals,
 * dependencies, V8 idle). The profile covers the CLI's Node process only:
 * Chromium and FFmpeg are child processes, so wall time is reported beside
 * the JS profile time to show how much of each command is Node CPU work.
 *
 * Usage:
 *   node scripts/profile-journey.mjs [--out artifacts/profile-summary.json]
 *     [--max-steps 8]
 *
 * Requires a prior `pnpm build`, Playwright Chromium and FFmpeg on PATH.
 * Profiles and temporary run files go under artifacts/profiles and the OS
 * temp directory; nothing outside is modified.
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
const outFile = argValue('--out', join(root, 'artifacts', 'profile-summary.json'));
const maxSteps = argValue('--max-steps', '8');
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');
if (!existsSync(cli)) {
  console.error('Missing apps/cli/dist/bin.js. Run "pnpm build" first.');
  process.exit(2);
}
const fixtureRoot = join(root, 'tests', 'fixtures');
const profilesDir = join(root, 'artifacts', 'profiles');
rmSync(profilesDir, { recursive: true, force: true });
mkdirSync(profilesDir, { recursive: true });
const workDir = mkdtempSync(join(tmpdir(), 'journey-profile-'));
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

function normalizeUrl(raw) {
  if (!raw) return '(native)';
  if (raw.startsWith('node:')) return raw;
  let short = raw.replace(/^file:\/\/\/?/, '').replace(/\\/g, '/');
  const rootPosix = root.replace(/\\/g, '/');
  if (short.startsWith(rootPosix)) short = `.${short.slice(rootPosix.length)}`;
  return short;
}

function bucketOf(rawUrl, fn) {
  if (!rawUrl) {
    return ['(idle)', '(program)', '(root)'].includes(fn) ? 'v8-idle/program' : 'v8-other';
  }
  if (rawUrl.startsWith('node:')) return 'node-internal';
  const url = rawUrl.replace(/\\/g, '/');
  if (/\/packages\/core\/(dist|src)\//.test(url)) return 'journey-core';
  if (/\/packages\/protocol\/(dist|src)\//.test(url)) return 'journey-protocol';
  if (/\/apps\/cli\/(dist|src)\//.test(url)) return 'journey-cli';
  const pnpm = /node_modules\/\.pnpm\/([^/]+)\//.exec(url);
  if (pnpm) return `dep:${pnpm[1].split('@')[0]}`;
  const plain = /node_modules\/([^/]+)\//.exec(url);
  if (plain) return `dep:${plain[1]}`;
  return 'other';
}

function parseProfile(file) {
  const profile = JSON.parse(readFileSync(file, 'utf8'));
  const nodeById = new Map((profile.nodes ?? []).map((node) => [node.id, node]));
  const sampleCounts = new Map();
  for (const id of profile.samples ?? []) sampleCounts.set(id, (sampleCounts.get(id) ?? 0) + 1);
  const totalSamples = profile.samples?.length ?? 0;
  const profileMs = round1(((profile.endTime ?? 0) - (profile.startTime ?? 0)) / 1000);
  const functions = new Map();
  const buckets = new Map();
  for (const [id, count] of sampleCounts) {
    const callFrame = nodeById.get(id)?.callFrame ?? {};
    const fn = callFrame.functionName || '(anonymous)';
    const rawUrl = callFrame.url || '';
    const key = `${fn} @ ${normalizeUrl(rawUrl)}`;
    functions.set(key, (functions.get(key) ?? 0) + count);
    const bucket = bucketOf(rawUrl, fn);
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + count);
  }
  const percent = (count) =>
    totalSamples > 0 ? Math.round((count / totalSamples) * 1000) / 10 : 0;
  const topFunctions = [...functions.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([fn, count]) => ({
      function: fn,
      samples: count,
      percent: percent(count),
      approxSelfMs: round1((count / Math.max(1, totalSamples)) * profileMs),
    }));
  const topBuckets = [...buckets.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([bucket, count]) => ({ bucket, samples: count, percent: percent(count) }));
  return { profileMs, totalSamples, topBuckets, topFunctions };
}

// Runs asynchronously so the in-process fixture server keeps answering the
// CLI's browser while the child process is being profiled.
function runProfiled(name, cliArgs) {
  const profileName = `${name}.cpuprofile`;
  const profilePath = join(profilesDir, profileName);
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        '--cpu-prof',
        '--cpu-prof-dir',
        profilesDir,
        '--cpu-prof-name',
        profileName,
        cli,
        ...cliArgs,
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    let spawnError = null;
    const timer = setTimeout(() => child.kill('SIGKILL'), 300_000);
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
      const wallMs = round1(performance.now() - started);
      const entry = {
        command: name,
        args: cliArgs,
        exitCode: code,
        wallMs,
        profile: null,
        error: null,
      };
      if (code !== 0) {
        entry.error = (stderr || stdout || errorText(spawnError)).trim().slice(-600);
      }
      if (existsSync(profilePath)) {
        try {
          entry.profile = parseProfile(profilePath);
        } catch (error) {
          entry.error = `profile parse failed: ${errorText(error)}`;
        }
      } else if (entry.error === null) {
        entry.error = `no CPU profile written to ${profilePath}`;
      }
      resolve({ entry, stdout });
    });
  });
}

const started = await startFixtureServer();
const base = started.origin;
const projectPath = join(workDir, 'plan.journey.json');
const runsDir = join(workDir, 'runs');
const videoPath = join(workDir, 'export.mp4');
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
  maxSteps: Number(maxSteps),
  measurement:
    'node --cpu-prof on apps/cli/dist/bin.js; Chromium and FFmpeg are child processes outside this Node CPU profile, so compare wallMs with profile.profileMs rather than treating JS samples as wall time.',
  commands: [],
  errors: [],
};

try {
  const plan = await runProfiled('plan', [
    'plan',
    `${base}/landing/`,
    '--planner',
    'automatic',
    '--max-steps',
    String(maxSteps),
    '--out',
    projectPath,
  ]);
  result.commands.push(plan.entry);

  const validate = await runProfiled('validate', ['validate', projectPath]);
  result.commands.push(validate.entry);

  let runDir = null;
  if (plan.entry.exitCode === 0) {
    const record = await runProfiled('record', [
      'record',
      projectPath,
      '--no-export',
      '-o',
      runsDir,
    ]);
    result.commands.push(record.entry);
    const runLine = record.stdout.split(/\r?\n/).findLast((line) => line.trim().startsWith('Run:'));
    if (runLine) runDir = runLine.trim().slice('Run:'.length).trim();
    if (!runDir) {
      result.errors.push('record did not print a Run: line');
    }
  } else {
    result.errors.push('plan failed; record and export were not run');
  }

  if (runDir) {
    const exported = await runProfiled('export', ['export', runDir, '-o', videoPath]);
    result.commands.push(exported.entry);
  }
} catch (error) {
  result.errors.push(errorText(error));
} finally {
  started.server.close();
  rmSync(workDir, { recursive: true, force: true });
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);

for (const command of result.commands) {
  if (command.error) {
    console.log(
      `${command.command}: exit ${command.exitCode}, wall ${command.wallMs} ms - ${command.error}`,
    );
    continue;
  }
  const profile = command.profile;
  const bucketText = profile.topBuckets
    .slice(0, 3)
    .map((entry) => `${entry.bucket} ${entry.percent}%`)
    .join(', ');
  console.log(
    `${command.command}: wall ${command.wallMs} ms, JS profile ${profile.profileMs} ms (${profile.totalSamples} samples); ${bucketText}`,
  );
  for (const fn of profile.topFunctions.slice(0, 3)) {
    console.log(`  ${fn.percent}%  ${fn.function}`);
  }
}
for (const error of result.errors) console.error(`error: ${error}`);
if (result.errors.length > 0 || result.commands.some((command) => command.exitCode !== 0)) {
  process.exit(1);
}
console.log(`Wrote ${outFile}`);
