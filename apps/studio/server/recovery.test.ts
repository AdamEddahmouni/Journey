import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listRuns } from '@journey/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunSummary } from '../shared/types.js';
import { createStudioServer } from './app.js';

const host = { host: '127.0.0.1:4317' };

const project = {
  schemaVersion: 1,
  name: 'Recovery project',
  target: { url: 'http://127.0.0.1:1' },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    { id: 'step-001', action: 'navigate', url: 'http://127.0.0.1:1' },
    {
      id: 'step-002',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Save' },
    },
  ],
};

const step = { index: 1, id: 'step-002', action: 'click', target: 'button "Save"' };

const ambiguousFailure = {
  code: 'AMBIGUOUS_TARGET',
  stage: 'capture',
  message: 'Run stopped: ambiguous target button "Save" resolved to 2 elements; refusing to guess.',
  retryable: false,
  dispatchUncertain: false,
  ambiguous: true,
  priorInteractions: false,
  step,
  candidates: ['Save in form: Billing', 'Save in form: Profile'],
};

const uncertainFailure = {
  code: 'TARGET_NOT_FOUND',
  stage: 'capture',
  message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
  retryable: false,
  dispatchUncertain: true,
  ambiguous: false,
  priorInteractions: false,
  step,
};

const retryableFailure = {
  code: 'TARGET_NOT_FOUND',
  stage: 'capture',
  message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
  retryable: true,
  dispatchUncertain: false,
  ambiguous: false,
  priorInteractions: false,
  step,
};

const priorInteractionFailure = {
  code: 'TARGET_NOT_FOUND',
  stage: 'capture',
  message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
  retryable: false,
  dispatchUncertain: false,
  ambiguous: false,
  priorInteractions: true,
  step,
};

const exportFailure = {
  code: 'EXPORT_FAILED',
  stage: 'export',
  message: 'FFmpeg exited with code 1.',
  retryable: true,
  dispatchUncertain: false,
  ambiguous: false,
};

const recordingSnapshot = {
  schemaVersion: 1,
  theme: 'light',
  pace: 'fast',
  headed: false,
  viewport: { width: 1_280, height: 720 },
  deviceScaleFactor: 1.5,
  guard: { noSideEffects: true },
  output: { skipExport: true, format: 'mp4' },
  sensitivePermissions: {
    allowConsequentialActions: true,
    allowRequests: true,
    storageState: true,
  },
};

describe('run failure recovery', () => {
  let app: FastifyInstance;
  let directory: string;
  let runsDir: string;
  let token: string;

  const createRun = (
    id: string,
    createdAt: string,
    options: {
      failure?: unknown;
      project?: unknown;
      projectFile?: boolean;
      failureStage?: string;
      recording?: unknown;
    },
  ): void => {
    const runDir = join(runsDir, id);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id,
        createdAt,
        status: 'failed',
        project: 'demo.journey.json',
        video: null,
        durationMs: null,
        frames: 0,
        viewport: { width: 1_920, height: 1_080 },
        failureStage: options.failureStage ?? 'capture',
        error: 'failed',
        ...(options.recording === undefined ? {} : { recording: options.recording }),
        ...(options.failure === undefined ? {} : { failure: options.failure }),
      }),
    );
    if (options.projectFile !== false) {
      writeFileSync(join(runDir, 'demo.journey.json'), JSON.stringify(options.project ?? project));
    }
  };

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-recovery-'));
    runsDir = join(directory, 'runs');
    createRun('ambiguous', '2026-01-01T00:00:00.000Z', { failure: ambiguousFailure });
    createRun('uncertain', '2026-01-02T00:00:00.000Z', { failure: uncertainFailure });
    createRun('retryable', '2026-01-03T00:00:00.000Z', { failure: retryableFailure });
    createRun('export-failed', '2026-01-04T00:00:00.000Z', {
      failure: exportFailure,
      failureStage: 'export',
    });
    createRun('legacy', '2026-01-05T00:00:00.000Z', {});
    createRun('malformed', '2026-01-06T00:00:00.000Z', {
      failure: { ...retryableFailure, code: 'NOT_A_CODE' },
    });
    createRun('no-project', '2026-01-07T00:00:00.000Z', {
      failure: retryableFailure,
      projectFile: false,
    });
    createRun('desktop', '2026-01-08T00:00:00.000Z', {
      failure: retryableFailure,
      project: { schemaVersion: 2, kind: 'desktop', name: 'Desktop projection' },
    });
    createRun('prior-interactions', '2026-01-11T00:00:00.000Z', {
      failure: priorInteractionFailure,
    });
    createRun('replay-options', '2026-01-12T00:00:00.000Z', {
      failure: priorInteractionFailure,
      recording: recordingSnapshot,
    });
    // A shared or crafted run folder that links its project to a file outside
    // the run must never expose that file through Studio.
    writeFileSync(join(directory, 'outside-project.json'), JSON.stringify(project));
    createRun('linked-project', '2026-01-09T00:00:00.000Z', { failure: retryableFailure });
    const linkedProject = join(runsDir, 'linked-project', 'demo.journey.json');
    unlinkSync(linkedProject);
    symlinkSync(join(directory, 'outside-project.json'), linkedProject, 'file');
    createRun('linked-run', '2026-01-10T00:00:00.000Z', { failure: retryableFailure });
    const outsideRun = join(directory, 'outside-run');
    mkdirSync(outsideRun, { recursive: true });
    writeFileSync(
      join(outsideRun, 'run.json'),
      readFileSync(join(runsDir, 'linked-run', 'run.json')),
    );
    writeFileSync(join(outsideRun, 'demo.journey.json'), JSON.stringify(project));
    rmSync(join(runsDir, 'linked-run'), { recursive: true, force: true });
    symlinkSync(
      outsideRun,
      join(runsDir, 'linked-run'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    app = await createStudioServer({
      port: 4317,
      runsDir,
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
    });
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    token = (session.json() as { token: string }).token;
  });

  afterAll(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const listedRuns = async (): Promise<RunSummary[]> => {
    const response = await app.inject({ method: 'GET', url: '/api/runs', headers: host });
    return (response.json() as { runs: RunSummary[] }).runs;
  };

  const retry = (id: string, withToken = true, payload: unknown = {}) =>
    app.inject({
      method: 'POST',
      url: `/api/runs/${encodeURIComponent(id)}/retry`,
      headers: withToken ? { ...host, 'x-journey-token': token } : host,
      payload,
    });

  it('lists structured failures with a recovery plan and no retry for ambiguous targets', async () => {
    const runs = await listedRuns();
    const ambiguous = runs.find((run) => run.id === 'ambiguous');
    expect(ambiguous?.failure?.code).toBe('AMBIGUOUS_TARGET');
    expect(ambiguous?.recovery?.options.map((option) => option.action)).toEqual([
      'select-target',
      'edit-step',
      'replan',
      'open-project',
    ]);
    const select = ambiguous?.recovery?.options.find((option) => option.action === 'select-target');
    expect(select?.requiresUserChoice).toBe(true);
    expect(select?.candidates).toEqual(['Save in form: Billing', 'Save in form: Profile']);
    expect(ambiguous?.recovery?.blocked.find((block) => block.action === 'retry')?.reason).toMatch(
      /matches several controls/,
    );
  });

  it('blocks retry when the failure record says the dispatch is uncertain', async () => {
    const runs = await listedRuns();
    const uncertain = runs.find((run) => run.id === 'uncertain');
    expect(uncertain?.failure?.dispatchUncertain).toBe(true);
    expect(uncertain?.recovery?.options.map((option) => option.action)).not.toContain('retry');
    expect(uncertain?.recovery?.blocked.find((block) => block.action === 'retry')?.reason).toMatch(
      /may already have reached the page/,
    );
  });

  it('offers retry only for a safe failure and re-export for an export failure', async () => {
    const runs = await listedRuns();
    const retryable = runs.find((run) => run.id === 'retryable');
    expect(retryable?.recovery?.options.map((option) => option.action)).toContain('retry');
    const failedExport = runs.find((run) => run.id === 'export-failed');
    expect(failedExport?.recovery?.options.map((option) => option.action)).toContain('re-export');
    expect(failedExport?.recovery?.options.map((option) => option.action)).not.toContain('retry');
  });

  it('refuses a retry when the failure is ambiguous, uncertain, legacy or export-only', async () => {
    for (const [id, pattern] of [
      ['ambiguous', /matches several controls/],
      ['uncertain', /may already have reached the page/],
      ['legacy', /no structured failure record/],
      ['export-failed', /re-export/],
    ] as const) {
      const response = await retry(id);
      expect(response.statusCode, id).toBe(409);
      expect((response.json() as { error: string }).error).toMatch(pattern);
    }
    const jobs = await app.inject({ method: 'GET', url: '/api/jobs', headers: host });
    expect((jobs.json() as { jobs: unknown[] }).jobs).toHaveLength(0);
  });

  it('requires the session token for retry and ignores a malformed failure record', async () => {
    expect((await retry('retryable', false)).statusCode).toBe(403);
    const response = await retry('malformed');
    expect(response.statusCode).toBe(404);
    const traversal = await retry('../../package');
    expect(traversal.statusCode).toBe(404);
  });

  it('serves the stored browser project for opening and replanning', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/runs/ambiguous/project',
      headers: host,
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { project: { name: string } }).project.name).toBe(
      'Recovery project',
    );
    expect(
      (await app.inject({ method: 'GET', url: '/api/runs/missing/project', headers: host }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/api/runs/no-project/project', headers: host }))
        .statusCode,
    ).toBe(404);
    // A desktop projection is playback data: it is never re-run from Studio.
    const desktop = await app.inject({
      method: 'GET',
      url: '/api/runs/desktop/project',
      headers: host,
    });
    expect(desktop.statusCode).toBe(400);
  });

  it('rejects a stored project reached through a symlink and does not list a linked run folder', async () => {
    const projectResponse = await app.inject({
      method: 'GET',
      url: '/api/runs/linked-project/project',
      headers: host,
    });
    expect(projectResponse.statusCode).toBe(404);
    expect((await retry('linked-project')).statusCode).toBe(409);
    const runs = await listedRuns();
    expect(runs.map((run) => run.id)).not.toContain('linked-run');
    const linkedRun = await app.inject({
      method: 'GET',
      url: '/api/runs/linked-run/project',
      headers: host,
    });
    expect(linkedRun.statusCode).toBe(404);
    const jobs = await app.inject({ method: 'GET', url: '/api/jobs', headers: host });
    expect((jobs.json() as { jobs: unknown[] }).jobs).toHaveLength(0);
  });

  it('starts a record job for a safe retryable failure and refuses a missing project', async () => {
    const blocked = await retry('no-project');
    expect(blocked.statusCode).toBe(409);

    const response = await retry('retryable');
    expect(response.statusCode).toBe(202);
    const { jobId } = response.json() as { jobId: string };
    expect(typeof jobId).toBe('string');

    // The job may fail quickly (the project targets a closed port) or be
    // cancelled here; either way it must finish and remain a record job.
    await expect
      .poll(
        async () => {
          const job = await app.inject({
            method: 'GET',
            url: `/api/jobs/${jobId}`,
            headers: host,
          });
          return (job.json() as { status: string }).status;
        },
        { timeout: 20_000 },
      )
      .not.toBe('running');
    const job = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}`, headers: host });
    expect(job.json()).toMatchObject({ kind: 'record', status: 'failed' });
    const jobs = await app.inject({ method: 'GET', url: '/api/jobs', headers: host });
    const list = (jobs.json() as { jobs: Array<{ id: string; kind: string }> }).jobs;
    expect(list.find((entry) => entry.id === jobId)?.kind).toBe('record');
  }, 60_000);
  it('requires explicit confirmation for a fresh replay after earlier interactions', async () => {
    const beforeJobs = (
      (await app.inject({ method: 'GET', url: '/api/jobs', headers: host })).json() as {
        jobs: unknown[];
      }
    ).jobs.length;
    const runs = await listedRuns();
    const prior = runs.find((run) => run.id === 'prior-interactions');
    expect(prior?.recovery?.options.map((option) => option.action)).not.toContain('retry');
    const replay = prior?.recovery?.options.find((option) => option.action === 'fresh-replay');
    expect(replay).toMatchObject({
      label: 'Start fresh replay from step 1',
      requiresUserChoice: true,
    });
    expect(prior?.recovery?.blocked.find((block) => block.action === 'retry')?.reason).toMatch(
      /Earlier completed steps may have changed/,
    );

    const unconfirmed = await retry('prior-interactions');
    expect(unconfirmed.statusCode).toBe(409);
    expect(unconfirmed.json()).toMatchObject({ requiresConfirmation: true });
    expect((unconfirmed.json() as { error: string }).error).toMatch(/Confirm the fresh replay/);
    const refused = await retry('prior-interactions', true, { confirmFreshReplay: false });
    expect(refused.statusCode).toBe(409);
    const jobs = await app.inject({ method: 'GET', url: '/api/jobs', headers: host });
    expect((jobs.json() as { jobs: unknown[] }).jobs).toHaveLength(beforeJobs);
  });

  it('starts a confirmed fresh replay and rejects a malformed confirmation body', async () => {
    const malformed = await retry('prior-interactions', true, { confirmFreshReplay: 'yes' });
    expect(malformed.statusCode).toBe(400);
    const response = await retry('prior-interactions', true, { confirmFreshReplay: true });
    expect(response.statusCode).toBe(202);
    const { jobId } = response.json() as { jobId: string };
    await expect
      .poll(
        async () => {
          const job = await app.inject({
            method: 'GET',
            url: `/api/jobs/${jobId}`,
            headers: host,
          });
          return (job.json() as { status: string }).status;
        },
        { timeout: 20_000 },
      )
      .not.toBe('running');
  }, 60_000);

  const waitForJob = async (jobId: string): Promise<void> => {
    await expect
      .poll(
        async () => {
          const job = await app.inject({
            method: 'GET',
            url: `/api/jobs/${jobId}`,
            headers: host,
          });
          return (job.json() as { status: string }).status;
        },
        { timeout: 20_000 },
      )
      .not.toBe('running');
  };

  const jobCount = async (): Promise<number> => {
    const jobs = await app.inject({ method: 'GET', url: '/api/jobs', headers: host });
    return (jobs.json() as { jobs: unknown[] }).jobs.length;
  };

  it('exposes the stored safe recording options on the run summary', async () => {
    const runs = await listedRuns();
    expect(runs.find((run) => run.id === 'replay-options')?.recording).toEqual(recordingSnapshot);
  });

  it('preserves safe recording options and resets sensitive permissions on confirmed fresh replay', async () => {
    const beforeRuns = new Set(listRuns(runsDir).map((run) => run.id));
    const beforeJobs = await jobCount();
    const response = await retry('replay-options', true, { confirmFreshReplay: true });
    expect(response.statusCode).toBe(202);
    const { jobId } = response.json() as { jobId: string };
    await waitForJob(jobId);
    expect(await jobCount()).toBe(beforeJobs + 1);

    const created = listRuns(runsDir).filter((run) => !beforeRuns.has(run.id));
    expect(created).toHaveLength(1);
    expect(created[0]?.recording).toEqual({
      schemaVersion: 1,
      theme: 'light',
      pace: 'fast',
      headed: false,
      viewport: { width: 1_280, height: 720 },
      deviceScaleFactor: 1.5,
      guard: { noSideEffects: true },
      output: { skipExport: true, format: 'mp4' },
      sensitivePermissions: {
        allowConsequentialActions: false,
        allowRequests: false,
        storageState: false,
      },
    });
  }, 60_000);

  it('requires renewed confirmation before granting consequential actions on retry', async () => {
    const beforeRuns = new Set(listRuns(runsDir).map((run) => run.id));
    const beforeJobs = await jobCount();
    const unconfirmed = await retry('replay-options', true, {
      confirmFreshReplay: true,
      allowConsequentialActions: true,
    });
    expect(unconfirmed.statusCode).toBe(409);
    expect(unconfirmed.json()).toMatchObject({
      code: 'PERMISSION_CONFIRMATION_REQUIRED',
      requiresPermissionConfirmation: true,
    });
    expect((unconfirmed.json() as { error: string }).error).toMatch(
      /renewed explicit confirmation/,
    );
    const malformed = await retry('replay-options', true, {
      confirmFreshReplay: true,
      confirmRenewedPermissions: true,
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({ code: 'INVALID_PERMISSION_RENEWAL' });
    expect(await jobCount()).toBe(beforeJobs);
    expect(listRuns(runsDir).filter((run) => !beforeRuns.has(run.id))).toHaveLength(0);

    const renewed = await retry('replay-options', true, {
      confirmFreshReplay: true,
      allowConsequentialActions: true,
      confirmRenewedPermissions: true,
    });
    expect(renewed.statusCode).toBe(202);
    const { jobId } = renewed.json() as { jobId: string };
    await waitForJob(jobId);
    expect(await jobCount()).toBe(beforeJobs + 1);
    const created = listRuns(runsDir).filter((run) => !beforeRuns.has(run.id));
    expect(created).toHaveLength(1);
    expect(created[0]?.recording).toEqual({
      schemaVersion: 1,
      theme: 'light',
      pace: 'fast',
      headed: false,
      viewport: { width: 1_280, height: 720 },
      deviceScaleFactor: 1.5,
      guard: { noSideEffects: true },
      output: { skipExport: true, format: 'mp4' },
      sensitivePermissions: {
        allowConsequentialActions: true,
        allowRequests: false,
        storageState: false,
      },
    });
  }, 60_000);
});
