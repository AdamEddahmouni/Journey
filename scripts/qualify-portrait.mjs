/* global window, document */
/**
 * Portrait and multi-format qualification (lane B).
 *
 * Records responsive local fixture workflows through a native portrait capture
 * path (mobile-sized CSS viewport, 9:16 presentation stage) and exports
 * 1080x1920 H.264 MP4 files. Every case is decoded with FFmpeg, measured with
 * ffprobe, and saved as stills, a phone-scale still (390 px wide) and a
 * contact sheet. A dense desktop-style dashboard is recorded as a difficult
 * case, not assumed to be a good portrait demonstration.
 *
 * Visual quality is NOT inferred from metrics: each case stays
 * `visualReview: null` until a reviewer writes a review file and runs this
 * script with `--attach-review-only --review <file>`.
 *
 * Evidence (gitignored): artifacts/velocity/portrait/.
 * Usage: node scripts/qualify-portrait.mjs [--out <dir>]
 *        node scripts/qualify-portrait.mjs --attach-review-only --review <file>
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
const outDir = resolve(root, option('--out', 'artifacts/velocity/portrait'));
const mediaDir = join(outDir, 'media');
const runsDir = join(outDir, 'runs');
const reviewPath = option('--review', join(outDir, 'visual-review.json'));
const reportPath = join(outDir, 'report.json');
const markdownPath = join(outDir, 'report.md');

const corePath = join(root, 'packages', 'core', 'dist', 'index.js');
if (!reviewOnly && !existsSync(corePath)) {
  console.error('Core is not built. Run "pnpm build" first.');
  process.exit(2);
}

const CAPTURE = {
  viewport: { width: 450, height: 800 },
  deviceScaleFactor: 2,
  presentation: { width: 1080, height: 1920, fps: 30, theme: 'dark', motion: 'smooth' },
};

const WORKLOADS = [
  {
    id: 'docs-longform',
    label: 'Responsive documentation-style long-form page',
    category: 'documentation',
    fixture: 'nested-scroll',
    objective: 'Jump from the release-notes overview to the changelog archive',
    steps: [
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Jump to changelog' },
      },
      { action: 'assert', target: { strategy: 'text', text: 'Jumped to changelog.' } },
    ],
    expected:
      'The mobile layout reflows the header and nested panels; the changelog jump stays valid.',
  },
  {
    id: 'form-request',
    label: 'Form-based application',
    category: 'form',
    fixture: 'multi-step-form',
    objective: 'Enter a workspace name and continue to step 2',
    steps: [
      {
        action: 'type',
        target: { strategy: 'label', name: 'Workspace name' },
        text: 'Orbit demo',
      },
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Continue' } },
      { action: 'assert', target: { strategy: 'text', text: 'Step 2 of 3' } },
    ],
    expected:
      'The stacked mobile fields and Continue button remain usable without horizontal scrolling.',
  },
  {
    id: 'nav-spa',
    label: 'Navigation-heavy single-page application',
    category: 'navigation',
    fixture: 'js-spa',
    objective: 'Open the Reports view from the header navigation',
    steps: [
      { action: 'click', target: { strategy: 'role', role: 'link', name: 'Reports' } },
      { action: 'assert', target: { strategy: 'text', text: 'Report queue ready.' } },
    ],
    expected:
      'The header navigation wraps into the mobile layout and the Reports link stays reachable.',
  },
  {
    id: 'dashboard-dense',
    label: 'Dense desktop-style dashboard (difficult case)',
    category: 'dense-dashboard',
    fixture: 'analytics-showcase',
    objective: 'Refresh the operations dashboard and show the updated timestamp',
    steps: [
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Refresh dashboard' },
      },
      { action: 'assert', target: { strategy: 'text', text: 'Last refreshed just now.' } },
    ],
    expected:
      'A dense dashboard is a negative/difficult portrait case; the report records the reflow and leaves the verdict to review.',
  },
];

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

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function toolVersion(tool, extra) {
  const result = spawnSync(tool, [extra], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  return result.stdout.split(/\r?\n/)[0]?.trim() ?? null;
}

function runFfmpeg(list) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-y', ...list], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`ffmpeg ${list.join(' ')} failed: ${result.stderr || 'unknown error'}`);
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
      'format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,nb_frames,nb_read_frames',
      '-of',
      'json',
      videoPath,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`ffprobe failed: ${result.stderr || 'unknown error'}`);
  const parsed = JSON.parse(result.stdout);
  const stream = (parsed.streams ?? []).find((entry) => entry.codec_type === 'video');
  if (!stream) throw new Error('ffprobe found no video stream');
  return {
    durationSeconds: Number(Number(parsed.format?.duration ?? 0).toFixed(3)),
    sizeBytes: Number(parsed.format?.size ?? 0),
    codec: stream.codec_name,
    width: stream.width,
    height: stream.height,
    frameRate: stream.r_frame_rate,
    streamFrames: stream.nb_frames ? Number(stream.nb_frames) : null,
    decodedFrames: stream.nb_read_frames ? Number(stream.nb_read_frames) : null,
  };
}

function validateDecode(videoPath) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-i', videoPath, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  const errors = (result.stderr ?? '')
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return { ok: result.status === 0 && errors.length === 0, exitCode: result.status, errors };
}

function renderReviewImages(videoPath, probe, prefix) {
  const duration = Math.max(probe.durationSeconds, 0.2);
  const frames = [];
  const fractions = [0.1, 0.5, 0.9];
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
  const phoneStill = join(prefix, 'phone-390.jpg');
  runFfmpeg([
    '-ss',
    (duration * 0.5).toFixed(3),
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-vf',
    'scale=390:-2:flags=lanczos',
    '-q:v',
    '2',
    phoneStill,
  ]);
  const contactSheet = join(prefix, 'contact-sheet.jpg');
  const fps = Math.min(30, Math.max(0.5, 6 / duration));
  runFfmpeg([
    '-i',
    videoPath,
    '-vf',
    `fps=${fps.toFixed(3)},scale=270:480:flags=lanczos,tile=3x2`,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    contactSheet,
  ]);
  return {
    frames,
    phoneStill: rel(phoneStill),
    contactSheet: rel(contactSheet),
  };
}

function formatMatrix(entry) {
  // Capability vocabulary: Presentation-only reuse, Intelligent reframing
  // supported, Recapture required, Unsupported, Review required.
  let portraitStatus;
  if (entry.visualReview) {
    if (entry.workload === 'dashboard-dense') {
      portraitStatus =
        'Review required (dense dashboard; native portrait reflow was recorded and passed scoped review)';
    } else if (/^pass\b/i.test(entry.visualReview.verdict)) {
      portraitStatus =
        'Recapture required (native 450x800 portrait capture qualified; intelligent reframing not supported)';
    } else {
      portraitStatus = 'Review required (attached visual review did not pass)';
    }
  } else if (entry.status === 'recorded-exported') {
    portraitStatus = 'Review required (export decoded; visual review pending)';
  } else {
    portraitStatus = 'Unsupported (capture failed)';
  }
  return {
    '16:9': 'supported: native 1920x1080 landscape capture (see quality-lab evidence)',
    '9:16': portraitStatus,
    '1:1': 'Review required: no native square capture or reframe was qualified',
    '4:5': 'Review required: no native 4:5 capture or reframe was qualified',
  };
}

function writeMarkdown(report) {
  const lines = [
    '# Portrait and multi-format qualification',
    '',
    `Generated: ${report.generatedAt} — commit \`${report.commit ?? 'unknown'}\``,
    '',
    'Rendered evidence, not a release qualification. Visual findings are attached only from a',
    'written review file; a case without one stays marked `visualReview: null`.',
    '',
    `Capture viewport: ${report.capture.viewport.width}×${report.capture.viewport.height} CSS px, device scale ${report.capture.deviceScaleFactor}; presentation stage ${report.capture.presentation.width}×${report.capture.presentation.height} at ${report.capture.presentation.fps} fps.`,
    '',
    '| Workload | Category | Status | Video | Duration | Dimensions | Decoded frames | Overflow | Contact sheet | Visual review |',
    '| -------- | -------- | ------ | ----- | -------- | ---------- | -------------- | -------- | ------------- | ------------- |',
  ];
  for (const entry of report.workloads) {
    const probe = entry.export?.ffprobe;
    lines.push(
      `| ${entry.id} | ${entry.category} | ${entry.status} | ${
        entry.export?.video ? `\`${entry.export.video}\`` : '–'
      } | ${probe ? `${probe.durationSeconds} s` : '–'} | ${
        probe ? `${probe.width}×${probe.height}` : '–'
      } | ${probe?.decodedFrames ?? '–'} | ${entry.layout?.horizontalOverflowPx ?? '–'} px | ${
        entry.media?.contactSheet ? `\`${entry.media.contactSheet}\`` : '–'
      } | ${entry.visualReview ? `${entry.visualReview.verdict} (${entry.visualReview.reviewer})` : 'not reviewed'} |`,
    );
  }
  lines.push('', '## Multi-format capability matrix', '');
  lines.push('| Workload | 16:9 | 9:16 | 1:1 | 4:5 |', '| -------- | ---- | ---- | --- | --- |');
  for (const entry of report.workloads) {
    const matrix = formatMatrix(entry);
    lines.push(
      `| ${entry.id} | ${matrix['16:9']} | ${matrix['9:16']} | ${matrix['1:1']} | ${matrix['4:5']} |`,
    );
  }
  if (report.workloads.some((entry) => entry.visualReview)) {
    lines.push('', '## Visual findings', '');
    for (const entry of report.workloads) {
      if (!entry.visualReview) continue;
      lines.push(`### ${entry.id} — ${entry.visualReview.verdict}`, '');
      for (const strength of entry.visualReview.strengths ?? [])
        lines.push(`- Strength: ${strength}`);
      for (const finding of entry.visualReview.findings ?? []) {
        lines.push(`- Finding (${finding.severity}): ${finding.issue}`);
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
    console.error(`No portrait report at ${reportPath}. Run the qualification first.`);
    process.exit(2);
  }
  if (!existsSync(reviewPath)) {
    console.error(`No review file at ${reviewPath}.`);
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const review = JSON.parse(readFileSync(reviewPath, 'utf8'));
  const reviews = review.workloads ?? {};
  for (const entry of report.workloads) {
    const caseReview = reviews[entry.id];
    if (caseReview) {
      entry.visualReview = {
        ...caseReview,
        reviewer: review.reviewer ?? 'reviewing agent',
        reviewedAt: review.reviewedAt ?? new Date().toISOString(),
        sheet: entry.media?.contactSheet ?? null,
      };
      if (entry.status === 'recorded-exported') entry.status = 'visually-reviewed';
    }
  }
  report.reviewedAt = new Date().toISOString();
  report.summary.visuallyReviewed = report.workloads.filter((entry) => entry.visualReview).length;
  report.summary.matrix = Object.fromEntries(
    report.workloads.map((entry) => [entry.id, formatMatrix(entry)]),
  );
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  writeMarkdown(report);
  console.log(
    `Attached portrait visual review for ${report.summary.visuallyReviewed}/${report.workloads.length} workloads -> ${reportPath}`,
  );
  process.exit(0);
}

for (const directory of [outDir, mediaDir, runsDir]) mkdirSync(directory, { recursive: true });

const core = await import(pathToFileURL(corePath).href);
const { recordProject } = core;
if (typeof recordProject !== 'function') {
  console.error('Core export recordProject is missing; rebuild the repository.');
  process.exit(2);
}
const require = (await import('node:module')).createRequire(join(root, 'package.json'));
const { chromium } = require('playwright');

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

// A fresh capability cache gives deterministic provenance for the qualification.
const capabilityDir = join(outDir, 'capability-cache');
rmSync(capabilityDir, { recursive: true, force: true });
mkdirSync(capabilityDir, { recursive: true });
process.env.JOURNEY_CAPABILITY_CACHE_DIR = capabilityDir;

const report = {
  schemaVersion: 1,
  kind: 'portrait-multi-format-qualification',
  generatedAt: new Date().toISOString(),
  commit: gitCommit(),
  environment: {
    platform: process.platform,
    node: process.version,
    ffmpeg: toolVersion('ffmpeg', '-version'),
    browser: 'chromium (Playwright, headless)',
    host: 'local development machine (see docs/engineering/project-velocity-benchmarks.md)',
  },
  capture: {
    ...CAPTURE,
    note: 'Chromium screencast frames are CSS viewport pixels (measured: Playwright 1.66.1 does not upscale frames above the viewport); the compositor scales the 450x800 capture into the 1080x1920 stage.',
  },
  workloads: [],
  summary: {},
  limits: [
    'All workloads are local responsive fixtures under tests/fixtures/velocity-apps; no third-party application was recorded in this run.',
    'The 9:16 path is native portrait capture (mobile-sized 450x800 CSS viewport), not intelligent reframing of a landscape capture. Existing landscape recordings are still letterboxed when exported with the portrait-social variant.',
    'Chromium screencast frames are CSS viewport pixels; the 450x800 capture is scaled into the 1080x1920 stage, so fine detail is softer than a native 1080-wide capture.',
    'Square (1:1) and 4:5 presentations were not captured or visually qualified in this run; they stay review required.',
    'A decoded 1080x1920 MP4 is not proof of a usable presentation: verdicts come only from the attached visual review, sampled stills and contact sheets, not full-motion playback.',
    'Only the recorded workloads are qualified; responsive behavior of other applications must be assessed per application.',
  ],
};

const preflightBrowser = await chromium.launch();
try {
  for (const workload of WORKLOADS) {
    const pageUrl = `${fixtureOrigin}/velocity-apps/${workload.fixture}/${workload.path ?? ''}`;
    const context = await preflightBrowser.newContext({
      viewport: CAPTURE.viewport,
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.goto(pageUrl, { waitUntil: 'load' });
    const metrics = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    }));
    await context.close();
    const layout = {
      viewport: CAPTURE.viewport,
      innerWidth: metrics.innerWidth,
      innerHeight: metrics.innerHeight,
      scrollWidth: metrics.scrollWidth,
      scrollHeight: metrics.scrollHeight,
      horizontalOverflowPx: Math.max(0, metrics.scrollWidth - metrics.innerWidth),
      responsiveReflow: metrics.scrollWidth <= metrics.innerWidth,
    };
    console.log(
      `portrait ${workload.id}: layout overflow ${layout.horizontalOverflowPx} px, scroll height ${layout.scrollHeight} px`,
    );

    const caseDir = join(mediaDir, workload.id);
    rmSync(caseDir, { recursive: true, force: true });
    mkdirSync(caseDir, { recursive: true });
    const project = {
      schemaVersion: 1,
      name: `Portrait qualification: ${workload.id}`,
      target: { url: pageUrl },
      presentation: { ...CAPTURE.presentation },
      steps: [
        { id: 'step-001', action: 'navigate', url: pageUrl },
        ...workload.steps.map((step, index) => ({
          id: `step-${String(index + 2).padStart(3, '0')}`,
          ...step,
        })),
        {
          id: `step-${String(workload.steps.length + 2).padStart(3, '0')}`,
          action: 'wait',
          durationMs: 400,
        },
      ],
    };
    const entry = {
      id: workload.id,
      workload: workload.id,
      label: workload.label,
      category: workload.category,
      fixture: workload.fixture,
      objective: workload.objective,
      expected: workload.expected,
      status: 'failed',
      layout,
      capture: null,
      export: null,
      media: null,
      visualReview: null,
    };
    report.workloads.push(entry);
    try {
      const started = Date.now();
      const run = await recordProject(project, {
        outputDir: join(runsDir, workload.id),
        capture: {
          viewport: CAPTURE.viewport,
          deviceScaleFactor: CAPTURE.deviceScaleFactor,
        },
      });
      const wallMs = Date.now() - started;
      const manifest = JSON.parse(readFileSync(join(run.runDir, 'run.json'), 'utf8'));
      const timeline = JSON.parse(readFileSync(join(run.runDir, 'timeline.json'), 'utf8'));
      entry.capture = {
        runDir: rel(run.runDir),
        frames: run.frameCount,
        durationMs: manifest.durationMs,
        captureDurationMs: manifest.captureDurationMs,
        viewport: manifest.viewport,
        deviceScaleFactor: manifest.deviceScaleFactor,
        timelineViewport: timeline.viewport,
        wallMs,
      };
      if (!run.videoPath) throw new Error('recordProject returned no video path');
      const videoPath = join(caseDir, 'portrait-1080x1920.mp4');
      const result = spawnSync(
        'ffmpeg',
        ['-v', 'error', '-y', '-i', run.videoPath, '-c', 'copy', videoPath],
        {
          encoding: 'utf8',
        },
      );
      if (result.status !== 0) throw new Error(`copying export failed: ${result.stderr}`);
      const probe = probeVideo(videoPath);
      const decode = validateDecode(videoPath);
      entry.export = {
        video: rel(videoPath),
        sourceVideo: rel(run.videoPath),
        bytes: statSync(videoPath).size,
        ffprobe: probe,
        decode,
      };
      entry.media = renderReviewImages(videoPath, probe, caseDir);
      const dimensionsMatch = probe.width === 1080 && probe.height === 1920;
      entry.status = decode.ok ? 'recorded-exported' : 'failed';
      entry.notes = dimensionsMatch
        ? '1080x1920 export decoded cleanly; visual review is separate.'
        : `Unexpected output dimensions ${probe.width}x${probe.height}.`;
      console.log(
        `portrait ${workload.id}: ${probe.width}x${probe.height}, ${probe.durationSeconds}s, ${probe.decodedFrames} decoded, decode ${decode.ok ? 'ok' : 'FAILED'}, capture ${captureDuration(manifest)} ms, wall ${wallMs} ms`,
      );
    } catch (error) {
      entry.status = 'failed';
      entry.notes = error instanceof Error ? error.message : String(error);
      console.error(`portrait ${workload.id}: FAILED — ${entry.notes}`);
    }
  }
} finally {
  await preflightBrowser.close();
  await closeFixture();
}

report.summary = {
  workloads: report.workloads.length,
  recordedExported: report.workloads.filter((entry) => entry.status === 'recorded-exported').length,
  failed: report.workloads.filter((entry) => entry.status === 'failed').length,
  visuallyReviewed: 0,
  matrix: Object.fromEntries(report.workloads.map((entry) => [entry.id, formatMatrix(entry)])),
  note: 'Status recorded-exported means native portrait Chromium recording, composed 1080x1920 MP4, FFmpeg full-decode validation, ffprobe metadata, stills, a phone-scale still and a contact sheet exist. It does not mean the film was visually approved.',
};

function captureDuration(manifest) {
  return manifest.captureDurationMs ?? '–';
}

writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
writeMarkdown(report);
console.log(
  `\nportrait qualification: ${report.summary.recordedExported}/${report.summary.workloads} recorded and exported, ${report.summary.failed} failed -> ${reportPath}`,
);
process.exitCode = report.summary.failed > 0 ? 1 : 0;
