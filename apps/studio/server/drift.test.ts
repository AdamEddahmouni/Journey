import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BASE_COLORS,
  NAV_STEP,
  baseRunSpec,
  makeRun,
} from '../../../packages/core/src/drift/test-helpers.js';
import type {
  DriftBaselineDetailResponse,
  DriftCompareResponse,
  DriftRegenerationResponse,
  DriftRepairApplyResponse,
  DriftRepairPreviewResponse,
} from '../shared/types.js';
import { createStudioServer } from './app.js';

const host = { host: '127.0.0.1:4317' };
const environment = {
  environment: {
    engine: 'chromium 161',
    browserVersion: '161.0.0',
    deviceScaleFactor: 1,
    fonts: ['DejaVu Sans'],
    appRevision: null,
    fixtureSeed: null,
    recording: null,
    capture: null,
  },
};
const changedFrame = (x: number, y: number): [number, number, number] =>
  x >= 8 && x < 16 && y >= 8 && y < 16 ? [250, 250, 250] : [200, 100, 50];

describe('Studio drift workspace API', () => {
  let app: FastifyInstance | undefined;
  let directory: string | undefined;
  let token = '';

  async function setup(): Promise<FastifyInstance> {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-drift-'));
    const runsDir = join(directory, 'runs');
    const projectsDir = join(directory, 'projects');
    const driftDir = join(directory, 'drift');
    mkdirSync(runsDir, { recursive: true });
    makeRun(
      join(runsDir, 'baseline-run'),
      baseRunSpec({
        runId: 'baseline-run',
        manifestExtra: { ...environment },
      }),
    );
    makeRun(
      join(runsDir, 'clean-run'),
      baseRunSpec({ runId: 'clean-run', manifestExtra: { ...environment } }),
    );
    makeRun(
      join(runsDir, 'pixel-run'),
      baseRunSpec({
        runId: 'pixel-run',
        manifestExtra: { ...environment },
        frames: [
          { file: '001.png', tMs: 100, presentedAtMs: 100, paint: BASE_COLORS.page },
          { file: '002.png', tMs: 700, presentedAtMs: 700, paint: BASE_COLORS.navSettled },
          { file: '003.png', tMs: 1_400, presentedAtMs: 1_400, paint: changedFrame },
        ],
      }),
    );
    makeRun(
      join(runsDir, 'changed-run'),
      baseRunSpec({
        runId: 'changed-run',
        name: 'Drift fixture',
        manifestExtra: { ...environment },
        steps: [
          NAV_STEP,
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Old result' },
          },
        ],
        outcomes: [
          {
            stepId: 'step-002',
            status: 'failed',
            code: 'target-loss',
            reason: 'Timeout: could not resolve button "Old result".',
          },
        ],
        frames: [
          { file: '001.png', tMs: 100, presentedAtMs: 100, paint: BASE_COLORS.page },
          { file: '002.png', tMs: 700, presentedAtMs: 700, paint: BASE_COLORS.navSettled },
          { file: '003.png', tMs: 1_400, presentedAtMs: 1_400, paint: changedFrame },
        ],
      }),
    );
    makeRun(
      join(runsDir, 'mismatch-run'),
      baseRunSpec({
        runId: 'mismatch-run',
        manifestExtra: {
          environment: {
            engine: 'chromium 162',
            browserVersion: '162.0.0',
            deviceScaleFactor: 1,
            fonts: ['DejaVu Sans'],
            appRevision: null,
            fixtureSeed: null,
            recording: null,
            capture: null,
          },
        },
      }),
    );

    app = await createStudioServer({
      port: 4317,
      runsDir,
      projectsDir,
      driftDir,
      uiDir: join(directory, 'missing-ui'),
    });
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    token = (session.json() as { token: string }).token;
    return app;
  }

  afterEach(async () => {
    if (app) await app.close();
    app = undefined;
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
    token = '';
  });

  const get = async (url: string) => {
    const response = await app!.inject({ method: 'GET', url, headers: host });
    return response;
  };
  const post = async (url: string, payload: unknown) =>
    app!.inject({
      method: 'POST',
      url,
      headers: { ...host, 'x-journey-token': token },
      payload: payload as Record<string, unknown>,
    });
  const createBaseline = async (baselineId = 'main', runId = 'baseline-run') =>
    post('/api/drift/baselines', { baselineId, runId });

  it('creates, lists and inspects baselines and refuses confirmation-free mutations', async () => {
    const instance = await setup();
    expect((await get('/api/drift/baselines')).json()).toEqual({ baselines: [] });

    const unauthenticated = await instance.inject({
      method: 'POST',
      url: '/api/drift/baselines',
      headers: host,
      payload: { baselineId: 'main', runId: 'baseline-run' },
    });
    expect(unauthenticated.statusCode).toBe(403);

    const created = await createBaseline();
    expect(created.statusCode).toBe(201);
    const detail = created.json() as DriftBaselineDetailResponse;
    expect(detail.summary).toMatchObject({
      id: 'main',
      sourceRunId: 'baseline-run',
      stepCount: 2,
      reviewCount: 0,
      canRollback: false,
      appRevision: null,
    });
    expect(detail.history).toEqual([]);
    expect(detail.baseline.steps.map((step) => step.stepId)).toEqual(['step-001', 'step-002']);

    const list = (await get('/api/drift/baselines')).json() as {
      baselines: Array<{ id: string; digest: string }>;
    };
    expect(list.baselines).toHaveLength(1);
    expect(list.baselines[0]).toMatchObject({ id: 'main', digest: detail.baseline.digest });

    expect((await createBaseline()).statusCode).toBe(409);
    expect((await createBaseline('../escape')).statusCode).toBe(400);
    expect((await createBaseline('main', '../baseline-run')).statusCode).toBe(400);
    expect((await createBaseline('main', 'missing-run')).statusCode).toBe(404);

    const reopened = (await get('/api/drift/baselines/main')).json() as DriftBaselineDetailResponse;
    expect(reopened.baseline.digest).toBe(detail.baseline.digest);
    expect(reopened.baseline.metadata.engine).toBe('chromium 161');
    expect((await get('/api/drift/baselines/missing')).statusCode).toBe(404);
    expect((await get('/api/drift/baselines/..%2Fescape')).statusCode).toBe(400);

    // A symlinked entry inside the baselines root is never followed.
    const outside = join(directory!, 'outside-baseline');
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(directory!, 'drift', 'baselines', 'linked'));
    expect((await get('/api/drift/baselines/linked')).statusCode).toBe(404);
    expect((await get('/api/drift/baselines/linked/steps/step-001/frame')).statusCode).toBe(404);
  });

  it('compares runs, serves contained frames and computes visual regions with masks', async () => {
    await setup();
    await createBaseline();
    const body = await post('/api/drift/baselines/main/compare', { runId: 'clean-run' });
    expect(body.statusCode).toBe(200);
    const clean = body.json() as DriftCompareResponse;
    expect(clean.comparison.ok).toBe(true);
    expect(clean.comparison.classification).toBe('pass');
    expect(clean.visuals).toHaveLength(2);
    expect(clean.visuals[0]).toMatchObject({
      stepId: 'step-001',
      visual: { changedPixelCount: 0, regions: [] },
      error: null,
    });
    expect(clean.visuals[0]!.beforeUrl).toContain('/api/drift/baselines/main/steps/step-001/frame');
    expect(clean.visuals[0]!.afterUrl).toContain('/api/runs/clean-run/frames/002.png');
    // Server-internal absolute directories never reach the UI payload.
    expect(body.body).not.toContain(directory!);
    expect(clean.comparison.rerunCommand).not.toContain(directory!);

    const baselineFrame = await get('/api/drift/baselines/main/steps/step-001/frame');
    expect(baselineFrame.statusCode).toBe(200);
    expect(baselineFrame.headers['content-type']).toContain('image/png');
    expect(baselineFrame.rawPayload.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const runFrame = await get('/api/runs/clean-run/frames/003.png');
    expect(runFrame.statusCode).toBe(200);
    expect(runFrame.headers['content-type']).toContain('image/png');
    expect((await get('/api/runs/clean-run/frames/..%2Frun.json')).statusCode).toBe(404);
    expect((await get('/api/drift/baselines/main/steps/step-999/frame')).statusCode).toBe(404);
    expect((await post('/api/drift/baselines/main/compare', { runId: 'missing' })).statusCode).toBe(
      404,
    );

    const pixelResponse = await post('/api/drift/baselines/main/compare', { runId: 'pixel-run' });
    expect(pixelResponse.statusCode).toBe(200);
    const pixel = pixelResponse.json() as DriftCompareResponse;
    expect(pixel.comparison.classification).toBe('cosmetic-difference');
    const pixelStep = pixel.visuals.find((visual) => visual.stepId === 'step-002')!;
    expect(pixelStep.visual).not.toBeNull();
    expect(pixelStep.visual!.changedPixelCount).toBe(64);
    expect(pixelStep.visual!.regions).toHaveLength(1);
    expect(pixelStep.visual!.regions[0]).toMatchObject({
      x: 8,
      y: 8,
      width: 8,
      height: 8,
      changedPixels: 64,
    });

    // A reviewed mask over the volatile region makes the pixel difference pass.
    const maskedResponse = await post('/api/drift/baselines/main/compare', {
      runId: 'pixel-run',
      masks: [{ id: 'clock', reason: 'live clock', x: 8, y: 8, width: 8, height: 8 }],
    });
    expect(maskedResponse.statusCode).toBe(200);
    const masked = maskedResponse.json() as DriftCompareResponse;
    expect(masked.comparison.classification).toBe('pass');
    expect(masked.comparison.maskedAreaRatio).toBeGreaterThan(0);
    expect(masked.comparison.masks).toEqual([
      { id: 'clock', reason: 'live clock', x: 8, y: 8, width: 8, height: 8 },
    ]);

    // Masks over the reviewed area cap or malformed masks are refused.
    const overCap = await post('/api/drift/baselines/main/compare', {
      runId: 'pixel-run',
      masks: [{ id: 'huge', reason: 'too much', x: 0, y: 0, width: 64, height: 36 }],
    });
    expect(overCap.statusCode).toBe(400);
    expect(overCap.json()).toMatchObject({ code: 'mask.area-exceeded' });
    expect(
      (
        await post('/api/drift/baselines/main/compare', {
          runId: 'pixel-run',
          masks: [{ id: 'bad', reason: '', x: 0, y: 0, width: 1, height: 1 }],
        })
      ).statusCode,
    ).toBe(400);

    const changedResponse = await post('/api/drift/baselines/main/compare', {
      runId: 'changed-run',
    });
    const changed = changedResponse.json() as DriftCompareResponse;
    expect(changed.comparison.classification).toBe('target-loss');
    expect(changed.comparison.alignment.targetChangedStepIds).toContain('step-002');
    expect(changed.comparison.differences[1]!.outcome).toMatchObject({
      status: 'failed',
      code: 'target-loss',
    });

    // Masking pixels cannot conceal a semantic/outcome failure.
    const maskedFailure = await post('/api/drift/baselines/main/compare', {
      runId: 'changed-run',
      masks: [{ id: 'volatile', reason: 'volatile region', x: 8, y: 8, width: 8, height: 8 }],
    });
    expect(maskedFailure.statusCode).toBe(200);
    const maskedChanged = maskedFailure.json() as DriftCompareResponse;
    expect(maskedChanged.comparison.classification).toBe('target-loss');
    expect(maskedChanged.comparison.alignment.targetChangedStepIds).toContain('step-002');
    expect(
      maskedChanged.visuals.find((visual) => visual.stepId === 'step-002')?.visual
        ?.changedPixelCount,
    ).toBe(0);
  });

  it('previews and applies a confirmed repair without touching the source run', async () => {
    await setup();
    await createBaseline();
    const preview = await post('/api/drift/baselines/main/repair/preview', {
      runId: 'changed-run',
      stepId: 'step-002',
      baselineStepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      reason: 'The button was renamed.',
    });
    expect(preview.statusCode).toBe(200);
    const { proposal } = preview.json() as DriftRepairPreviewResponse;
    expect(proposal.stepId).toBe('step-002');
    expect(proposal.changes).toEqual([
      {
        field: 'target',
        before: { strategy: 'role', role: 'button', name: 'Old result' },
        after: { strategy: 'role', role: 'button', name: 'View result' },
      },
    ]);
    expect(proposal.unifiedDiff).toContain('Old result');
    expect(proposal.unifiedDiff).toContain('View result');
    expect(proposal.observedFailure).toMatchObject({ status: 'failed', code: 'target-loss' });
    expect(existsSync(join(directory!, 'drift', 'repairs'))).toBe(false);

    const unconfirmed = await post('/api/drift/baselines/main/repairs', {
      runId: 'changed-run',
      proposal,
    });
    expect(unconfirmed.statusCode).toBe(409);
    expect(unconfirmed.json()).toMatchObject({ requiresConfirmation: true });
    expect(existsSync(join(directory!, 'drift', 'repairs'))).toBe(false);

    const appliedResponse = await post('/api/drift/baselines/main/repairs', {
      runId: 'changed-run',
      proposal,
      reviewer: 'Studio Reviewer',
      confirmApply: true,
    });
    expect(appliedResponse.statusCode).toBe(201);
    const applied = appliedResponse.json() as DriftRepairApplyResponse;
    expect(applied.projectName).toBe('Drift fixture');
    expect(applied.repairCount).toBe(1);
    expect(applied.project.steps[1]).toMatchObject({
      id: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
    });
    expect(applied.backupFile).toBeNull();
    const sourceProject = JSON.parse(
      readFileSync(join(directory!, 'runs', 'changed-run', 'demo.journey.json'), 'utf8'),
    ) as { steps: Array<{ target?: { name?: string } }> };
    expect(sourceProject.steps[1]!.target?.name).toBe('Old result');
    expect(appliedResponse.body).not.toContain(directory!);

    const detail = (await get('/api/drift/baselines/main')).json() as DriftBaselineDetailResponse;
    expect(detail.repairs).toHaveLength(1);
    expect(detail.repairs[0]).toMatchObject({
      outputId: applied.outputId,
      projectName: 'Drift fixture',
    });
    expect(detail.repairs[0]!.repairs[0]).toMatchObject({
      action: 'apply',
      reviewer: 'Studio Reviewer',
      stepId: 'step-002',
    });
    const listed = (await get('/api/drift/baselines/main/repairs')).json() as {
      repairs: unknown[];
    };
    expect(listed.repairs).toHaveLength(1);

    // A stale proposal fails after the source project changes.
    const projectPath = join(directory!, 'runs', 'changed-run', 'demo.journey.json');
    const document = JSON.parse(readFileSync(projectPath, 'utf8')) as {
      name: string;
      steps: Array<Record<string, unknown>>;
    };
    writeFileSync(projectPath, JSON.stringify({ ...document, name: 'Edited after preview' }));
    const stale = await post('/api/drift/baselines/main/repairs', {
      runId: 'changed-run',
      proposal,
      confirmApply: true,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'repair.stale-proposal' });
  });

  it('requires confirmation for acceptance and rollback and records environment overrides', async () => {
    await setup();
    const created = await createBaseline();
    const originalDigest = (created.json() as DriftBaselineDetailResponse).baseline.digest;

    const unconfirmed = await post('/api/drift/baselines/main/accept', {
      runId: 'clean-run',
      reviewer: 'Reviewer',
    });
    expect(unconfirmed.statusCode).toBe(409);
    expect(unconfirmed.json()).toMatchObject({ requiresConfirmation: true });

    const missingReviewer = await post('/api/drift/baselines/main/accept', {
      runId: 'clean-run',
      reviewer: '',
      confirmReplace: true,
    });
    expect(missingReviewer.statusCode).toBe(400);

    // A changed engine/browser is an environment mismatch unless explicitly overridden.
    const refused = await post('/api/drift/baselines/main/accept', {
      runId: 'mismatch-run',
      reviewer: 'Reviewer',
      confirmReplace: true,
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'baseline.environment-mismatch' });

    const acceptedResponse = await post('/api/drift/baselines/main/accept', {
      runId: 'mismatch-run',
      reviewer: 'Reviewer',
      note: 'Browser upgrade reviewed',
      confirmReplace: true,
      allowEnvironmentMismatch: true,
    });
    expect(acceptedResponse.statusCode).toBe(200);
    const accepted = acceptedResponse.json() as {
      summary: { digest: string; reviewCount: number; canRollback: boolean };
      review: { action: string; reviewer: string; environmentOverrideUsed?: boolean };
      mismatches: Array<{ field: string }>;
    };
    expect(accepted.summary.digest).not.toBe(originalDigest);
    expect(accepted.summary).toMatchObject({ reviewCount: 1, canRollback: true });
    expect(accepted.review).toMatchObject({
      action: 'accept',
      reviewer: 'Reviewer',
      environmentOverrideUsed: true,
    });
    expect(accepted.mismatches.map((entry) => entry.field)).toEqual(
      expect.arrayContaining(['engine', 'browserVersion']),
    );

    const history = (await get('/api/drift/baselines/main')).json() as DriftBaselineDetailResponse;
    expect(history.history).toHaveLength(1);
    expect(history.canRollback).toBe(true);

    expect(
      (await post('/api/drift/baselines/main/rollback', { reviewer: 'Reviewer' })).statusCode,
    ).toBe(409);
    const rolledBack = await post('/api/drift/baselines/main/rollback', {
      reviewer: 'Reviewer',
      confirmRollback: true,
    });
    expect(rolledBack.statusCode).toBe(200);
    const rollback = rolledBack.json() as {
      summary: { digest: string; canRollback: boolean; reviewCount: number };
      review: { action: string };
    };
    expect(rollback.summary).toMatchObject({
      digest: originalDigest,
      canRollback: false,
      reviewCount: 2,
    });
    expect(rollback.review.action).toBe('rollback');

    const emptyBackup = await post('/api/drift/baselines/main/rollback', {
      confirmRollback: true,
    });
    expect(emptyBackup.statusCode).toBe(409);
    expect(emptyBackup.json()).toMatchObject({ code: 'baseline.no-backup' });
  });

  it('validates regeneration requests and serves recorded regeneration results', async () => {
    await setup();
    await createBaseline();
    expect(
      (
        await post('/api/drift/baselines/main/regenerate', {
          sourceRunId: 'changed-run',
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post('/api/drift/baselines/main/regenerate', {
          sourceRunId: 'missing-run',
          confirmRegenerate: true,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await post('/api/drift/baselines/missing/regenerate', {
          sourceRunId: 'changed-run',
          confirmRegenerate: true,
        })
      ).statusCode,
    ).toBe(404);
    // Seed a completed regeneration run and its workspace link, then inspect it.
    const runDir = join(directory!, 'runs', 'drift-seeded-1');
    mkdirSync(runDir, { recursive: true });
    const record = {
      schemaVersion: 1,
      kind: 'journey.drift.regeneration',
      createdAt: '2026-12-30T10:00:00.000Z',
      mode: 'selective',
      plan: {
        schemaVersion: 1,
        kind: 'journey.drift.regeneration-plan',
        mode: 'selective',
        sourceRunId: 'changed-run',
        sourceProjectDigest: null,
        projectDigest: 'a'.repeat(64),
        affectedStepIds: ['step-002'],
        scenes: [],
        ranges: [],
        reusedSceneIds: ['summary'],
        recapturedSceneIds: ['detail'],
        rebuilt: ['frames'],
        mediaCacheIdentity: 'b'.repeat(64),
        reasons: ['step-changed'],
      },
      source: { runId: 'changed-run', projectDigest: 'a'.repeat(64) },
      output: {
        run: 'drift-seeded-1',
        video: 'demo.mp4',
        durationMs: 4_200,
        output: { width: 1920, height: 1080, fps: 30, frames: 126 },
      },
      timings: {
        totalMs: 8_000,
        captureMs: 3_000,
        exportMs: 4_500,
        renderMs: 4_000,
        encodeMs: 800,
        reusedFrames: 3,
        recapturedFrames: 2,
        reusedEvents: 2,
        recapturedEvents: 3,
        recapturedScenes: ['detail'],
      },
      fallbackReason: null,
    };
    writeFileSync(join(runDir, 'regeneration.json'), JSON.stringify(record));
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'drift-seeded-1',
        createdAt: '2026-12-30T10:00:05.000Z',
        status: 'completed',
        project: 'demo.journey.json',
        video: 'demo.mp4',
        durationMs: 4_200,
        frames: 126,
        viewport: { width: 1920, height: 1080 },
        output: { width: 1920, height: 1080, fps: 30, frames: 126 },
      }),
    );
    const links = join(directory!, 'drift', 'regenerations');
    mkdirSync(links, { recursive: true });
    writeFileSync(
      join(links, 'drift-seeded-1.json'),
      JSON.stringify({
        schemaVersion: 1,
        baselineId: 'main',
        sourceRunId: 'changed-run',
        runId: 'drift-seeded-1',
        createdAt: '2026-12-30T10:00:05.000Z',
        projectName: 'Repaired demo',
        repaired: true,
      }),
    );
    const inspected = await get('/api/drift/regenerations/drift-seeded-1');
    expect(inspected.statusCode).toBe(200);
    const result = inspected.json() as DriftRegenerationResponse;
    expect(result.regeneration).toMatchObject({
      runId: 'drift-seeded-1',
      baselineId: 'main',
      sourceRunId: 'changed-run',
      projectName: 'Repaired demo',
      mode: 'selective',
      reusedSceneIds: ['summary'],
      recapturedSceneIds: ['detail'],
      videoUrl: '/api/runs/drift-seeded-1/video',
      durationMs: 4_200,
      frames: 126,
      repaired: true,
    });
    expect(result.plan.mediaCacheIdentity).toMatch(/^[a-f0-9]{64}$/);
    const listed = (await get('/api/drift/regenerations')).json() as {
      regenerations: Array<{ runId: string }>;
    };
    expect(listed.regenerations.map((entry) => entry.runId)).toContain('drift-seeded-1');
    expect((await get('/api/drift/regenerations/missing')).statusCode).toBe(404);
    expect((await get('/api/drift/regenerations/..%2Fescape')).statusCode).toBe(404);
  });
});
