/**
 * Selective regeneration benchmark (lane E1).
 *
 * Controlled local fixture with three scenes (two page visits and one
 * interaction). Each measured case runs in its own Node child process so peak
 * process-tree memory is comparable, and the parent samples that tree.
 *
 * Conditions:
 *   - one-changed-scene: one independent scene changed (selective vs full)
 *   - multiple-changed-scenes: two independent scenes changed, one with a click
 *   - unchanged: no scene changed (no-op plan vs full recapture baseline)
 *   - state-dependent-blocked: one changed scene depends on earlier interaction
 *   - missing-provenance / invalid-provenance: precondition rejection
 *
 * Every condition runs `--repeats` times (default 3). Media and raw reports are
 * gitignored under artifacts/velocity/regeneration-benchmark/.
 *
 * Usage: node scripts/benchmark-regeneration.mjs [--repeats 3] [--out <dir>]
 * Requires `pnpm build` first (core dist).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { startProcessTreeSampler } from './lib/process-tree.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const root = resolve(dirname(scriptPath), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};

// ---------------------------------------------------------------------------
// Controlled fixture application
// ---------------------------------------------------------------------------

const BASE_STATE = {
  overviewTitle: 'Overview',
  overviewNote: 'Release pipeline status at a glance.',
  overviewButton: null,
  pricingTitle: 'Pricing',
  pricingNote: 'Simple plans for growing teams.',
  reportsButton: 'Generate report',
};

function page(body, script = '') {
  // The pulse keeps Chromium repainting so screencast capture produces a
  // continuous frame sequence instead of one still per page change.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Regeneration fixture</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0d1520;color:#e7eef7}main{max-width:820px;margin:0 auto;padding:28px}h1{font-size:2rem}button{font:inherit;padding:10px 16px;border-radius:8px;border:0;background:#3b82f6;color:#fff}a{color:#93c5fd}.pulse{position:fixed;top:24px;right:24px;width:14px;height:14px;border-radius:50%;background:#60a5fa;animation:pulse 1.2s ease-in-out infinite alternate}@keyframes pulse{from{transform:scale(1);opacity:.5}to{transform:scale(2);opacity:1}}</style></head><body><div class="pulse" aria-hidden="true"></div><main>${body}</main>${script ? `<script>${script}</script>` : ''}</body></html>`;
}

function pagesFor(state) {
  const overviewButton = state.overviewButton
    ? `<button type="button" id="start" onclick="document.getElementById('status').textContent='Overview started'">${state.overviewButton}</button><p id="status">Overview idle.</p>`
    : '';
  return {
    '/': page(
      '<h1>Demo workspace</h1><nav><a href="/overview.html">Overview</a> <a href="/pricing.html">Pricing</a> <a href="/reports.html">Reports</a></nav><p>Controlled fixture for regeneration measurement.</p>',
    ),
    '/overview.html': page(
      `<h1>${state.overviewTitle}</h1><p>${state.overviewNote}</p>${overviewButton}`,
    ),
    '/pricing.html': page(`<h1>${state.pricingTitle}</h1><p>${state.pricingNote}</p>`),
    '/reports.html': page(
      '<h1>Reports</h1><button type="button" onclick="document.getElementById(\'status\').textContent=\'Report ready.\'">' +
        state.reportsButton +
        '</button><p id="status">Report idle.</p>',
    ),
  };
}

const STATES = {
  v1: BASE_STATE,
  one: {
    ...BASE_STATE,
    pricingTitle: 'Pricing v2',
    pricingNote: 'Updated plans for the benchmark.',
  },
  multiple: {
    ...BASE_STATE,
    overviewTitle: 'Overview v2',
    overviewNote: 'Fresh overview copy.',
    reportsButton: 'Create report',
  },
  blocked: { ...BASE_STATE, overviewButton: 'Start overview', reportsButton: 'Create report' },
};

function startFixtureServer(onSet, getState) {
  const server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/__set') {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        try {
          onSet(JSON.parse(body));
          response.writeHead(204).end();
        } catch (error) {
          response.writeHead(400).end(String(error?.message ?? error));
        }
      });
      return;
    }
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const pageBody = pagesFor(getState())[pathname === '/' ? '/' : pathname];
    if (!pageBody) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(pageBody);
  });
  return server;
}

// ---------------------------------------------------------------------------
// Shared project shapes
// ---------------------------------------------------------------------------

function buildProjects(base) {
  const sceneStep = (id, scene, rest) => ({ id, scene, ...rest });
  const baseProject = {
    schemaVersion: 1,
    name: 'Regeneration benchmark demo',
    target: { url: `${base}/` },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [
      sceneStep('step-001', 'Overview', { action: 'navigate', url: `${base}/overview.html` }),
      sceneStep('step-002', 'Overview', { action: 'wait', durationMs: 250 }),
      sceneStep('step-003', 'Pricing', { action: 'navigate', url: `${base}/pricing.html` }),
      sceneStep('step-004', 'Pricing', { action: 'wait', durationMs: 250 }),
      sceneStep('step-005', 'Reports', { action: 'navigate', url: `${base}/reports.html` }),
      sceneStep('step-006', 'Reports', {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Generate report' },
      }),
      sceneStep('step-007', 'Reports', { action: 'wait', durationMs: 250 }),
    ],
  };
  const oneChanged = {
    ...baseProject,
    steps: baseProject.steps.map((step) =>
      step.id === 'step-004' ? { ...step, durationMs: 450 } : step,
    ),
  };
  const multipleChanged = {
    ...baseProject,
    steps: baseProject.steps.map((step) => {
      if (step.id === 'step-002') return { ...step, durationMs: 400 };
      if (step.id === 'step-006') {
        return {
          ...step,
          target: { strategy: 'role', role: 'button', name: 'Create report' },
        };
      }
      return step;
    }),
  };
  // Keep the Pricing and Reports step ids stable so only Overview gains a
  // click and Reports changes its target control.
  const blockedProject = {
    ...baseProject,
    steps: [
      sceneStep('step-001', 'Overview', { action: 'navigate', url: `${base}/overview.html` }),
      sceneStep('step-overview-start', 'Overview', {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Start overview' },
      }),
      sceneStep('step-002', 'Overview', { action: 'wait', durationMs: 250 }),
      sceneStep('step-003', 'Pricing', { action: 'navigate', url: `${base}/pricing.html` }),
      sceneStep('step-004', 'Pricing', { action: 'wait', durationMs: 250 }),
      sceneStep('step-005', 'Reports', { action: 'navigate', url: `${base}/reports.html` }),
      sceneStep('step-006', 'Reports', {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Create report' },
      }),
      sceneStep('step-007', 'Reports', { action: 'wait', durationMs: 250 }),
    ],
  };
  return { baseProject, oneChanged, multipleChanged, blockedProject };
}

// ---------------------------------------------------------------------------
// Worker mode: one measured case in a fresh process
// ---------------------------------------------------------------------------

async function runWorker(casePath, resultPath) {
  const scenario = JSON.parse(readFileSync(casePath, 'utf8'));
  const {
    condition,
    approach,
    repetition,
    baseUrl,
    state,
    project,
    sourceRunDir,
    workRoot,
    provenanceRunDir,
  } = scenario;
  const corePath = join(root, 'packages', 'core', 'dist', 'index.js');
  const core = await import(pathToFileURL(corePath).href);
  const now = () => performance.now();
  const result = {
    schemaVersion: 1,
    condition,
    approach,
    repetition,
    outcome: 'failed',
    error: null,
    timings: {
      discoveryMs: 0,
      assessMs: 0,
      planMs: 0,
      captureMs: 0,
      exportMs: 0,
      executeOverheadMs: 0,
      wallMs: 0,
    },
    plan: null,
    assessment: null,
    frames: { recaptured: null, reused: null, output: null, source: null, timeline: null },
    output: null,
    sourcePreservation: { before: null, after: null, unchanged: null },
    reusedFrameDigestsVerified: null,
    executionRejected: null,
  };
  const fileSha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const sourceDigest = () => {
    const digest = createHash('sha256');
    for (const name of ['timeline.json', 'frames.json', 'provenance.json', 'demo.journey.json']) {
      const path = join(sourceRunDir, name);
      digest.update(name);
      digest.update(existsSync(path) ? readFileSync(path) : Buffer.from('missing'));
    }
    return digest.digest('hex');
  };
  const started = now();
  try {
    await fetch(`${baseUrl}/__set`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(state),
    });
    const beforeDigest = sourceDigest();
    result.sourcePreservation.before = beforeDigest;

    let freshDiscovery;
    if (condition !== 'missing-provenance' && condition !== 'invalid-provenance') {
      const discoveryStarted = now();
      freshDiscovery = await core.discover(baseUrl, {
        ...core.DEFAULT_EXPLORER_OPTIONS,
        maxPages: 8,
        maxDepth: 1,
        timeoutMs: 20_000,
        headless: true,
        browserEngine: 'chromium',
      });
      result.timings.discoveryMs = Math.round(now() - discoveryStarted);
    }

    const assessStarted = now();
    const assessment = core.assessProject(project, {
      runDir: provenanceRunDir,
      ...(freshDiscovery === undefined ? {} : { freshDiscovery }),
    });
    result.timings.assessMs = Math.round(now() - assessStarted);
    result.assessment = {
      scenes: assessment.scenes.map((scene) => ({
        name: scene.name,
        status: scene.status,
        reusable: scene.reusable,
        recaptureRequired: scene.recaptureRequired,
      })),
      summary: assessment.summary,
      captureDependenciesOk: assessment.captureDependencies.ok,
      provenanceFound: assessment.provenance.found,
    };

    if (condition === 'missing-provenance' || condition === 'invalid-provenance') {
      let error = null;
      try {
        const loaded = core.loadProvenanceFromRun(provenanceRunDir);
        if (!loaded.document) throw new Error(loaded.error ?? 'missing provenance');
        core.buildRegenerationPlan(project, assessment, loaded.document);
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
      result.outcome = error === null ? 'unexpected-plan' : 'precondition-rejected';
      result.error = error;
      result.plan = { executable: false, threshold: 'not built' };
      result.timings.wallMs = Math.round(now() - started);
      result.sourcePreservation.after = sourceDigest();
      result.sourcePreservation.unchanged = result.sourcePreservation.after === beforeDigest;
      writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    const planStarted = now();
    const provenanceLoaded = core.loadProvenanceFromRun(provenanceRunDir);
    if (!provenanceLoaded.document) throw new Error(provenanceLoaded.error ?? 'missing provenance');
    const plan = core.buildRegenerationPlan(project, assessment, provenanceLoaded.document);
    result.timings.planMs = Math.round(now() - planStarted);
    result.plan = {
      summary: plan.summary,
      actions: plan.scenes.map((scene) => `${scene.name}:${scene.action}`),
      executable: plan.summary.executable,
    };

    if (approach === 'full') {
      // Full recapture needs no plan approval or selective eligibility; it
      // records the whole updated project and exports it as the baseline.
      const runRoot = join(workRoot, `${condition}-full-${repetition}`);
      const captureStarted = now();
      const recorded = await core.recordProject(project, {
        outputDir: runRoot,
        skipExport: true,
        pace: 'fast',
        browserEngine: 'chromium',
      });
      result.timings.captureMs = Math.round(now() - captureStarted);
      const exportStarted = now();
      const exportedPath = await core.exportRun(recorded.runDir, {
        format: 'mp4',
        quality: 'draft',
        theme: project.presentation.theme,
        fps: project.presentation.fps,
        motion: project.presentation.motion,
      });
      result.timings.exportMs = Math.round(now() - exportStarted);
      const manifest = JSON.parse(readFileSync(join(recorded.runDir, 'run.json'), 'utf8'));
      result.frames = {
        recaptured: recorded.frameCount,
        reused: 0,
        output: null,
        source: recorded.frameCount,
        timeline: manifest.output?.frames ?? null,
      };
      result.output = measureOutput(exportedPath, recorded.runDir);
      result.frames.output = result.output.decodedFrames ?? manifest.output?.frames ?? null;
      result.outcome = 'full-recapture';
      result.timings.wallMs = Math.round(now() - started);
      result.sourcePreservation.after = sourceDigest();
      result.sourcePreservation.unchanged = result.sourcePreservation.after === beforeDigest;
      writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    if (approach === 'plan-only' || !plan.summary.executable) {
      // Verify the execution boundary refuses a non-executable plan.
      let rejected = false;
      let rejection = null;
      try {
        await core.executeRegeneration(plan, {
          project,
          runDir: sourceRunDir,
          outputDir: join(workRoot, `${condition}-${approach}-${repetition}-rejected`),
          approve: true,
          quality: 'draft',
        });
      } catch (caught) {
        rejected = true;
        rejection = caught instanceof Error ? caught.message : String(caught);
      }
      result.executionRejected = { rejected, message: rejection };
      result.outcome =
        condition === 'unchanged'
          ? 'no-op-all-reused'
          : condition === 'state-dependent-blocked'
            ? 'blocked-plan'
            : 'plan-not-executable';
      result.frames = {
        recaptured: 0,
        reused: null,
        output: null,
        source: null,
        timeline: null,
      };
      result.timings.wallMs = Math.round(now() - started);
      result.sourcePreservation.after = sourceDigest();
      result.sourcePreservation.unchanged = result.sourcePreservation.after === beforeDigest;
      writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    if (
      approach === 'selective' ||
      approach === 'selective-batched' ||
      approach === 'selective-separate'
    ) {
      const batched = approach === 'selective' || approach === 'selective-batched';
      const outputDir = join(workRoot, `${condition}-${approach}-${repetition}`);
      let captureMs = 0;
      let exportMs = 0;
      const executeStarted = now();
      const regenerated = await core.executeRegeneration(plan, {
        project,
        runDir: sourceRunDir,
        outputDir,
        approve: true,
        format: 'mp4',
        quality: 'draft',
        batchIndependentRecaptures: batched,
        recorder: async (subproject, options) => {
          const tick = now();
          const recorded = await core.recordProject(subproject, options);
          captureMs += now() - tick;
          return recorded;
        },
        exporter: async (runDir, options) => {
          const tick = now();
          const exported = await core.exportRun(runDir, options);
          exportMs += now() - tick;
          return exported;
        },
      });
      const executeWallMs = now() - executeStarted;
      result.timings.captureMs = Math.round(captureMs);
      result.timings.exportMs = Math.round(exportMs);
      result.timings.executeOverheadMs = Math.max(
        0,
        Math.round(executeWallMs - captureMs - exportMs),
      );
      const report = JSON.parse(readFileSync(join(outputDir, 'regeneration.json'), 'utf8'));
      const mappings = Array.isArray(report.scenes) ? report.scenes : [];
      const recapturedFrames = mappings
        .filter((entry) => entry.action === 'recapture')
        .reduce((sum, entry) => sum + Number(entry.frames ?? 0), 0);
      const reusedFrames = mappings
        .filter((entry) => entry.action === 'reuse')
        .reduce((sum, entry) => sum + Number(entry.frames ?? 0), 0);
      result.frames = {
        recaptured: recapturedFrames,
        reused: reusedFrames,
        output: null,
        source: null,
        timeline: regenerated.timeline.frames,
      };
      // Compare output frame digests with source frame digests for reused scenes.
      const sourceFrameDir = join(sourceRunDir, 'frames');
      const sourceHashes = new Set(
        readdirSync(sourceFrameDir).map((file) => fileSha(join(sourceFrameDir, file))),
      );
      const outputFrameDir = join(outputDir, 'frames');
      let matchingDigests = 0;
      for (const file of readdirSync(outputFrameDir)) {
        if (sourceHashes.has(fileSha(join(outputFrameDir, file)))) matchingDigests += 1;
      }
      result.reusedFrameDigestsVerified = matchingDigests >= reusedFrames;
      result.output = measureOutput(regenerated.outputPath, outputDir);
      result.frames.output = result.output.decodedFrames ?? regenerated.timeline.frames;
      result.outcome = 'regenerated';
      result.timings.wallMs = Math.round(now() - started);
      result.sourcePreservation.after = sourceDigest();
      result.sourcePreservation.unchanged = result.sourcePreservation.after === beforeDigest;
      writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    result.timings.wallMs = Math.round(now() - started);
    result.sourcePreservation.after = sourceDigest();
    result.sourcePreservation.unchanged = result.sourcePreservation.after === beforeDigest;
  } catch (error) {
    result.outcome = 'failed';
    result.error = error instanceof Error ? error.message : String(error);
    result.timings.wallMs = Math.round(now() - started);
    try {
      result.sourcePreservation.after = sourceDigest();
      result.sourcePreservation.unchanged =
        result.sourcePreservation.after === result.sourcePreservation.before;
    } catch {
      // The source digest itself failed; leave it unset.
    }
  }
  writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
}

function measureOutput(videoPath, runDir) {
  if (!videoPath || !existsSync(videoPath)) return { error: 'no output file' };
  const probe = spawnSync('ffprobe', [
    '-v',
    'error',
    '-count_frames',
    '-show_entries',
    'format=duration,size:stream=codec_type,codec_name,width,height,nb_frames,nb_read_frames',
    '-of',
    'json',
    videoPath,
  ]);
  let metadata = null;
  if (probe && probe.status === 0) {
    try {
      const parsed = JSON.parse(probe.stdout);
      const stream = (parsed.streams ?? []).find((entry) => entry.codec_type === 'video');
      metadata = stream
        ? {
            width: stream.width,
            height: stream.height,
            codec: stream.codec_name,
            durationSeconds: Number(Number(parsed.format?.duration ?? 0).toFixed(3)),
            sizeBytes: Number(parsed.format?.size ?? 0),
            decodedFrames: stream.nb_read_frames ? Number(stream.nb_read_frames) : null,
          }
        : null;
    } catch {
      metadata = null;
    }
  }
  const decode = spawnSync('ffmpeg', ['-v', 'error', '-i', videoPath, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  return {
    path: videoPath,
    runDir,
    ...(metadata ?? {}),
    decodeOk: decode.status === 0 && (decode.stderr ?? '').trim() === '',
  };
}

// ---------------------------------------------------------------------------
// Parent orchestrator
// ---------------------------------------------------------------------------

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function round(value) {
  return Math.round(value * 10) / 10;
}

async function runParent() {
  const repeats = Number(option('--repeats', '3'));
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) {
    console.error('--repeats must be an integer between 1 and 10.');
    process.exit(2);
  }
  const outDir = resolve(root, option('--out', 'artifacts/velocity/regeneration-benchmark'));
  const corePath = join(root, 'packages', 'core', 'dist', 'index.js');
  if (!existsSync(corePath)) {
    console.error('Core is not built. Run "pnpm build" first.');
    process.exit(2);
  }
  const core = await import(pathToFileURL(corePath).href);
  for (const directory of ['source', 'results', 'cases']) {
    rmSync(join(outDir, directory), { recursive: true, force: true });
  }
  const workRoot = join(outDir, 'work');
  rmSync(workRoot, { recursive: true, force: true });
  for (const directory of ['source', 'results', 'cases', 'work']) {
    mkdirSync(join(outDir, directory), { recursive: true });
  }

  let currentState = STATES.v1;
  const server = startFixtureServer(
    (next) => {
      currentState = next;
    },
    () => currentState,
  );
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const seedStarted = Date.now();
  const projects = buildProjects(baseUrl);
  let originalRunDir;
  try {
    // Seed: record the v1 project once, capture fresh v1 discovery snapshots
    // and write provenance with those snapshots.
    await fetch(`${baseUrl}/__set`, {
      method: 'POST',
      body: JSON.stringify(STATES.v1),
    });
    const recorded = await core.recordProject(projects.baseProject, {
      outputDir: join(outDir, 'source'),
      skipExport: true,
      pace: 'fast',
      browserEngine: 'chromium',
    });
    originalRunDir = recorded.runDir;
    const discovery = await core.discover(baseUrl, {
      ...core.DEFAULT_EXPLORER_OPTIONS,
      maxPages: 8,
      maxDepth: 1,
      timeoutMs: 20_000,
      headless: true,
      browserEngine: 'chromium',
    });
    const timelineRaw = readFileSync(join(originalRunDir, 'timeline.json'));
    const framesRaw = readFileSync(join(originalRunDir, 'frames.json'));
    const timeline = JSON.parse(timelineRaw.toString('utf8'));
    const frames = JSON.parse(framesRaw.toString('utf8'));
    const sha256 = (value) => createHash('sha256').update(value).digest('hex');
    const existingProvenance = JSON.parse(
      readFileSync(join(originalRunDir, 'provenance.json'), 'utf8'),
    );
    const provenance = core.buildSceneProvenance(
      projects.baseProject,
      {
        runId: existingProvenance.capture.runId,
        projectFile: existingProvenance.capture.projectFile,
        videoFile: existingProvenance.capture.videoFile,
        timeline,
        frames,
        browserEngine: existingProvenance.capture.browserEngine,
        browserEngineRequested: existingProvenance.capture.browserEngineRequested,
        viewport: existingProvenance.capture.viewport,
        timelineDigest: sha256(timelineRaw),
        framesManifestDigest: sha256(framesRaw),
      },
      {
        createdAt: existingProvenance.createdAt,
        snapshots: core.snapshotsFromDiscovery(discovery),
      },
    );
    writeFileSync(
      join(originalRunDir, 'provenance.json'),
      `${JSON.stringify(provenance, null, 2)}\n`,
    );
    console.log(
      `seed: ${timeline.events.length} events, ${frames.length} frames, ${discovery.pages.length} discovered pages in ${Date.now() - seedStarted} ms`,
    );

    // Precondition run copies: missing provenance and tampered timeline.
    const missingRun = join(outDir, 'preconditions', 'missing-provenance');
    const invalidRun = join(outDir, 'preconditions', 'invalid-provenance');
    for (const directory of [missingRun, invalidRun]) {
      rmSync(directory, { recursive: true, force: true });
      mkdirSync(directory, { recursive: true });
      for (const name of ['timeline.json', 'frames.json', 'run.json', 'demo.journey.json']) {
        writeFileSync(join(directory, name), readFileSync(join(originalRunDir, name)));
      }
      writeFileSync(
        join(directory, 'provenance.json'),
        readFileSync(join(originalRunDir, 'provenance.json')),
      );
    }
    rmSync(join(missingRun, 'provenance.json'));
    writeFileSync(
      join(invalidRun, 'timeline.json'),
      `${readFileSync(join(invalidRun, 'timeline.json'), 'utf8')}\n`,
    );

    const caseDefinitions = [
      {
        condition: 'one-changed-scene',
        approaches: ['selective-batched', 'selective-separate', 'full'],
        state: STATES.one,
        project: projects.oneChanged,
      },
      {
        condition: 'multiple-changed-scenes',
        approaches: ['selective-batched', 'selective-separate', 'full'],
        state: STATES.multiple,
        project: projects.multipleChanged,
      },
      {
        condition: 'unchanged',
        approaches: ['plan-only', 'full'],
        state: STATES.v1,
        project: projects.baseProject,
      },
      {
        condition: 'state-dependent-blocked',
        approaches: ['plan-only'],
        state: STATES.blocked,
        project: projects.blockedProject,
      },
      {
        condition: 'missing-provenance',
        approaches: ['plan-only'],
        state: STATES.v1,
        project: projects.baseProject,
        provenanceRunDir: missingRun,
        skipDiscovery: true,
      },
      {
        condition: 'invalid-provenance',
        approaches: ['plan-only'],
        state: STATES.v1,
        project: projects.baseProject,
        provenanceRunDir: invalidRun,
        skipDiscovery: true,
      },
    ];

    const results = [];
    let index = 0;
    for (const definition of caseDefinitions) {
      for (const approach of definition.approaches) {
        for (let repetition = 1; repetition <= repeats; repetition += 1) {
          index += 1;
          const safeName = `${String(index).padStart(2, '0')}-${definition.condition}-${approach}-${repetition}`;
          const casePath = join(outDir, 'cases', `${safeName}.json`);
          const resultPath = join(outDir, 'results', `${safeName}.json`);
          const scenario = {
            condition: definition.condition,
            approach,
            repetition,
            baseUrl,
            state: definition.state,
            project: definition.project,
            sourceRunDir: originalRunDir,
            provenanceRunDir: definition.provenanceRunDir ?? originalRunDir,
            workRoot,
          };
          writeFileSync(casePath, `${JSON.stringify(scenario, null, 2)}\n`);
          const child = spawn(process.execPath, [scriptPath, '--worker', casePath, resultPath], {
            cwd: root,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });
          let stderr = '';
          child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
          });
          const sampler = startProcessTreeSampler(child.pid ?? -1, { intervalMs: 200 });
          const exitCode = await new Promise((resolveExit) => {
            child.on('error', () => resolveExit(1));
            child.on('exit', (code) => resolveExit(code ?? 1));
          });
          const memory = await sampler.stop();
          let workerResult;
          try {
            workerResult = JSON.parse(readFileSync(resultPath, 'utf8'));
          } catch {
            workerResult = {
              condition: definition.condition,
              approach,
              repetition,
              outcome: 'worker-error',
              error: stderr.trim().slice(-1_500) || `worker exited with code ${exitCode}`,
            };
          }
          workerResult.memory = {
            peakTreeMB: memory.samples > 0 ? round(memory.peakBytes / (1024 * 1024)) : null,
            peakTreeCpuMs: memory.samples > 0 ? Math.round(memory.peakCpuMs) : null,
            samples: memory.samples,
            intervalMs: memory.intervalMs,
          };
          workerResult.workerExitCode = exitCode;
          results.push(workerResult);
          console.log(
            `${safeName}: ${workerResult.outcome} wall ${workerResult.timings?.wallMs ?? '?'} ms, peak ${workerResult.memory.peakTreeMB} MB`,
          );
          if (exitCode !== 0 && workerResult.outcome === 'worker-error') {
            console.error(stderr.slice(-800));
          }
        }
      }
    }

    const report = buildReport({
      generatedAt: new Date().toISOString(),
      commit: gitCommit(),
      repeats,
      baseUrl,
      originalRunDir,
      results,
    });
    writeFileSync(join(outDir, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(outDir, 'benchmark.md'), renderMarkdown(report));
    console.log(
      `\nregeneration benchmark: ${results.length} case workers -> ${join(outDir, 'benchmark.json')}`,
    );
    const failed = results.filter((entry) => entry.outcome === 'worker-error');
    process.exitCode = failed.length > 0 ? 1 : 0;
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
}

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function buildReport({ generatedAt, commit, repeats, baseUrl, originalRunDir, results }) {
  const groups = new Map();
  for (const entry of results) {
    const key = `${entry.condition}::${entry.approach}`;
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }
  const summaries = [];
  for (const [key, rows] of groups) {
    const [condition, approach] = key.split('::');
    summaries.push({
      condition,
      approach,
      runs: rows.length,
      outcomes: [...new Set(rows.map((row) => row.outcome))],
      errors: [...new Set(rows.map((row) => row.error).filter(Boolean))],
      plan: rows[0]?.plan ?? null,
      planActions: rows[0]?.plan?.actions ?? null,
      executionRejected: rows[0]?.executionRejected ?? null,
      workerExitCodes: rows.map((row) => row.workerExitCode ?? null),
      median: {
        wallMs: summarizeNested(rows, 'timings', 'wallMs'),
        discoveryMs: summarizeNested(rows, 'timings', 'discoveryMs'),
        assessMs: summarizeNested(rows, 'timings', 'assessMs'),
        planMs: summarizeNested(rows, 'timings', 'planMs'),
        captureMs: summarizeNested(rows, 'timings', 'captureMs'),
        exportMs: summarizeNested(rows, 'timings', 'exportMs'),
        executeOverheadMs: summarizeNested(rows, 'timings', 'executeOverheadMs'),
        peakTreeMB: summarizeNested(rows, 'memory', 'peakTreeMB'),
        peakTreeCpuMs: summarizeNested(rows, 'memory', 'peakTreeCpuMs'),
        recapturedFrames: summarizeNested(rows, 'frames', 'recaptured'),
        reusedFrames: summarizeNested(rows, 'frames', 'reused'),
        outputFrames: summarizeNested(rows, 'frames', 'output'),
        outputBytes: summarizeNested(rows, 'output', 'sizeBytes'),
      },
      // Three-state checks: null means not applicable because this condition
      // produced no rendered output or checked no reused frames. A missing
      // output is never reported as a passing decode or dimension check.
      checks: (() => {
        const outputs = rows.filter((row) => row.output);
        const reuseChecked = rows.filter(
          (row) =>
            row.reusedFrameDigestsVerified !== null && row.reusedFrameDigestsVerified !== undefined,
        );
        return {
          allDecoded:
            outputs.length > 0 ? outputs.every((row) => row.output.decodeOk === true) : null,
          allOutputs1080p:
            outputs.length > 0
              ? outputs.every((row) => row.output.width === 1920 && row.output.height === 1080)
              : null,
          sourceUnchanged: rows.every((row) => row.sourcePreservation?.unchanged === true),
          reusedFrameDigestsVerified:
            reuseChecked.length > 0
              ? reuseChecked.every((row) => row.reusedFrameDigestsVerified === true)
              : null,
        };
      })(),
      individual: rows.map((row) => ({
        repetition: row.repetition,
        outcome: row.outcome,
        error: row.error,
        timings: row.timings,
        memory: row.memory,
        frames: row.frames,
        output: row.output
          ? {
              width: row.output.width,
              height: row.output.height,
              durationSeconds: row.output.durationSeconds,
              decodedFrames: row.output.decodedFrames,
              sizeBytes: row.output.sizeBytes,
              decodeOk: row.output.decodeOk,
            }
          : null,
        sourcePreservation: row.sourcePreservation,
        reusedFrameDigestsVerified: row.reusedFrameDigestsVerified,
        executionRejected: row.executionRejected ? row.executionRejected.rejected : null,
      })),
    });
  }
  const batchComparisons = [];
  for (const condition of ['one-changed-scene', 'multiple-changed-scenes']) {
    const batched = summaries.find(
      (entry) => entry.condition === condition && entry.approach === 'selective-batched',
    );
    const separate = summaries.find(
      (entry) => entry.condition === condition && entry.approach === 'selective-separate',
    );
    if (!batched || !separate) continue;
    const batchedWall = batched.median.wallMs?.median ?? null;
    const separateWall = separate.median.wallMs?.median ?? null;
    batchComparisons.push({
      condition,
      batchedWallMedianMs: batchedWall,
      separateWallMedianMs: separateWall,
      savedMs:
        batchedWall !== null && separateWall !== null ? round(separateWall - batchedWall) : null,
      savedPct:
        batchedWall !== null && separateWall !== null && separateWall > 0
          ? round(((separateWall - batchedWall) / separateWall) * 100)
          : null,
      batchedCaptureMedianMs: batched.median.captureMs?.median ?? null,
      separateCaptureMedianMs: separate.median.captureMs?.median ?? null,
    });
  }
  const comparison = [];
  for (const condition of ['one-changed-scene', 'multiple-changed-scenes', 'unchanged']) {
    const selective = summaries.find(
      (entry) =>
        entry.condition === condition &&
        (entry.approach === 'selective-batched' ||
          entry.approach === 'selective' ||
          entry.approach === 'plan-only'),
    );
    const full = summaries.find(
      (entry) => entry.condition === condition && entry.approach === 'full',
    );
    if (!selective || !full) continue;
    const selectiveWall = selective.median.wallMs?.median ?? null;
    const fullWall = full.median.wallMs?.median ?? null;
    comparison.push({
      condition,
      selectiveApproach: selective.approach,
      selectiveWallMedianMs: selectiveWall,
      fullWallMedianMs: fullWall,
      savedMs: selectiveWall !== null && fullWall !== null ? round(fullWall - selectiveWall) : null,
      savedPct:
        selectiveWall !== null && fullWall !== null && fullWall > 0
          ? round(((fullWall - selectiveWall) / fullWall) * 100)
          : null,
      selectiveCaptureMedianMs: selective.median.captureMs?.median ?? null,
      fullCaptureMedianMs: full.median.captureMs?.median ?? null,
      selectiveExportMedianMs: selective.median.exportMs?.median ?? null,
      fullExportMedianMs: full.median.exportMs?.median ?? null,
    });
  }
  return {
    schemaVersion: 1,
    kind: 'selective-regeneration-benchmark',
    generatedAt,
    commit,
    repeats,
    environment: {
      platform: process.platform,
      node: process.version,
      host: 'local development machine (see docs/engineering/project-velocity-benchmarks.md)',
      boundary:
        'One Node child process per measured case; the parent samples that process tree (Node, Chromium and FFmpeg) every 200 ms. Capture and export inside selective execution are measured by wrapping the same recordProject and exportRun functions the executor uses.',
    },
    fixture: {
      name: 'Controlled three-scene local fixture (Overview page visit, Pricing page visit, Reports click)',
      origin: baseUrl,
      sourceRun: originalRunDir,
      note: 'Page visits contain no interaction; the Reports scene clicks a button. Scenes after any earlier interaction are blocked from independent recapture by the current independence rule.',
    },
    cases: summaries,
    comparison,
    batchComparisons,
    individual: results,
    limits: [
      'One synthetic local fixture on one host; results are not a general speed claim for arbitrary applications.',
      'Selective regeneration recaptures only scenes that start with their own same-origin navigation and have no earlier mutating interaction. Real authenticated or stateful applications will often need full recapture.',
      'Discovery and assessment time is included in both selective and full total wall time for the changed and unchanged conditions.',
      'Output fidelity: reused scene frames are checked byte-for-byte against the source run by SHA-256; recaptured output is decoded and probed, not compared frame-for-frame with the full recapture because timing differs between captures.',
      'Peak process-tree memory includes the worker Node process, Chromium and FFmpeg; Windows working-set accounting counts shared pages per process. Very short precondition workers can exit before the first snapshot, so their memory is reported as null rather than zero.',
      'Missing and invalid provenance are expected precondition rejections, not product crashes; they are reported separately from runtime failures.',
      'Preview cache is disabled (default draft export writes a new output); repeated runs do not reuse a previous export.',
      'Selective-batched cases opt in to shared-context batching only; selective-separate uses the default separate recaptures. Neither path overrides recorder pace (normal default). Compare batched vs separate medians in batchComparisons, not against historical runs that used fast pace.',
    ],
  };
}

function summarizeNested(rows, outer, inner) {
  const values = rows
    .map((row) => row[outer]?.[inner])
    .filter((value) => typeof value === 'number');
  if (values.length === 0) return null;
  const med = median(values);
  const min = Math.min(...values);
  const max = Math.max(...values);
  return {
    median: round(med),
    min: round(min),
    max: round(max),
    spreadPct: med > 0 ? round(((max - min) / med) * 100) : null,
  };
}

function renderMarkdown(report) {
  const lines = [
    '# Selective regeneration benchmark',
    '',
    `Generated: ${report.generatedAt} — commit \`${report.commit ?? 'unknown'}\``,
    '',
    `Repeats per condition: ${report.repeats}. ${report.environment.boundary}`,
    '',
    '## Summary',
    '',
    '| Condition | Approach | Runs | Outcome | Wall median (ms) | Spread | Capture median (ms) | Export median (ms) | Peak tree median (MB) | Recaptured / reused source frames (median) | Checks |',
    '| --------- | -------- | ---- | ------- | ---------------- | ------ | ------------------- | ------------------ | --------------------- | ------------------------------------------ | ------ |',
  ];
  for (const entry of report.cases) {
    const timing = entry.median;
    const checks = [];
    if (entry.checks.allDecoded === null) checks.push('no-output');
    else checks.push(entry.checks.allDecoded ? 'decoded' : 'decode-fail');
    if (entry.checks.allOutputs1080p !== null) {
      checks.push(entry.checks.allOutputs1080p ? '1920x1080' : 'dimension-mismatch');
    }
    checks.push(entry.checks.sourceUnchanged ? 'source-unchanged' : 'source-changed');
    if (entry.checks.reusedFrameDigestsVerified !== null) {
      checks.push(
        entry.checks.reusedFrameDigestsVerified ? 'reused-digests-ok' : 'reused-digest-mismatch',
      );
    }
    lines.push(
      `| ${entry.condition} | ${entry.approach} | ${entry.runs} | ${entry.outcomes.join(', ')} | ${timing.wallMs?.median ?? '–'} | ${timing.wallMs?.spreadPct ?? '–'}% | ${timing.captureMs?.median ?? '–'} | ${timing.exportMs?.median ?? '–'} | ${timing.peakTreeMB?.median ?? '–'} | ${timing.recapturedFrames?.median ?? '–'} / ${timing.reusedFrames?.median ?? '–'} | ${checks.join(', ')} |`,
    );
  }
  lines.push('', '## Selective versus full recapture', '');
  lines.push(
    '| Condition | Selective approach | Selective wall median (ms) | Full wall median (ms) | Saved (ms) | Saved (%) |',
    '| --------- | ----------------- | -------------------------- | --------------------- | ---------- | --------- |',
  );
  for (const row of report.comparison) {
    lines.push(
      `| ${row.condition} | ${row.selectiveApproach} | ${row.selectiveWallMedianMs ?? '–'} | ${row.fullWallMedianMs ?? '–'} | ${row.savedMs ?? '–'} | ${row.savedPct ?? '–'} |`,
    );
  }
  lines.push('', '## Individual results', '');
  for (const entry of report.cases) {
    lines.push(`### ${entry.condition} — ${entry.approach}`, '');
    if (entry.errors.length > 0) lines.push(`Records: ${entry.errors.join(' | ')}`, '');
    if (entry.planActions) lines.push(`Plan: ${entry.planActions.join(', ')}`, '');
    lines.push(
      '| Rep | Outcome | Wall (ms) | Discovery | Assess | Plan | Capture | Export | Peak tree (MB) | Output frames | Duration (s) | Decode |',
    );
    lines.push(
      '| --- | ------- | --------- | --------- | ------ | ---- | ------- | ------ | -------------- | ------------- | ------------ | ------ |',
    );
    for (const row of entry.individual) {
      lines.push(
        `| ${row.repetition} | ${row.outcome} | ${row.timings?.wallMs ?? '–'} | ${row.timings?.discoveryMs ?? '–'} | ${row.timings?.assessMs ?? '–'} | ${row.timings?.planMs ?? '–'} | ${row.timings?.captureMs ?? '–'} | ${row.timings?.exportMs ?? '–'} | ${row.memory?.peakTreeMB ?? '–'} | ${row.frames?.output ?? '–'} | ${row.output?.durationSeconds ?? '–'} | ${row.output ? (row.output.decodeOk ? 'ok' : 'failed') : '–'} |`,
      );
    }
    lines.push('');
  }
  lines.push('## Limits', '');
  for (const limit of report.limits) lines.push(`- ${limit}`);
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

const workerIndex = args.indexOf('--worker');
if (workerIndex >= 0) {
  const casePath = args[workerIndex + 1];
  const resultPath = args[workerIndex + 2];
  if (!casePath || !resultPath) {
    console.error('Usage: --worker <case.json> <result.json>');
    process.exit(2);
  }
  await runWorker(casePath, resultPath);
} else {
  await runParent();
}
