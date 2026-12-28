/**
 * Engine qualification pair-run (Journey Next Engine, Phase 2).
 *
 * Runs the same discovery, a headless preview and a capture-only record
 * through Chromium and through Blood Browser, then compares what came
 * back: discovery shape must match, Blood capture must produce a
 * usable frame cadence, and the Blood run must export to a playable
 * MP4. This is the evidence ADR 0011's promotion gates rest on; it
 * does not by itself qualify Blood rendering as pixel-identical (the
 * frame hashes quantify divergence, they do not excuse it).
 *
 * Requires a prior `pnpm build`. The fixture origin must be reachable
 * from both browsers: Chromium runs on this host, Blood usually runs
 * in WSL2/Docker, so serve the fixtures where Blood can see them, e.g.
 *   python3 -m http.server 4199 --bind 127.0.0.1 --directory tests/fixtures
 * inside WSL2, then:
 *   JOURNEY_FIXTURE_URL=http://127.0.0.1:4199 node scripts/engine-qualify.mjs
 * Synthetic local fixtures only - never a credentialed application.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');
const fixtureUrl = (process.env.JOURNEY_FIXTURE_URL ?? 'http://127.0.0.1:4199').replace(/\/$/, '');
const outDir = join(root, 'artifacts', 'engine-qualify');
const runsDir = join(outDir, 'runs');
const outFile = process.argv[2] ?? join(outDir, 'qualify.json');

if (!existsSync(cli)) {
  console.error(`Missing ${cli}. Run "pnpm build" first.`);
  process.exit(2);
}
mkdirSync(runsDir, { recursive: true });

const checks = [];
function check(id, pass, detail = {}) {
  checks.push({ id, pass, ...detail });
  console.log(`${pass ? 'pass' : 'FAIL'}  ${id}`);
}

function runCli(args, timeoutMs = 300_000) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status,
    ms: Math.round(performance.now() - started),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

// --- discovery equivalence ---------------------------------------------------
async function discover(engine) {
  const args = ['discover', `${fixtureUrl}/landing/`, '--json', '--max-pages', '3'];
  if (engine === 'blood') args.push('--engine', 'blood');
  const run = runCli(args);
  if (run.status !== 0)
    return { engine, ok: false, ms: run.ms, error: (run.stderr || run.stdout).slice(-800) };
  try {
    const parsed = JSON.parse(run.stdout);
    const pages = (parsed.pages ?? []).map((page) => ({
      url: page.url,
      title: page.title,
      headings: (page.headings ?? []).length,
      headingNames: page.headings ?? [],
      elements: (page.elements ?? []).length,
      targetable: (page.elements ?? []).filter((el) => el.targetable).length,
      links: (page.elements ?? []).filter((el) => el.href).length,
    }));
    return { engine, ok: true, ms: run.ms, pages };
  } catch (error) {
    return { engine, ok: false, ms: run.ms, error: `unparsable stdout: ${error.message}` };
  }
}

const discoveryChromium = await discover('chromium');
const discoveryBlood = await discover('blood');
const shape = (d) =>
  d.ok
    ? d.pages
        .map((p) => `${p.title}|h${p.headings}|e${p.elements}|t${p.targetable}|l${p.links}`)
        .join(';')
    : `error:${d.error}`;
check('discovery-blood-runs', discoveryBlood.ok, {
  ms: discoveryBlood.ms,
  error: discoveryBlood.error,
});
check('discovery-shape-matches-chromium', shape(discoveryBlood) === shape(discoveryChromium), {
  chromium: shape(discoveryChromium),
  blood: shape(discoveryBlood),
  chromiumMs: discoveryChromium.ms,
  bloodMs: discoveryBlood.ms,
});

// --- project for preview/record ----------------------------------------------
const project = {
  schemaVersion: 1,
  name: 'Engine qualification',
  target: { url: `${fixtureUrl}/landing/` },
  presentation: { width: 1_920, height: 1_080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    { id: 'step-001', action: 'navigate', url: `${fixtureUrl}/landing/` },
    { id: 'step-002', action: 'scroll', target: { strategy: 'heading', name: 'Features' } },
    {
      id: 'step-003',
      action: 'scroll',
      target: { strategy: 'heading', name: 'Frequently asked questions' },
    },
    { id: 'step-004', action: 'wait', durationMs: 600 },
  ],
};
const projectFile = join(outDir, 'qualify.journey.json');
writeFileSync(projectFile, `${JSON.stringify(project, null, 2)}\n`);

function preview(engine) {
  const args = ['preview', projectFile, '--headless'];
  if (engine === 'blood') args.push('--engine', 'blood');
  const run = runCli(args);
  return { engine, ok: run.status === 0, ms: run.ms, tail: (run.stderr || run.stdout).slice(-400) };
}
const previewChromium = preview('chromium');
const previewBlood = preview('blood');
check('preview-blood-runs', previewBlood.ok, {
  ms: previewBlood.ms,
  chromiumMs: previewChromium.ms,
});

// --- capture cadence -----------------------------------------------------------
function record(engine) {
  const args = ['record', projectFile, '--no-export', '-o', runsDir];
  if (engine === 'blood') args.push('--engine', 'blood');
  const finalArgs = args;
  const run = runCli(finalArgs);
  const runLine = run.stdout.split(/\r?\n/).findLast((line) => line.trim().startsWith('Run:'));
  if (run.status !== 0 || !runLine) {
    return { engine, ok: false, ms: run.ms, error: (run.stderr || run.stdout).slice(-800) };
  }
  const runDir = runLine.trim().slice('Run:'.length).trim();
  const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8'));
  const times = frames
    .map((f) => f.presentedAtMs ?? f.tMs)
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  const firstFrame = frames[0]
    ? {
        file: frames[0].file,
        bytes: readFileSync(join(runDir, 'frames', frames[0].file)).length,
        sha256: sha256(readFileSync(join(runDir, 'frames', frames[0].file))),
      }
    : null;
  return {
    engine,
    ok: true,
    ms: run.ms,
    runDir,
    status: manifest.status,
    browserEngine: manifest.browserEngine ?? null,
    frames: frames.length,
    withPresentationTimes: times.length,
    maxGapMs: gaps.length ? Math.max(...gaps) : null,
    medianGapMs: gaps.length ? gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] : null,
    firstFrame,
  };
}
rmSync(runsDir, { recursive: true, force: true });
mkdirSync(runsDir, { recursive: true });
const recordChromium = record('chromium');
const recordBlood = record('blood');
check('record-blood-runs', recordBlood.ok && recordBlood.status === 'captured', {
  error: recordBlood.error,
  browserEngine: recordBlood.browserEngine,
});
// The Phase 2 screencast diagnosis showed Blood delivers frames at a ~40 ms
// median gap (~24 fps) against Chromium's ~17 ms (~60 fps). The cadence rule
// for a usable recording is ~30 fps, so the check now enforces the floor with
// a 34 ms median-gap ceiling instead of only requiring 20 frames.
const MAX_USABLE_MEDIAN_GAP_MS = 34;
check(
  'record-blood-cadence-usable',
  recordBlood.frames >= 20 &&
    recordBlood.withPresentationTimes === recordBlood.frames &&
    recordBlood.medianGapMs !== null &&
    recordBlood.medianGapMs <= MAX_USABLE_MEDIAN_GAP_MS,
  {
    frames: recordBlood.frames,
    chromiumFrames: recordChromium.frames,
    medianGapMs: recordBlood.medianGapMs,
    chromiumMedianGapMs: recordChromium.medianGapMs,
    maxGapMs: recordBlood.maxGapMs,
    rule: `median frame gap <= ${MAX_USABLE_MEDIAN_GAP_MS} ms (about 30 fps)`,
  },
);
check('record-manifest-engine-stamped', recordBlood.browserEngine === 'blood', {
  chromium: recordChromium.browserEngine,
  blood: recordBlood.browserEngine,
});

// --- export the Blood run -------------------------------------------------------
let exportInfo = { ok: false };
if (recordBlood.ok) {
  const videoPath = join(outDir, 'blood-run.mp4');
  const run = runCli(['export', recordBlood.runDir, '-o', videoPath]);
  const probe = existsSync(videoPath)
    ? spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=codec_name,width,height,r_frame_rate',
          '-of',
          'json',
          videoPath,
        ],
        { encoding: 'utf8' },
      )
    : null;
  let stream = null;
  try {
    stream = probe ? (JSON.parse(probe.stdout)?.streams?.[0] ?? null) : null;
  } catch {
    // Unparsable ffprobe output keeps stream null and fails the check below.
  }
  exportInfo = { ok: run.status === 0 && stream?.codec_name === 'h264', stream, ms: run.ms };
}
check('blood-run-exports-h264', exportInfo.ok, { stream: exportInfo.stream });

const verdict = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  fixtureUrl,
  discovery: { chromium: discoveryChromium, blood: discoveryBlood },
  preview: { chromium: previewChromium, blood: previewBlood },
  record: { chromium: recordChromium, blood: recordBlood },
  export: exportInfo,
  visualDivergence: {
    note: 'First-frame hash/size differ when the rasterizers differ; recorded for honesty, not as a pass gate.',
    chromiumFirstFrame: recordChromium.firstFrame ?? null,
    bloodFirstFrame: recordBlood.firstFrame ?? null,
  },
  checks,
  pass: checks.every((c) => c.pass),
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(verdict, null, 2)}\n`);
console.log(`\n${verdict.pass ? 'PASS' : 'FAIL'} engine qualification -> ${outFile}`);
process.exit(verdict.pass ? 0 : 1);
