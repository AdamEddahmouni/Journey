/**
 * Durable demonstration quality laboratory - full rendered run (lane A2).
 *
 * For every case in tests/fixtures/quality-lab/corpus.json:
 *   1. record the real Chromium fixture interactions from the fixed workload,
 *   2. compose and export a real MP4 from the stored frames,
 *   3. validate full decoding with FFmpeg and metadata with ffprobe,
 *   4. extract representative frames and render a contact sheet,
 *   5. write machine-readable and human-readable results.
 *
 * It also demonstrates "record once, produce many": one captured dashboard run
 * is exported through all six presentation variants, measuring wall time,
 * composition statistics, output size and in-process Node RSS, with no
 * recapture. The portrait case is recorded and exported at 1080x1920.
 *
 * Visual quality is NOT inferred from metrics: each case stays
 * `visualInspection: not-yet-reviewed` until a reviewer writes a review file
 * and runs this script with `--attach-review-only --review <file>`.
 *
 * A full rerun never reuses an older visual review: it resets cases to
 * unreviewed until the new renders are reviewed and attached explicitly.
 * `--only` writes qualification-partial.json/.md and leaves the full report
 * untouched.
 *
 * Evidence (gitignored): artifacts/velocity/quality-lab/.
 * Usage: node scripts/qualify-quality-lab.mjs [--out <dir>] [--only id,id]
 *        node scripts/qualify-quality-lab.mjs --attach-review-only --review <file>
 * Requires `pnpm build` first.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const reviewOnly = args.includes('--attach-review-only');
const outDir = resolve(root, option('--out', 'artifacts/velocity/quality-lab'));
const mediaDir = join(outDir, 'media');
const runsDir = join(outDir, 'runs');
const variantsDir = join(outDir, 'variants');
const reviewPath = option('--review', join(outDir, 'visual-review.json'));
const only = option('--only', '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);
// A subset run must not overwrite the full report or its attached review.
const partialRun = only.length > 0;
const reportPath = join(outDir, partialRun ? 'qualification-partial.json' : 'qualification.json');
const markdownPath = join(outDir, partialRun ? 'qualification-partial.md' : 'qualification.md');

const corePath = join(root, 'packages', 'core', 'dist', 'index.js');
if (!reviewOnly && !existsSync(corePath)) {
  console.error('Core is not built. Run "pnpm build" first.');
  process.exit(2);
}
const corpusPath = join(root, 'tests', 'fixtures', 'quality-lab', 'corpus.json');
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));
const corpusCases = Array.isArray(corpus.cases) ? corpus.cases : [];

/**
 * Fixed lab workloads. Each step sequence reproduces the case's expected
 * outcomes on its local synthetic fixture; selectors match the fixture markup.
 */
const WORKLOADS = {
  'landing-overview': {
    fixture: 'static-marketing',
    steps: [
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Watch overview' },
      },
      { action: 'assert', target: { strategy: 'text', text: 'Overview tour started.' } },
    ],
  },
  'dashboard-operations': {
    fixture: 'analytics-showcase',
    steps: [
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Refresh dashboard' },
      },
      { action: 'assert', target: { strategy: 'text', text: 'Last refreshed just now.' } },
    ],
  },
  'onboarding-questionnaire': {
    fixture: 'multi-step-form',
    steps: [
      {
        action: 'type',
        target: { strategy: 'label', name: 'Workspace name' },
        text: 'Orbit demo',
      },
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Continue' } },
      { action: 'assert', target: { strategy: 'text', text: 'Step 2 of 3' } },
    ],
  },
  'form-workspace-request': {
    fixture: 'multi-step-form',
    steps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Continue' } },
      {
        action: 'assert',
        target: {
          strategy: 'text',
          text: 'Enter a workspace name with at least three characters.',
        },
      },
      {
        action: 'type',
        target: { strategy: 'label', name: 'Workspace name' },
        text: 'Orbit demo',
      },
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Continue' } },
      { action: 'assert', target: { strategy: 'text', text: 'Step 2 of 3' } },
    ],
  },
  'pricing-comparison': {
    fixture: 'static-marketing',
    path: 'pricing.html',
    steps: [
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Help me choose' },
      },
      {
        action: 'assert',
        target: { strategy: 'text', text: 'Team plan recommended for growing operations teams.' },
      },
    ],
  },
  'portrait-social-clip': {
    fixture: 'css-animation',
    steps: [
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Pause animations' },
      },
      { action: 'assert', target: { strategy: 'text', text: 'Animation status: paused' } },
    ],
  },
  'docs-reports-walkthrough': {
    fixture: 'js-spa',
    steps: [
      { action: 'click', target: { strategy: 'role', role: 'link', name: 'Reports' } },
      { action: 'assert', target: { strategy: 'text', text: 'Report queue ready.' } },
    ],
  },
  'modal-invite-dialog': {
    fixture: 'modal-tabs',
    steps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Invite member' } },
      { action: 'assert', target: { strategy: 'heading', name: 'Invite a teammate' } },
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Close dialog' } },
      {
        action: 'assert',
        target: { strategy: 'heading', name: 'Invite a teammate' },
        state: 'hidden',
      },
    ],
  },
  'release-notes-scroll': {
    fixture: 'nested-scroll',
    steps: [
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Jump to changelog' },
      },
      { action: 'assert', target: { strategy: 'text', text: 'Jumped to changelog.' } },
    ],
  },
  'animated-waveform': {
    fixture: 'canvas-animation',
    steps: [
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Replay waveform' },
      },
      { action: 'assert', target: { strategy: 'text', text: 'Waveform replayed.' } },
    ],
  },
};

const missing = corpusCases.filter((entry) => !WORKLOADS[entry.id]).map((entry) => entry.id);
if (missing.length > 0) {
  console.error(`Quality lab corpus cases without a workload: ${missing.join(', ')}`);
  process.exit(2);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};
const fixtureRoot = join(root, 'tests', 'fixtures');

function fixtureHandler(request, response) {
  try {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    let target = normalize(join(fixtureRoot, pathname));
    if (!(target === fixtureRoot || target.startsWith(fixtureRoot + sep))) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      if (pathname.startsWith('/velocity-apps/js-spa/') && !extname(pathname)) {
        target = join(fixtureRoot, 'velocity-apps', 'js-spa', 'index.html');
      } else {
        response.writeHead(404).end('Not found');
        return;
      }
    }
    const type = MIME[extname(target).toLowerCase()] ?? 'application/octet-stream';
    const body = readFileSync(target);
    response.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-store',
      'content-length': body.length,
    });
    response.end(body);
  } catch (error) {
    response.writeHead(500).end(String(error?.message ?? error));
  }
}

const toPosix = (value) => value.split(sep).join('/');
const rel = (path) =>
  toPosix(
    resolve(path)
      .slice(root.length)
      .replace(/^[\\/]/, ''),
  );

function writeMarkdown(report) {
  const lines = [
    '# Quality laboratory qualification',
    '',
    `Generated: ${report.generatedAt} — commit \`${report.commit ?? 'unknown'}\``,
    '',
    'This report is rendered evidence, not a release qualification. Visual findings are recorded',
    'separately for each case; "not-yet-reviewed" means no person or reviewing agent inspected the',
    'frames yet.',
    '',
    '| Case | Category | Status | Video | Duration | Dimensions | Decoded frames | Contact sheet | Visual review |',
    '| ---- | -------- | ------ | ----- | -------- | ---------- | -------------- | ------------- | ------------- |',
  ];
  for (const entry of report.cases) {
    const landscape = entry.landscape ?? entry.portrait;
    const probe = landscape?.ffprobe;
    const review = entry.visualReview;
    lines.push(
      `| ${entry.id} | ${entry.category} | ${entry.status} | ${landscape ? `\`${landscape.video}\`` : '–'} | ${
        probe ? `${probe.durationSeconds} s` : '–'
      } | ${probe ? `${probe.width}×${probe.height}` : '–'} | ${
        landscape?.ffprobe?.decodedFrames ?? '–'
      } | ${landscape?.contactSheet ? `\`${landscape.contactSheet}\`` : '–'} | ${
        review ? `${review.verdict} (${review.reviewer})` : 'not-yet-reviewed'
      } |`,
    );
  }
  lines.push('', '## Record once, produce many', '');
  if (report.recordOnceProduceMany) {
    const block = report.recordOnceProduceMany;
    lines.push(
      `Source run: \`${block.sourceRun}\` (captured once; no recapture for any variant).`,
      '',
      '| Variant | Format | Quality | Dimensions | Wall (ms) | Size (bytes) | Frames rendered / reused | Node RSS peak (MB) |',
      '| ------- | ------ | ------- | ---------- | --------- | ------------ | ------------------------ | ------------------ |',
    );
    for (const variant of block.outputs) {
      lines.push(
        `| ${variant.variantId} | ${variant.format} | ${variant.quality} | ${
          variant.ffprobe ? `${variant.ffprobe.width}×${variant.ffprobe.height}` : '–'
        } | ${variant.wallMs} | ${variant.bytes} | ${
          variant.compose
            ? `${variant.compose.framesRendered} / ${variant.compose.framesReused}`
            : '–'
        } | ${variant.nodeRssPeakMB} |`,
      );
    }
  } else {
    lines.push('Not run in this report.');
  }
  if (report.recordOnceProduceMany?.visualReview) {
    const variantReview = report.recordOnceProduceMany.visualReview;
    lines.push(
      '',
      `Variant visual verdict: **${variantReview.verdict}** (${variantReview.reviewer}).`,
      '',
    );
    for (const finding of variantReview.findings ?? []) lines.push(`- ${finding}`);
  }
  if (report.cases.some((entry) => entry.visualReview)) {
    lines.push('', '## Visual findings', '');
    for (const entry of report.cases) {
      const reviewEntry = entry.visualReview;
      if (!reviewEntry) continue;
      lines.push(`### ${entry.id} — ${reviewEntry.verdict}`, '');
      for (const strength of reviewEntry.strengths ?? []) lines.push(`- Strength: ${strength}`);
      for (const finding of reviewEntry.findings ?? []) {
        lines.push(
          `- Finding (${finding.severity}): ${finding.issue}${finding.frames ? ` [${finding.frames}]` : ''}`,
        );
      }
      lines.push('');
    }
  }
  lines.push('', '## Limits', '');
  for (const limit of report.limits) lines.push(`- ${limit}`);
  lines.push('');
  writeFileSync(markdownPath, lines.join('\n'));
}

if (reviewOnly) {
  if (!existsSync(reportPath)) {
    console.error(`No qualification report at ${reportPath}. Run the lab first.`);
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  if (!existsSync(reviewPath)) {
    console.error(`No review file at ${reviewPath}.`);
    process.exit(2);
  }
  const review = JSON.parse(readFileSync(reviewPath, 'utf8'));
  const reviews = review.cases ?? {};
  for (const entry of report.cases) {
    const caseReview = reviews[entry.id];
    if (caseReview) {
      entry.visualReview = {
        ...caseReview,
        reviewer: review.reviewer ?? 'reviewing agent',
        reviewedAt: review.reviewedAt ?? new Date().toISOString(),
        sheet: entry.landscape?.contactSheet ?? entry.portrait?.contactSheet ?? null,
      };
      if (entry.status === 'recorded-exported') entry.status = 'visually-reviewed';
    }
  }
  report.reviewedAt = new Date().toISOString();
  report.summary.visuallyReviewed = report.cases.filter((entry) => entry.visualReview).length;
  report.summary.portraitCaseQualified = isPortraitCaseQualified(report);
  if (review.variants && report.recordOnceProduceMany) {
    report.recordOnceProduceMany.visualReview = {
      ...review.variants,
      reviewer: review.reviewer ?? 'reviewing agent',
      reviewedAt: report.reviewedAt,
    };
  }
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  writeMarkdown(report);
  const reviewed = report.cases.filter((entry) => entry.visualReview).length;
  console.log(
    `Attached visual review for ${reviewed}/${report.cases.length} cases -> ${reportPath}`,
  );
  process.exit(0);
}

const cases =
  only.length > 0 ? corpusCases.filter((entry) => only.includes(entry.id)) : corpusCases;
if (cases.length === 0) {
  console.error(
    `--only matched no case. Available: ${corpusCases.map((entry) => entry.id).join(', ')}`,
  );
  process.exit(2);
}

const core = await import(pathToFileURL(corePath).href);
const { recordProject, exportRun, resolvePresentationVariant } = core;
for (const [name, fn] of [
  ['recordProject', recordProject],
  ['exportRun', exportRun],
  ['resolvePresentationVariant', resolvePresentationVariant],
]) {
  if (typeof fn !== 'function') {
    console.error(`Core export ${name} is missing; rebuild the repository.`);
    process.exit(2);
  }
}

for (const directory of [outDir, mediaDir, runsDir, variantsDir]) {
  mkdirSync(directory, { recursive: true });
}

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function toolVersion(tool, extra) {
  const result = spawnSync(tool, [extra], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  return result.stdout.split(/\r?\n/)[0]?.trim() ?? null;
}

function runFfmpeg(argsList) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-y', ...argsList], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`ffmpeg ${argsList.join(' ')} failed: ${result.stderr || 'unknown error'}`);
  }
  return result;
}

function probeVideo(videoPath) {
  const result = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-count_frames',
      '-show_entries',
      'format=duration,size,format_name,bit_rate:stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,nb_read_frames,pix_fmt',
      '-of',
      'json',
      videoPath,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`ffprobe failed: ${result.stderr || 'unknown error'}`);
  }
  const parsed = JSON.parse(result.stdout);
  const stream = (parsed.streams ?? []).find((entry) => entry.codec_type === 'video');
  if (!stream) throw new Error('ffprobe found no video stream');
  return {
    container: parsed.format?.format_name ?? null,
    durationSeconds: Number(Number(parsed.format?.duration ?? 0).toFixed(3)),
    sizeBytes: Number(parsed.format?.size ?? 0),
    bitRate: parsed.format?.bit_rate ? Number(parsed.format.bit_rate) : null,
    codec: stream.codec_name,
    width: stream.width,
    height: stream.height,
    pixelFormat: stream.pix_fmt ?? null,
    frameRate: stream.r_frame_rate,
    averageFrameRate: stream.avg_frame_rate,
    streamFrames: stream.nb_frames ? Number(stream.nb_frames) : null,
    decodedFrames: stream.nb_read_frames ? Number(stream.nb_read_frames) : null,
    audioStreams: (parsed.streams ?? []).filter((entry) => entry.codec_type === 'audio').length,
  };
}

function validateDecode(videoPath) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-i', videoPath, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  const stderr = (result.stderr ?? '').trim();
  const problems = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  // An empty decode log is the clean case; any error line is a failure.
  const ok = result.status === 0 && problems.length === 0;
  return {
    ok,
    exitCode: result.status,
    errors: problems.slice(0, 5),
  };
}

/** Representative stills plus a 3x2 contact sheet; returns paths relative to root. */
function renderReviewImages(videoPath, probe, prefix, options = {}) {
  const duration = Math.max(probe.durationSeconds, 0.2);
  const frames = [];
  const fractions = [0.1, 0.5, 0.9];
  const markerSeconds = Array.isArray(options.markers) ? options.markers : [];
  fractions.forEach((fraction, index) => {
    const timestamp = Math.min(duration - 0.05, Math.max(0, duration * fraction));
    const output = join(prefix, `frame-${String(index + 1).padStart(2, '0')}.jpg`);
    runFfmpeg([
      '-ss',
      timestamp.toFixed(3),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      output,
    ]);
    frames.push(rel(output));
  });
  markerSeconds.forEach((marker, index) => {
    const timestamp = Math.min(duration - 0.05, Math.max(0.05, marker));
    const output = join(prefix, `frame-event-${String(index + 1).padStart(2, '0')}.jpg`);
    runFfmpeg([
      '-ss',
      timestamp.toFixed(3),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      output,
    ]);
    frames.push(rel(output));
  });
  const portrait = probe.height > probe.width;
  const scale = portrait ? 'scale=270:480:flags=lanczos' : 'scale=480:270:flags=lanczos';
  const fps = Math.min(30, Math.max(0.5, 6 / duration));
  const contactSheet = join(prefix, 'contact-sheet.jpg');
  runFfmpeg([
    '-i',
    videoPath,
    '-vf',
    `fps=${fps.toFixed(3)},${scale},tile=3x2`,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    contactSheet,
  ]);
  return { frames, contactSheet: rel(contactSheet) };
}

function sampleRss(start, action) {
  const baseline = process.memoryUsage().rss;
  let peak = baseline;
  const timer = setInterval(() => {
    const rss = process.memoryUsage().rss;
    if (rss > peak) peak = rss;
  }, 25);
  return Promise.resolve()
    .then(action)
    .then((result) => {
      clearInterval(timer);
      const after = process.memoryUsage().rss;
      return {
        result,
        wallMs: Date.now() - start,
        baselineMb: Math.round((baseline / (1024 * 1024)) * 10) / 10,
        peakMb: Math.round((Math.max(peak, after) / (1024 * 1024)) * 10) / 10,
      };
    })
    .catch((error) => {
      clearInterval(timer);
      throw error;
    });
}

const fixtureServer = createServer(fixtureHandler);
const fixturePort = await new Promise((resolveListen, rejectListen) => {
  fixtureServer.once('error', rejectListen);
  fixtureServer.listen(0, '127.0.0.1', () => resolveListen(fixtureServer.address().port));
});
const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;
const closeFixture = () =>
  new Promise((resolveClose) => {
    fixtureServer.close(() => resolveClose());
    fixtureServer.closeAllConnections?.();
  });

// A fresh capability cache gives deterministic provenance for the lab.
const capabilityDir = join(outDir, 'capability-cache');
rmSync(capabilityDir, { recursive: true, force: true });
mkdirSync(capabilityDir, { recursive: true });
process.env.JOURNEY_CAPABILITY_CACHE_DIR = capabilityDir;

function buildProject(entry) {
  const workload = WORKLOADS[entry.id];
  const pagePath = workload.path ?? '';
  const url = `${fixtureOrigin}/velocity-apps/${workload.fixture}/${pagePath}`;
  const presentation = {
    width: entry.presentationSettings.width,
    height: entry.presentationSettings.height,
    fps: entry.presentationSettings.fps,
    theme: entry.presentationSettings.theme,
    motion: entry.presentationSettings.motion,
  };
  const steps = [
    { id: 'step-001', action: 'navigate', url },
    ...workload.steps.map((step, index) => ({
      id: `step-${String(index + 2).padStart(3, '0')}`,
      ...step,
    })),
    {
      id: `step-${String(workload.steps.length + 2).padStart(3, '0')}`,
      action: 'wait',
      durationMs: 400,
    },
  ];
  return {
    schemaVersion: 1,
    name: `Quality lab: ${entry.id}`,
    target: { url },
    presentation,
    steps,
  };
}

const report = {
  schemaVersion: 1,
  kind: 'quality-lab-rendered-qualification',
  generatedAt: new Date().toISOString(),
  commit: gitCommit(),
  environment: {
    platform: process.platform,
    node: process.version,
    ffmpeg: toolVersion('ffmpeg', '-version'),
    ffprobe: toolVersion('ffprobe', '-version'),
    browser: 'chromium (Playwright, headless)',
    host: 'local development machine (see docs/engineering/project-velocity-benchmarks.md)',
  },
  corpus: 'tests/fixtures/quality-lab/corpus.json',
  cases: [],
  recordOnceProduceMany: null,
  limits: [
    'All ten cases are local synthetic fixtures; no third-party application was recorded in this run.',
    'Each case records fixed workload steps with explicit assertions; this measures capture, composition and presentation quality, not automatic planning quality.',
    'Contact sheets and stills are saved evidence. Visual findings are attached only from a written review file; unreviewed cases stay marked not-yet-reviewed.',
    'A visual review is attached only with --attach-review-only. Re-rendering never carries an older review forward; new renders start unreviewed.',
    'A subset run (--only) writes qualification-partial.json and .md and never modifies the full report.',
    'Portrait variant output uses the existing 1080x1920 stage: the 16:9 capture is letterboxed, not intelligently reframed. Dense desktop UI is not reflowed.',
    'In-process Node RSS is sampled every 25 ms for variant exports; it is not process-tree memory (FFmpeg included).',
    'Timings are single runs on one host with one workload each; they are not performance claims.',
  ],
};

const startIndex = cases.map((entry) => entry.id);
console.log(`quality lab: ${cases.length} case(s) at ${fixtureOrigin}`);

for (const entry of cases) {
  const workload = WORKLOADS[entry.id];
  const caseDir = join(mediaDir, entry.id);
  rmSync(caseDir, { recursive: true, force: true });
  mkdirSync(caseDir, { recursive: true });
  const result = {
    id: entry.id,
    category: entry.category,
    fixtureId: entry.fixtureId,
    objective: entry.objective,
    expectedOutcomes: entry.expectedOutcomes ?? [],
    presentationSettings: entry.presentationSettings,
    knownLimitations: entry.knownLimitations ?? [],
    status: 'started',
    visualInspection: 'not-yet-reviewed',
    landscape: null,
    portrait: null,
  };
  try {
    const project = buildProject(entry);
    mkdirSync(join(caseDir, 'project'), { recursive: true });
    writeFileSync(
      join(caseDir, 'project', 'demo.journey.json'),
      `${JSON.stringify(project, null, 2)}\n`,
    );
    const recordStart = Date.now();
    const recorded = await recordProject(project, {
      outputDir: join(runsDir, entry.id),
      theme: entry.presentationSettings.theme,
      pace: 'normal',
      skipExport: true,
    });
    const recordWallMs = Date.now() - recordStart;
    const manifestPath = join(recorded.runDir, 'run.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    result.capture = {
      wallMs: recordWallMs,
      captureDurationMs: manifest.captureDurationMs ?? null,
      frames: manifest.frames,
      browserEngine: manifest.browserEngine ?? recorded.browserEngine ?? null,
      capabilityProbe: recorded.browserEngineProbe ?? null,
      recoveries: recorded.recoveries.map(
        (recovery) => recovery.reason ?? recovery.kind ?? 'recovered',
      ),
      assertions: workload.steps.filter((step) => step.action === 'assert').length,
      run: rel(recorded.runDir),
    };
    if (manifest.status !== 'captured' || !(manifest.frames > 0)) {
      throw new Error(
        `recording did not capture frames (status ${manifest.status}, frames ${manifest.frames})`,
      );
    }

    const videoPath = join(caseDir, 'landscape.mp4');
    let composeStats = null;
    const exportStart = Date.now();
    await exportRun(recorded.runDir, {
      outputPath: videoPath,
      format: 'mp4',
      quality: 'balanced',
      theme: entry.presentationSettings.theme,
      pace: 'normal',
      cache: false,
      workers: 1,
      onStats: (stats) => {
        composeStats = stats;
      },
    });
    const exportWallMs = Date.now() - exportStart;
    const probe = probeVideo(videoPath);
    const decodeValidation = validateDecode(videoPath);
    const timeline = JSON.parse(readFileSync(join(recorded.runDir, 'timeline.json'), 'utf8'));
    const markers = (timeline.events ?? [])
      .filter((event) => event.type === 'click' || event.type === 'navigate')
      .map((event) => event.tMs / 1_000 + 0.35);
    const images = renderReviewImages(videoPath, probe, caseDir, { markers });
    const expectedLandscape = entry.presentationSettings;
    const dimensionsMatch =
      probe.width === expectedLandscape.width && probe.height === expectedLandscape.height;
    result.landscape = {
      video: rel(videoPath),
      bytes: statSync(videoPath).size,
      exportWallMs,
      compose: composeStats,
      ffprobe: probe,
      decodeValidation,
      frames: images.frames,
      contactSheet: images.contactSheet,
      dimensionsMatch,
    };
    if (!decodeValidation.ok || !dimensionsMatch || probe.audioStreams !== 0) {
      throw new Error(
        `media validation failed: decode=${decodeValidation.ok} dimensions=${probe.width}x${probe.height} expected=${expectedLandscape.width}x${expectedLandscape.height} audioStreams=${probe.audioStreams}`,
      );
    }
    result.status = 'recorded-exported';
    console.log(
      `case ${entry.id}: ${manifest.frames} frames, ${probe.width}x${probe.height}, ${probe.durationSeconds}s, ${probe.decodedFrames} decoded, capture ${recordWallMs} ms, export ${exportWallMs} ms`,
    );
  } catch (error) {
    result.status = 'failed';
    result.error = error instanceof Error ? error.message : String(error);
    console.log(`case ${entry.id}: FAILED — ${result.error}`);
  }
  report.cases.push(result);
}

// Record once, produce many: one dashboard capture through every variant.
const dashboard = report.cases.find(
  (entry) => entry.id === 'dashboard-operations' && entry.status === 'recorded-exported',
);
if (dashboard) {
  const sourceRun = join(root, entryPath(dashboard.capture.run));
  const entry = corpusCases.find((item) => item.id === 'dashboard-operations');
  const project = buildProject(entry);
  const variantsOut = [];
  for (const variantId of [
    'clean-technical',
    'cinematic-showcase',
    'release-fast',
    'documentation-tutorial',
    'minimal-capture',
    'portrait-social',
  ]) {
    const variantDir = join(variantsDir, variantId);
    mkdirSync(variantDir, { recursive: true });
    const resolved = resolvePresentationVariant({
      variant: variantId,
      presentation: project.presentation,
    });
    const outputPath = join(variantDir, `${variantId}.mp4`);
    let composeStats = null;
    const started = Date.now();
    const measured = await sampleRss(started, () =>
      exportRun(sourceRun, {
        ...resolved.exportOptions,
        outputPath,
        cache: false,
        workers: 1,
        onStats: (stats) => {
          composeStats = stats;
        },
      }),
    );
    const probe = probeVideo(outputPath);
    const decodeValidation = validateDecode(outputPath);
    const images = renderReviewImages(outputPath, probe, variantDir);
    variantsOut.push({
      variantId,
      format: resolved.exportOptions.format,
      quality: resolved.exportOptions.quality,
      theme: resolved.exportOptions.theme,
      fps: resolved.exportOptions.fps,
      pace: resolved.exportOptions.pace,
      stage: resolved.exportOptions.stage,
      wallMs: measured.wallMs,
      bytes: statSync(outputPath).size,
      nodeRssBaselineMB: measured.baselineMb,
      nodeRssPeakMB: measured.peakMb,
      compose: composeStats,
      ffprobe: probe,
      decodeValidation,
      frames: images.frames,
      contactSheet: rel(images.contactSheet),
      output: rel(outputPath),
      recaptureRequired: false,
      direction: resolved.direction,
    });
    console.log(
      `variant ${variantId}: ${probe.width}x${probe.height} ${probe.codec}, ${measured.wallMs} ms, ${statSync(outputPath).size} bytes, reused ${composeStats?.framesReused ?? '?'} frames`,
    );
  }
  report.recordOnceProduceMany = {
    caseId: 'dashboard-operations',
    sourceRun: dashboard.capture.run,
    recaptureRequired: false,
    outputs: variantsOut,
  };
  // Also export the portrait stage for the corpus portrait case's fixture is
  // already 1080x1920; here the landscape capture shows the letterbox limit.
} else if (!only.length || only.includes('dashboard-operations')) {
  console.log('record-once-produce-many skipped: dashboard case did not complete');
}

// Portrait case qualification for landscape captures of the portrait preset.
const portraitCase = report.cases.find((entry) => entry.id === 'portrait-social-clip');
if (portraitCase && portraitCase.status === 'recorded-exported') {
  const portraitDir = join(mediaDir, 'portrait-social-clip');
  const portraitVideo = join(portraitDir, 'portrait-1080x1920.mp4');
  const sourceRun = join(root, entryPath(portraitCase.capture.run));
  const resolved = resolvePresentationVariant({ variant: 'portrait-social' });
  await exportRun(sourceRun, {
    ...resolved.exportOptions,
    outputPath: portraitVideo,
    cache: false,
    workers: 1,
  });
  const probe = probeVideo(portraitVideo);
  const decodeValidation = validateDecode(portraitVideo);
  const images = renderReviewImages(portraitVideo, probe, portraitDir);
  portraitCase.portrait = {
    variant: 'portrait-social',
    video: rel(portraitVideo),
    bytes: statSync(portraitVideo).size,
    ffprobe: probe,
    decodeValidation,
    frames: images.frames,
    contactSheet: images.contactSheet,
    dimensionsMatch: probe.width === 1080 && probe.height === 1920,
    note: 'The recorded stage is 1080x1920; the 1920x1080 application viewport is letterboxed inside it, not reflowed or reframed.',
  };
  console.log(
    `portrait export: ${probe.width}x${probe.height} ${probe.codec}, ${probe.durationSeconds}s, decode ${decodeValidation.ok}`,
  );
}

await closeFixture();

const passed = report.cases.filter((entry) => entry.status === 'recorded-exported').length;
const failed = report.cases.filter((entry) => entry.status === 'failed');
report.summary = {
  cases: report.cases.length,
  recordedExported: passed,
  failed: failed.length,
  visuallyReviewed: 0,
  // A decoded portrait export is not a qualified presentation: this becomes
  // true only after a visual review with a passing verdict is attached.
  portraitCaseQualified: isPortraitCaseQualified(report),
  recordOnceVariants: report.recordOnceProduceMany?.outputs.length ?? 0,
  casesRun: startIndex,
  note: 'Status recorded-exported means real Chromium recording, composed MP4, FFmpeg full-decode validation, ffprobe metadata, stills and a contact sheet exist. It does not mean the film was visually approved.',
};

// Never carry an older visual review forward onto new renders. Reviews are
// attached only explicitly with --attach-review-only after the new media has
// been inspected.
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
writeMarkdown(report);
console.log(
  `\nquality lab: ${passed}/${report.cases.length} recorded and exported, ${failed.length} failed -> ${reportPath}`,
);
if (failed.length > 0) process.exit(1);

function entryPath(relativePath) {
  return relativePath.split('/').join(sep);
}

function isPortraitCaseQualified(currentReport) {
  const portraitEntry = currentReport.cases?.find((entry) => entry.id === 'portrait-social-clip');
  const verdict = portraitEntry?.visualReview?.verdict;
  return typeof verdict === 'string' && /^pass\b/i.test(verdict);
}
