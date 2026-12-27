/**
 * Real open-source application qualification (workstream 6).
 *
 * This pass qualifies Grafana OSS 11.5.2, self-hosted in Docker with a
 * provisioned dashboard and test-data datasource. The runner:
 *   1. reuses or starts the seeded container on 127.0.0.1:3301,
 *   2. runs real Journey discovery and planning against the live app,
 *   3. records two objectives with Journey's real Chromium recorder,
 *   4. exports landscape 16:9 and portrait 9:16 presentations,
 *   5. validates decode and metadata with FFmpeg/ffprobe, and saves stills
 *      and contact sheets for visual review,
 *   6. also records the automatically planned project and reports the
 *      planner's discovery-based outcome check (verified, unverified or
 *      blocked), never inferring success from completed actions alone.
 *
 * Only Grafana is qualified in this pass; scripts/real-apps/nodered/ is an
 * empty placeholder for a later app. Do not claim three apps are qualified.
 *
 * Usage: node scripts/qualify-real-apps.mjs [--keep-running] [--skip-plan]
 *        [--grafana-url <loopback URL>]
 * Evidence: artifacts/velocity/real-apps/<timestamp>/ (gitignored).
 * Requires `pnpm build` first. When Docker is unavailable, start Grafana OSS
 * separately (provisioning files are under scripts/real-apps/grafana) and
 * pass --grafana-url or JOURNEY_QUALIFY_GRAFANA_URL; the script then skips
 * container start/stop and qualifies the running loopback instance.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const keepRunning = args.includes('--keep-running');
const skipPlan = args.includes('--skip-plan');
const grafanaUrlIndex = args.indexOf('--grafana-url');
const grafanaUrlArg = grafanaUrlIndex >= 0 ? args[grafanaUrlIndex + 1] : undefined;
if (grafanaUrlIndex >= 0 && !grafanaUrlArg) {
  throw new Error('--grafana-url requires a loopback URL, for example http://127.0.0.1:3301');
}
const rawGrafanaUrl = grafanaUrlArg ?? process.env.JOURNEY_QUALIFY_GRAFANA_URL;
let externalGrafanaUrl = null;
if (rawGrafanaUrl) {
  const parsed = new URL(rawGrafanaUrl);
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname)) {
    throw new Error('--grafana-url must use a loopback host (127.0.0.1, localhost or ::1)');
  }
  externalGrafanaUrl = parsed.origin;
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(root, 'artifacts', 'velocity', 'real-apps', stamp);
mkdirSync(outDir, { recursive: true });

const GRAFANA = {
  id: 'grafana',
  name: 'Grafana OSS',
  version: '11.5.2',
  license: 'AGPL-3.0',
  image: 'grafana/grafana-oss:11.5.2',
  container: 'journey-qual-grafana',
  origin: externalGrafanaUrl ?? 'http://127.0.0.1:3301',
  external: Boolean(externalGrafanaUrl),
  seed: 'scripts/real-apps/grafana: provisioned test-data datasource and an 7-panel Operations overview dashboard (stat, timeseries, table)',
};
const provisioningDir = join(root, 'scripts', 'real-apps', 'grafana', 'provisioning');
const dashboardsDir = join(root, 'scripts', 'real-apps', 'grafana', 'dashboards');
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');

const core = await import(pathToFileURL(join(root, 'packages', 'core', 'dist', 'index.js')).href);
const { recordProject, exportRun, resolvePresentationVariant } = core;

const toPosix = (value) => value.split('\\').join('/');
const rel = (path) =>
  toPosix(
    resolve(path)
      .slice(root.length)
      .replace(/^[\\/]/, ''),
  );

function docker(dockerArgs, timeout = 120_000) {
  return spawnSync('docker', dockerArgs, { encoding: 'utf8', timeout });
}

function ensureGrafana() {
  if (GRAFANA.external) {
    return { reused: true, startCommand: null, external: true };
  }
  const running = docker(['inspect', '-f', '{{.State.Running}}', GRAFANA.container], 15_000);
  if (running.status === 0 && running.stdout.trim() === 'true') {
    return { reused: true, startCommand: null };
  }
  docker(['rm', '-f', GRAFANA.container], 30_000);
  const runArgs = [
    'run',
    '-d',
    '--name',
    GRAFANA.container,
    '-p',
    '127.0.0.1:3301:3000',
    '-e',
    'GF_AUTH_ANONYMOUS_ENABLED=true',
    '-e',
    'GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer',
    '-e',
    'GF_ANALYTICS_REPORTING_ENABLED=false',
    '-e',
    'GF_ANALYTICS_CHECK_FOR_UPDATES=false',
    '-e',
    'GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false',
    '-e',
    'GF_LOG_LEVEL=warn',
    '-e',
    'GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH=/var/lib/grafana/dashboards/operations-overview.json',
    '-v',
    `${toPosix(provisioningDir)}:/etc/grafana/provisioning:ro`,
    '-v',
    `${toPosix(dashboardsDir)}:/var/lib/grafana/dashboards:ro`,
    GRAFANA.image,
  ];
  const started = docker(runArgs, 180_000);
  if (started.status !== 0) {
    throw new Error(`could not start Grafana container: ${started.stderr || started.stdout}`);
  }
  return { reused: false, startCommand: `docker ${runArgs.join(' ')}` };
}

async function waitForGrafana() {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const probe = await fetch(`${GRAFANA.origin}/api/health`).catch(() => null);
    if (probe?.ok) break;
    if (Date.now() > deadline) throw new Error('Grafana did not become healthy in 120 s');
    await new Promise((resolveWait) => setTimeout(resolveWait, 1500));
  }
  // Health can answer before the provisioning backlog and frontend bundles are
  // ready. Wait for the real dashboard UI so discovery never sees a shell page.
  const require = createRequire(join(root, 'package.json'));
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${GRAFANA.origin}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page
      .getByRole('button', { name: /Time range selected/i })
      .first()
      .waitFor({ state: 'visible', timeout: 90_000 });
    await page.waitForTimeout(1_500);
  } finally {
    await browser.close();
  }
}

function stopGrafana() {
  if (GRAFANA.external) return false;
  const stopped = docker(['stop', GRAFANA.container], 60_000);
  return stopped.status === 0;
}

function toolVersion(tool, extra) {
  const result = spawnSync(tool, [extra], { encoding: 'utf8' });
  return result.status === 0 ? (result.stdout.split(/\r?\n/)[0]?.trim() ?? null) : null;
}

function probeVideo(videoPath) {
  const result = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-count_frames',
      '-show_entries',
      'format=duration,size,format_name:stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,pix_fmt',
      '-of',
      'json',
      videoPath,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`ffprobe failed: ${result.stderr}`);
  const parsed = JSON.parse(result.stdout);
  const stream = (parsed.streams ?? []).find((entry) => entry.codec_type === 'video');
  if (!stream) throw new Error('ffprobe found no video stream');
  return {
    durationSeconds: Number(Number(parsed.format?.duration ?? 0).toFixed(3)),
    sizeBytes: Number(parsed.format?.size ?? 0),
    container: parsed.format?.format_name ?? null,
    codec: stream.codec_name,
    width: stream.width,
    height: stream.height,
    pixelFormat: stream.pix_fmt ?? null,
    frameRate: stream.r_frame_rate,
    decodedFrames: stream.nb_read_frames ? Number(stream.nb_read_frames) : null,
    audioStreams: (parsed.streams ?? []).filter((entry) => entry.codec_type === 'audio').length,
  };
}

function validateDecode(videoPath) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-i', videoPath, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  const errors = (result.stderr ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    ok: result.status === 0 && errors.length === 0,
    exitCode: result.status,
    errors: errors.slice(0, 5),
  };
}

function renderImages(videoPath, probe, prefix) {
  const duration = Math.max(probe.durationSeconds, 0.2);
  const frames = [];
  [0.1, 0.5, 0.9].forEach((fraction, index) => {
    const timestamp = Math.min(duration - 0.05, Math.max(0, duration * fraction));
    const output = join(prefix, `frame-${String(index + 1).padStart(2, '0')}.jpg`);
    const cut = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-ss',
        timestamp.toFixed(3),
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-q:v',
        '2',
        output,
      ],
      { encoding: 'utf8' },
    );
    if (cut.status !== 0) throw new Error(`still extraction failed: ${cut.stderr}`);
    frames.push(rel(output));
  });
  const portrait = probe.height > probe.width;
  const scale = portrait ? 'scale=270:480:flags=lanczos' : 'scale=480:270:flags=lanczos';
  const fps = Math.min(30, Math.max(0.5, 6 / duration)).toFixed(3);
  const contactSheet = join(prefix, 'contact-sheet.jpg');
  const sheet = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-i',
      videoPath,
      '-vf',
      `fps=${fps},${scale},tile=3x2`,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      contactSheet,
    ],
    { encoding: 'utf8' },
  );
  if (sheet.status !== 0) throw new Error(`contact sheet failed: ${sheet.stderr}`);
  return { frames, contactSheet: rel(contactSheet) };
}

function projectFor(name, origin, steps, presentation) {
  return {
    schemaVersion: 1,
    name,
    target: { url: `${origin}/` },
    presentation: presentation ?? {
      width: 1920,
      height: 1080,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
    },
    steps: [
      { id: 'step-001', action: 'navigate', url: `${origin}/` },
      { id: 'step-002', action: 'wait', durationMs: 2500 },
      ...steps.map((step, index) => ({
        id: `step-${String(index + 3).padStart(3, '0')}`,
        ...step,
      })),
    ],
  };
}

const report = {
  schemaVersion: 1,
  kind: 'real-application-qualification',
  generatedAt: new Date().toISOString(),
  environment: {
    platform: process.platform,
    node: process.version,
    ffmpeg: toolVersion('ffmpeg', '-version'),
    browser: 'chromium (Playwright, headless)',
    docker: toolVersion('docker', '--version'),
  },
  apps: [],
  limits: [
    'Only Grafana OSS was qualified in this pass. Two more different applications (for example Node-RED and a monitoring or wiki tool) are not set up; do not describe Journey as qualified on three real applications.',
    'Grafana runs with anonymous Viewer access and a provisioned test-data dashboard; no authentication, alert editing or persistent database seeding was exercised.',
    'Objective steps were authored from the fixture DOM and live probes after the automatic planner produced an outcome-mismatched plan; this measures capture and presentation, not planning quality.',
    'Portrait exports re-render the stored landscape frames on a 1080x1920 stage; Grafana is not reflowed, so portrait readability is not claimed.',
    'Timings are single runs on one host with one seeded dataset.',
  ],
};

const setup = ensureGrafana();
await waitForGrafana();
const appReport = {
  id: GRAFANA.id,
  name: GRAFANA.name,
  version: GRAFANA.version,
  license: GRAFANA.license,
  image: GRAFANA.image,
  origin: GRAFANA.origin,
  reuseExistingContainer: setup.reused,
  externalService: Boolean(setup.external),
  startCommand: setup.startCommand,
  seed: GRAFANA.seed,
  discovery: null,
  plan: null,
  objectives: [],
};
report.apps.push(appReport);

// 1. Real discovery and planning through the built CLI.
async function runJsonCli(cliArgs, timeoutMs) {
  const result = spawnSync(process.execPath, [cli, ...cliArgs], {
    cwd: root,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `journey ${cliArgs[0]} exited ${result.status}: ${(result.stderr || '').slice(0, 300)}`,
    );
  }
  return JSON.parse(result.stdout);
}

const goal =
  'Review the operations dashboard health and switch the time range to the last 24 hours';
try {
  const started = Date.now();
  const discovery = await runJsonCli(
    [
      'discover',
      `${GRAFANA.origin}/`,
      '--goal',
      goal,
      '--json',
      '--max-pages',
      '6',
      '--max-depth',
      '2',
      '--discovery-timeout',
      '60',
    ],
    150_000,
  );
  writeFileSync(join(outDir, 'discovery.json'), `${JSON.stringify(discovery, null, 2)}\n`);
  const pages = Array.isArray(discovery.pages) ? discovery.pages : [];
  appReport.discovery = {
    command: `node apps/cli/dist/bin.js discover ${GRAFANA.origin}/ --goal "${goal}" --json --max-pages 6 --max-depth 2 --discovery-timeout 60`,
    wallMs: Date.now() - started,
    ok: true,
    pagesVisited: pages.length,
    pages: pages.map((page) => ({
      url: page.url,
      title: page.title ?? null,
      headings: Array.isArray(page.headings) ? page.headings.length : 0,
      elements: Array.isArray(page.elements) ? page.elements.length : 0,
      links: Array.isArray(page.links) ? page.links.length : 0,
    })),
    diagnostics: discovery.diagnostics ?? null,
    engine: discovery.engine ?? null,
  };
  console.log(
    `discovery: ${pages.length} pages, ${pages.reduce((sum, page) => sum + (page.elements?.length ?? 0), 0)} elements, ${discovery.diagnostics?.elapsedMs ?? '?'} ms`,
  );
} catch (error) {
  appReport.discovery = {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(`discovery: FAILED — ${appReport.discovery.error}`);
}

let plannedProject = null;
try {
  const started = Date.now();
  const planPath = join(outDir, 'planned.journey.json');
  const plan = await runJsonCli(
    [
      'plan',
      `${GRAFANA.origin}/`,
      '--goal',
      'Review the operations dashboard health and switch the time range to the last 24 hours',
      '-o',
      planPath,
      '--json',
    ],
    180_000,
  );
  plannedProject = existsSync(planPath) ? JSON.parse(readFileSync(planPath, 'utf8')) : null;
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  const planOutcome = plan.outcome ?? null;
  const outcomeMatched = planOutcome?.status === 'verified';
  appReport.plan = {
    command: `node apps/cli/dist/bin.js plan ${GRAFANA.origin}/ --goal "Review the operations dashboard health and switch the time range to the last 24 hours" -o planned.journey.json --json`,
    wallMs: Date.now() - started,
    ok: true,
    planner: plan.planner ?? null,
    steps: steps.map((step) => ({
      action: step.action,
      target: step.target ?? null,
      described: step.target ? JSON.stringify(step.target) : (step.url ?? step.text ?? null),
    })),
    notes: plan.notes ?? [],
    narrative: plan.narrative
      ? {
          scenes: (plan.narrative.scenes ?? []).map((scene) => ({
            role: scene.role,
            pageUrl: scene.pageUrl,
            reason: scene.reason,
            stepIds: scene.stepIds,
          })),
        }
      : null,
    outcomeStatus: planOutcome?.status ?? null,
    outcome: planOutcome,
    outcomeMatched,
    outcomeNote:
      planOutcome?.explanation ??
      'The planner did not return an outcome check; the objective is not verified.',
  };
  console.log(
    `plan: ${steps.length} steps from ${plan.planner ?? 'planner'}, outcome ${planOutcome?.status ?? 'not reported'}`,
  );
} catch (error) {
  appReport.plan = { ok: false, error: error instanceof Error ? error.message : String(error) };
  console.log(`plan: FAILED — ${appReport.plan.error}`);
}

// 2. Real recordings and exports for two authored objectives.
const OBJECTIVES = [
  {
    id: 'service-health-last-24-hours',
    name: 'Grafana service health review: switch the dashboard to the last 24 hours',
    objective:
      'Open the Operations overview dashboard, confirm the service health panels, switch the time range to the last 24 hours, and show the updated range.',
    authoredFrom:
      'Discovery pages plus live DOM probes (time picker button role and "Last 24 hours" menu label); not from the automatic planner.',
    steps: [
      { action: 'assert', target: { strategy: 'text', text: 'Service health' } },
      { action: 'assert', target: { strategy: 'text', text: 'Error budget' } },
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Time range selected: Last 6 hours' },
      },
      { action: 'wait', durationMs: 500 },
      { action: 'click', target: { strategy: 'text', text: 'Last 24 hours' } },
      { action: 'wait', durationMs: 600 },
      { action: 'assert', target: { strategy: 'text', text: 'Last 24 hours' } },
      { action: 'wait', durationMs: 400 },
    ],
  },
  {
    id: 'share-dashboard-view',
    name: 'Grafana share the operations dashboard view',
    objective:
      'Open the Operations overview dashboard, share the current view, and show the confirmation that a shortened link was copied.',
    authoredFrom:
      'Discovery pages plus live DOM probes (Share button role and confirmation toast); not from the automatic planner.',
    steps: [
      { action: 'assert', target: { strategy: 'text', text: 'Request rate' } },
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Share' } },
      { action: 'wait', durationMs: 600 },
      {
        action: 'assert',
        target: { strategy: 'text', text: 'Shortened link copied to clipboard' },
      },
      { action: 'wait', durationMs: 400 },
    ],
  },
];

for (const objective of OBJECTIVES) {
  const caseDir = join(outDir, 'grafana', objective.id);
  mkdirSync(caseDir, { recursive: true });
  const result = {
    id: objective.id,
    name: objective.name,
    objective: objective.objective,
    authoredFrom: objective.authoredFrom,
    status: 'started',
    capture: null,
    landscape: null,
    portrait: null,
  };
  try {
    const project = projectFor(objective.name, GRAFANA.origin, objective.steps);
    writeFileSync(join(caseDir, 'project.journey.json'), `${JSON.stringify(project, null, 2)}\n`);
    const captureStart = Date.now();
    const recorded = await recordProject(project, {
      outputDir: join(outDir, 'runs'),
      theme: 'dark',
      pace: 'normal',
      skipExport: true,
    });
    const manifest = JSON.parse(readFileSync(join(recorded.runDir, 'run.json'), 'utf8'));
    result.capture = {
      wallMs: Date.now() - captureStart,
      captureDurationMs: manifest.captureDurationMs ?? null,
      frames: manifest.frames ?? null,
      status: manifest.status ?? null,
      run: rel(recorded.runDir),
      project: rel(join(caseDir, 'project.journey.json')),
      recoveries: recorded.recoveries.map((recovery) => recovery.reason),
      browserEngine: manifest.browserEngine ?? recorded.browserEngine ?? null,
    };
    if (manifest.status !== 'captured' || !(manifest.frames > 0)) {
      throw new Error(`recording failed: status ${manifest.status}, frames ${manifest.frames}`);
    }

    async function exportAndCheck(label, options) {
      const videoPath = join(caseDir, `${label}.mp4`);
      // Each orientation gets its own stills folder so portrait never overwrites landscape evidence.
      const imageDir = join(caseDir, label);
      mkdirSync(imageDir, { recursive: true });
      let compose = null;
      const exportStart = Date.now();
      await exportRun(recorded.runDir, {
        ...options,
        outputPath: videoPath,
        format: 'mp4',
        cache: false,
        workers: 1,
        onStats: (stats) => {
          compose = stats;
        },
      });
      const probe = probeVideo(videoPath);
      const decode = validateDecode(videoPath);
      const images = renderImages(videoPath, probe, imageDir);
      const entry = {
        video: rel(videoPath),
        bytes: statSync(videoPath).size,
        exportWallMs: Date.now() - exportStart,
        compose,
        ffprobe: probe,
        decodeValidation: decode,
        frames: images.frames,
        contactSheet: images.contactSheet,
      };
      if (!decode.ok) throw new Error(`${label} decode failed: ${decode.errors.join('; ')}`);
      return entry;
    }

    result.landscape = await exportAndCheck('landscape-16x9', {
      quality: 'balanced',
      theme: 'dark',
      pace: 'normal',
    });
    if (result.landscape.ffprobe.width !== 1920 || result.landscape.ffprobe.height !== 1080) {
      throw new Error(
        `landscape dimensions ${result.landscape.ffprobe.width}x${result.landscape.ffprobe.height}`,
      );
    }
    const portraitResolved = resolvePresentationVariant({
      variant: 'portrait-social',
      presentation: project.presentation,
    });
    result.portrait = await exportAndCheck('portrait-9x16', {
      ...portraitResolved.exportOptions,
      theme: 'dark',
    });
    if (result.portrait.ffprobe.width !== 1080 || result.portrait.ffprobe.height !== 1920) {
      throw new Error(
        `portrait dimensions ${result.portrait.ffprobe.width}x${result.portrait.ffprobe.height}`,
      );
    }
    result.status = 'recorded-exported';
    console.log(
      `objective ${objective.id}: ${manifest.frames} frames, ${result.landscape.ffprobe.durationSeconds}s, landscape ${result.landscape.bytes} B, portrait ${result.portrait.bytes} B`,
    );
  } catch (error) {
    result.status = 'failed';
    result.error = error instanceof Error ? error.message : String(error);
    console.log(`objective ${objective.id}: FAILED — ${result.error}`);
  }
  appReport.objectives.push(result);
}

// 3. Record the automatically planned project to test the plan in reality.
if (!skipPlan && plannedProject) {
  const planDir = join(outDir, 'grafana', 'automatic-plan');
  mkdirSync(planDir, { recursive: true });
  try {
    const started = Date.now();
    const recorded = await recordProject(plannedProject, {
      outputDir: join(outDir, 'runs'),
      theme: 'dark',
      pace: 'fast',
      skipExport: true,
    });
    const manifest = JSON.parse(readFileSync(join(recorded.runDir, 'run.json'), 'utf8'));
    const planOutcomeMatched = appReport.plan.outcomeMatched === true;
    appReport.plan.recording = {
      wallMs: Date.now() - started,
      status: manifest.status ?? null,
      frames: manifest.frames ?? null,
      captureDurationMs: manifest.captureDurationMs ?? null,
      run: rel(recorded.runDir),
      recoveries: recorded.recoveries.map((recovery) => recovery.reason),
      outcomeReached: planOutcomeMatched && manifest.status === 'captured',
      note: planOutcomeMatched
        ? 'The plan selects the required option according to the discovery-based outcome check; the recording completed, but no separate post-action state assertion was made.'
        : 'The planner did not verify the stated objective, so this recording is evidence of a rejected or unverified automatic plan, not objective completion.',
    };
    console.log(`automatic plan recording: ${manifest.status}, ${manifest.frames ?? 0} frames`);
  } catch (error) {
    appReport.plan.recording = {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
      outcomeReached: false,
    };
    console.log(`automatic plan recording: FAILED — ${appReport.plan.recording.error}`);
  }
}

if (!keepRunning && !GRAFANA.external) {
  appReport.containerStoppedAfterRun = stopGrafana();
}

const passed = appReport.objectives.filter((entry) => entry.status === 'recorded-exported').length;
report.summary = {
  appsSetUp: 1,
  appsQualified: passed === OBJECTIVES.length ? 1 : 0,
  objectives: appReport.objectives.length,
  objectivesRecordedExported: passed,
  objectivesFailed: appReport.objectives.length - passed,
  discoveryOk: appReport.discovery?.ok === true,
  planOk: appReport.plan?.ok === true,
  visuallyReviewed: false,
  note: 'Only one real application (Grafana OSS) was qualified. Exports are validated for decode and dimensions, not yet visually approved.',
};
report.reviewNotes = [
  'Machine-validated: real Chromium recording, composed MP4, FFmpeg full decode, ffprobe metadata, stills and contact sheets.',
  'Not visually reviewed in this pass: open the saved contact sheets before using these clips in marketing or claiming presentation quality.',
];

writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `\nreal apps: ${passed}/${OBJECTIVES.length} Grafana objectives recorded and exported -> ${join(outDir, 'report.json')}`,
);
if (passed !== OBJECTIVES.length) process.exit(1);
