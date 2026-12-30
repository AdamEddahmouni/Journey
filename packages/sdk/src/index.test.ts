import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BASE_COLORS,
  baseRunSpec,
  makeRun,
  type Paint,
} from '../../core/src/drift/test-helpers.js';
import {
  CORE_VERSION,
  PRESENTATION_PRESETS,
  SdkCancelledError,
  SdkConfirmationError,
  SdkError,
  SdkValidationError,
  createJourney,
  isSdkError,
  projectSchema,
  type BatchReport,
  type JourneyProject,
  type RecordResult,
  type SdkEvent,
} from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-sdk-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function projectInput(overrides: Partial<JourneyProject> = {}): JourneyProject {
  return projectSchema.parse({
    schemaVersion: 1,
    name: 'SDK fixture',
    target: { url: 'http://app.test/' },
    presentation: {
      width: 1920,
      height: 1080,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
    },
    steps: [
      { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Show result' },
      },
      {
        id: 'step-003',
        action: 'assert',
        target: { strategy: 'css', selector: '#result' },
        text: 'Ready',
      },
      { id: 'step-004', action: 'wait', durationMs: 300 },
    ],
    ...overrides,
  });
}

function writeProjectFile(dir: string, name = 'demo.journey.json'): string {
  const path = join(dir, name);
  writeFileSync(path, `${JSON.stringify(projectInput(), null, 2)}\n`);
  return path;
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Condition not met within ${timeoutMs} ms.`);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
}

describe('SDK capabilities and validation', () => {
  it('reports a model-free, bounded capability surface', () => {
    const journey = createJourney();
    const capabilities = journey.capabilities();
    expect(journey.apiVersion).toBe(1);
    expect(capabilities.apiVersion).toBe(1);
    expect(capabilities.coreVersion).toBe(CORE_VERSION);
    expect(capabilities.protocol.browserSchemaVersion).toBe(1);
    expect(capabilities.protocol.desktopSchemaVersion).toBe(2);
    expect(capabilities.protocol.actionNames).toContain('click');
    expect(capabilities.operations.planning).toEqual({
      modes: ['automatic', 'manual'],
      modelFree: true,
      aiProviders: false,
    });
    expect(capabilities.operations.recording.browserCapture).toBe(true);
    expect(capabilities.operations.recording.presets).toEqual(Object.keys(PRESENTATION_PRESETS));
    expect(capabilities.operations.export.formats).toEqual(['mp4', 'webm', 'gif']);
    expect(capabilities.operations.drift.selectiveRegeneration).toBe(true);
    expect(capabilities.operations.batch).toEqual({ record: true, watch: true });
    expect(capabilities.safety).toEqual({
      browserRunsAcceptSchemaV1Only: true,
      approvedOriginContainment: true,
      consequentialActionsBlockedByDefault: true,
      noSideEffectsGuard: 'opt-in',
      sessionState: 'local-secret-never-stored-in-project',
      rawBrowserControl: false,
      shellAccess: false,
      credentialsHandling: false,
      modelProviders: false,
    });
    expect(capabilities.runtime.nodeSupported).toBe(true);
    expect(typeof capabilities.environment.chromium.available).toBe('boolean');
    expect(capabilities.environment.chromium.hint.length).toBeGreaterThan(0);
  });

  it('validates projects against the browser schema and semantic rules', () => {
    const journey = createJourney();
    const valid = journey.validateProject(projectInput());
    expect(valid.valid).toBe(true);
    expect(valid.project).not.toBeNull();
    expect(valid.schemaIssues).toEqual([]);
    expect(valid.issues).toEqual([]);

    const badUrl = journey.validateProject({
      ...projectInput(),
      target: { url: 'file:///etc/passwd' },
    });
    expect(badUrl.valid).toBe(false);
    expect(badUrl.project).toBeNull();
    expect(badUrl.schemaIssues.length).toBeGreaterThan(0);

    const desktop = journey.validateProject({
      schemaVersion: 2,
      kind: 'desktop',
      name: 'Desktop playback',
    });
    expect(desktop.valid).toBe(false);
    expect(desktop.project).toBeNull();
    expect(desktop.schemaIssues.length).toBeGreaterThan(0);
  });

  it('blocks consequential actions by default and respects approved origins', () => {
    const journey = createJourney();
    const destructive = projectInput({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Delete account' },
        },
      ],
    });
    const blocked = journey.validateProject(destructive);
    expect(blocked.valid).toBe(false);
    expect(blocked.issues.map((issue) => issue.code)).toContain('consequential-action');
    const allowed = journey.validateProject(destructive, {
      allowConsequentialActions: true,
    });
    expect(allowed.valid).toBe(true);

    const crossOrigin = projectInput({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        { id: 'step-002', action: 'navigate', url: 'http://other.test/' },
      ],
    });
    const unapproved = journey.validateProject(crossOrigin);
    expect(unapproved.valid).toBe(false);
    expect(unapproved.issues.map((issue) => issue.code)).toContain('unapproved-origin');
    const explicitlyApproved = journey.validateProject(crossOrigin, {
      approvedOrigins: new Set(['http://app.test', 'http://other.test']),
    });
    expect(explicitlyApproved.valid).toBe(true);
  });

  it('validates project files safely', () => {
    const dir = tempDir();
    const path = writeProjectFile(dir);
    const journey = createJourney();
    expect(journey.validateProjectFile(path).valid).toBe(true);

    const invalid = join(dir, 'invalid.journey.json');
    writeFileSync(invalid, '{ not json');
    expect(() => journey.validateProjectFile(invalid)).toThrow(SdkError);
    try {
      journey.validateProjectFile(invalid);
    } catch (error) {
      expect((error as SdkError).code).toBe('project.invalid-json');
    }
    expect(() => journey.validateProjectFile(join(dir, 'missing.json'))).toThrow(/not found/i);
  });
});

describe('SDK planning, recording and export boundaries', () => {
  it('rejects non-http URLs, credentials, AI options and cancellation before a browser starts', async () => {
    const journey = createJourney();
    await expect(journey.plan({ url: 'file:///etc/passwd' })).rejects.toMatchObject({
      code: 'invalid-url',
    });
    await expect(journey.plan({ url: 'http://user:secret@app.test/' })).rejects.toMatchObject({
      code: 'invalid-url',
    });
    await expect(
      journey.plan({ url: 'http://app.test/', ai: { provider: 'openai' } } as never),
    ).rejects.toMatchObject({ code: 'unsupported-option' });
    await expect(journey.plan({ url: 'http://app.test/', maxSteps: 0 })).rejects.toMatchObject({
      code: 'invalid-option',
    });

    const controller = new AbortController();
    controller.abort();
    await expect(
      journey.plan({ url: 'http://app.test/', signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('validates manual steps deterministically and emits progress events', async () => {
    const journey = createJourney();
    const events: SdkEvent[] = [];
    const project = projectInput();
    const result = await journey.plan({
      url: 'http://app.test/',
      mode: 'manual',
      manualSteps: project.steps,
      onEvent: (event) => events.push(event),
    });
    expect(result.modelFree).toBe(true);
    expect(result.result.planner).toBe('manual');
    expect(result.result.steps).toHaveLength(4);
    expect(events.map((event) => event.type)).toEqual(['start', 'progress', 'complete']);
    expect(events[1]).toMatchObject({
      type: 'progress',
      operation: 'plan',
      message: 'Validating manual steps',
    });

    await expect(
      journey.plan({ url: 'http://app.test/', mode: 'manual', manualSteps: [] }),
    ).rejects.toThrow();
  });

  it('requires an output directory and validates project input before recording', async () => {
    const dir = tempDir();
    const journey = createJourney({ runsDir: dir });
    // A real recording needs Chromium; use an unconfigured client for the no-browser failure.
    const unconfigured = createJourney();
    await expect(unconfigured.record(projectInput())).rejects.toMatchObject({
      code: 'config',
    });
    await expect(
      journey.record({ schemaVersion: 2, kind: 'desktop', name: 'Desktop playback' } as never),
    ).rejects.toMatchObject({ code: 'project.unsupported' });
    await expect(
      journey.record(projectInput(), { preset: 'bogus' as never }),
    ).rejects.toMatchObject({ code: 'invalid-option' });
    await expect(journey.record(join(dir, 'missing.journey.json'))).rejects.toMatchObject({
      code: 'project.not-found',
    });
    const events: SdkEvent[] = [];
    const invalid = projectInput({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Delete account' },
        },
      ],
    });
    await expect(
      journey.record(invalid, { onEvent: (event) => events.push(event) }),
    ).rejects.toThrow();
    expect(events.at(-1)?.type).toBe('error');
  });

  it('validates export inputs before touching a run', async () => {
    const journey = createJourney();
    await expect(journey.exportRun('  ')).rejects.toMatchObject({ code: 'config' });
    await expect(journey.exportRun(tempDir(), { format: 'avi' as never })).rejects.toMatchObject({
      code: 'invalid-option',
    });
    expect(journey.listRuns(join(tempDir(), 'empty'))).toEqual([]);
  });

  it('maps thrown errors to structured, redacted failure diagnostics and recovery', () => {
    const journey = createJourney();
    const failure = journey.describeFailure(
      new Error(
        'Timeout 5s exceeded: could not resolve button "Show result" for "click" at http://user:pass@app.test/path?token=secret',
      ),
      { stage: 'capture', priorInteractions: false },
    );
    expect(failure.code).toBe('TARGET_NOT_FOUND');
    expect(failure.stage).toBe('capture');
    expect(failure.retryable).toBe(true);
    expect(failure.message).not.toContain('secret');
    expect(failure.message).not.toContain(':pass@');
    const recovery = journey.planRecovery(failure);
    expect(recovery.options.map((option) => option.action)).toContain('retry');

    const risky = journey.describeFailure(
      new Error('Timeout 5s exceeded: could not resolve button "Continue"'),
      { stage: 'capture', priorInteractions: true },
    );
    expect(risky.retryable).toBe(false);
    const riskyRecovery = journey.planRecovery(risky);
    expect(riskyRecovery.options.find((option) => option.action === 'retry')).toBeUndefined();
    expect(
      riskyRecovery.options.find((option) => option.action === 'fresh-replay')?.requiresUserChoice,
    ).toBe(true);
    expect(riskyRecovery.blocked.map((block) => block.action)).toContain('retry');
    expect(() => journey.planRecovery({} as never)).toThrow(SdkError);
  });
});

describe('SDK drift, repair and regeneration', () => {
  it('previews and applies a repair only with explicit confirmation', () => {
    const dir = tempDir();
    const projectPath = writeProjectFile(dir);
    const before = readFileSync(projectPath, 'utf8');
    const journey = createJourney();

    const proposal = journey.drift.previewRepair(projectPath, {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      reason: 'button label changed',
    });
    expect(proposal.kind).toBe('journey.drift.repair-proposal');
    expect(proposal.stepId).toBe('step-002');
    expect(proposal.changes).toHaveLength(1);
    expect(proposal.unifiedDiff).toContain('View result');
    expect(readFileSync(projectPath, 'utf8')).toBe(before);

    expect(() =>
      journey.drift.applyRepair(projectPath, {
        stepId: 'step-002',
        target: { strategy: 'role', role: 'button', name: 'View result' },
        outPath: join(dir, 'repaired.journey.json'),
        confirmWrite: false as never,
      }),
    ).toThrow(SdkConfirmationError);
    expect(existsSync(join(dir, 'repaired.journey.json'))).toBe(false);

    expect(() =>
      journey.drift.applyRepair(projectPath, {
        stepId: 'step-002',
        target: { strategy: 'role', role: 'button', name: 'View result' },
        outPath: '   ',
        confirmWrite: true,
      }),
    ).toThrow(/outPath/i);

    const outPath = join(dir, 'repaired.journey.json');
    const events: SdkEvent[] = [];
    const applied = journey.drift.applyRepair(projectPath, {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      outPath,
      reviewer: 'SDK test',
      confirmWrite: true,
      onEvent: (event) => events.push(event),
    });
    expect(applied.projectPath).toBe(resolve(outPath));
    expect(applied.proposal.proposedProjectDigest).toBe(proposal.proposedProjectDigest);
    expect(existsSync(outPath)).toBe(true);
    expect(existsSync(applied.historyPath)).toBe(true);
    expect(events.map((event) => event.type)).toEqual(['start', 'complete']);
    expect(readFileSync(projectPath, 'utf8')).toBe(before);
    const repaired = JSON.parse(readFileSync(outPath, 'utf8')) as JourneyProject;
    expect(repaired.steps[1]).toMatchObject({
      target: { strategy: 'role', role: 'button', name: 'View result' },
    });
  });

  it('creates, compares, accepts and rolls back a baseline with confirmations', async () => {
    const dir = tempDir();
    const runDir = join(dir, 'base-run');
    makeRun(runDir, baseRunSpec());
    const baselineDir = join(dir, 'baseline');
    const reportDir = join(dir, 'report');
    const journey = createJourney({ baselineDir });

    const createEvents: SdkEvent[] = [];
    const created = await journey.drift.createBaseline(runDir, {
      onEvent: (event) => createEvents.push(event),
    });
    expect(created.baselineDir).toBe(resolve(baselineDir));
    expect(created.baseline.steps.length).toBeGreaterThan(0);
    expect(createEvents.map((event) => event.type)).toEqual(['start', 'complete']);
    expect(journey.drift.readBaseline().digest).toBe(created.baseline.digest);
    expect(journey.drift.history().reviews).toEqual([]);

    const same = await journey.drift.compare(runDir, { reportDir });
    expect(same.comparison.ok).toBe(true);
    expect(same.reportPath).not.toBeNull();
    expect(existsSync(same.reportPath!)).toBe(true);

    const candidateSpec = baseRunSpec();
    const cosmetic: Paint = (x, y) =>
      y === 0 && x < 5 ? [250, 250, 250] : BASE_COLORS.clickSettled;
    candidateSpec.frames[2] = { ...candidateSpec.frames[2]!, paint: cosmetic };
    const candidateDir = join(dir, 'candidate-run');
    makeRun(candidateDir, candidateSpec);
    const comparison = await journey.drift.compare(candidateDir);
    expect(comparison.comparison.classification).toBe('cosmetic-difference');

    await expect(
      journey.drift.accept(candidateDir, {
        reviewer: 'Ada Lovelace',
        confirmReplace: false as never,
      }),
    ).rejects.toBeInstanceOf(SdkConfirmationError);
    await expect(
      journey.drift.accept(candidateDir, {
        reviewer: '   ',
        confirmReplace: true,
      }),
    ).rejects.toMatchObject({ code: 'config' });
    expect(journey.drift.readBaseline().digest).toBe(created.baseline.digest);

    const accepted = await journey.drift.accept(candidateDir, {
      reviewer: 'Ada Lovelace',
      note: 'cosmetic refresh reviewed',
      confirmReplace: true,
    });
    expect(accepted.previousDigest).toBe(created.baseline.digest);
    expect(accepted.baseline.digest).not.toBe(created.baseline.digest);
    expect(journey.drift.history().reviews.map((review) => review.action)).toEqual(['accept']);

    await expect(
      journey.drift.rollback({ confirmRollback: false as never }),
    ).rejects.toBeInstanceOf(SdkConfirmationError);
    const rolledBack = await journey.drift.rollback({
      reviewer: 'Ada Lovelace',
      confirmRollback: true,
    });
    expect(rolledBack.baseline.digest).toBe(created.baseline.digest);
    expect(journey.drift.history().reviews.map((review) => review.action)).toEqual([
      'accept',
      'rollback',
    ]);

    const unconfigured = createJourney();
    await expect(unconfigured.drift.createBaseline(runDir)).rejects.toMatchObject({
      code: 'config',
    });
  });

  it('plans regeneration deterministically and requires replacement confirmation', async () => {
    const dir = tempDir();
    const runDir = join(dir, 'source-run');
    makeRun(runDir, baseRunSpec());
    const sourceProject = JSON.parse(
      readFileSync(join(runDir, 'demo.journey.json'), 'utf8'),
    ) as JourneyProject;
    const modified = projectSchema.parse({
      ...sourceProject,
      steps: sourceProject.steps.map((step) =>
        step.id === 'step-002'
          ? {
              ...step,
              target: { strategy: 'role', role: 'button', name: 'View result' },
            }
          : step,
      ),
    });
    const journey = createJourney();

    const plan = journey.drift.planRegeneration({
      sourceRunDir: runDir,
      project: modified,
    });
    expect(plan.kind).toBe('journey.drift.regeneration-plan');
    expect(plan.affectedStepIds).toContain('step-002');
    expect(plan.scenes.length).toBeGreaterThan(0);
    expect(plan.rebuilt).toContain('video');
    expect(() =>
      journey.drift.planRegeneration({
        sourceRunDir: runDir,
        project: modified,
        projectPath: join(dir, 'other.json'),
      }),
    ).toThrow(SdkError);

    const outDir = join(dir, 'regenerated');
    await expect(
      journey.drift.regenerate({
        sourceRunDir: runDir,
        project: modified,
        outDir,
        replace: true,
      }),
    ).rejects.toBeInstanceOf(SdkConfirmationError);
    expect(existsSync(outDir)).toBe(false);

    const controller = new AbortController();
    controller.abort();
    await expect(
      journey.drift.regenerate({
        sourceRunDir: runDir,
        project: modified,
        outDir,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'cancelled' });

    const planOnly = await journey.drift.regenerate({
      sourceRunDir: runDir,
      project: modified,
      outDir,
      planOnly: true,
    });
    expect(planOnly.runDir).toBeNull();
    expect(planOnly.plan.affectedStepIds).toContain('step-002');
    expect(planOnly.mode).toBe(plan.mode);
  });
});

describe('SDK batch and watch workflows', () => {
  function brokenConfig(dir: string): { configPath: string; projectPath: string } {
    const projectPath = join(dir, 'broken.journey.json');
    writeFileSync(projectPath, '{"schemaVersion":1,"name":"broken"}');
    const configPath = join(dir, 'batch.json');
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          concurrency: 1,
          out: 'runs',
          projects: [{ id: 'broken', project: 'broken.journey.json' }],
        },
        null,
        2,
      )}\n`,
    );
    return { configPath, projectPath };
  }

  it('reports per-item batch failures as machine-readable results with progress events', async () => {
    const dir = tempDir();
    const { configPath } = brokenConfig(dir);
    const journey = createJourney();
    expect(journey.batch.loadConfig(configPath).items).toHaveLength(1);

    const events: SdkEvent[] = [];
    const result = await journey.batch.record(configPath, {
      onEvent: (event) => events.push(event),
    });
    expect(result.report.total).toBe(1);
    expect(result.report.failed).toBe(1);
    expect(result.report.completed).toBe(0);
    expect(result.report.items[0]).toMatchObject({
      id: 'broken',
      status: 'failed',
    });
    expect(result.report.items[0]!.error).toMatch(/Invalid Journey project/i);
    expect(events.some((event) => event.type === 'start')).toBe(true);
    expect(
      events.some(
        (event) =>
          event.type === 'progress' && event.operation === 'batch' && event.itemId === 'broken',
      ),
    ).toBe(true);
    expect(events.at(-1)?.type).toBe('complete');

    await expect(journey.batch.record(configPath, { concurrency: 99 })).rejects.toThrow(
      /concurrency/i,
    );
    expect(() => journey.batch.loadConfig(join(dir, 'missing.json'))).toThrow();
  });

  it('watches config and project changes, serializes cycles and stops cleanly', async () => {
    const dir = tempDir();
    const { configPath, projectPath } = brokenConfig(dir);
    const journey = createJourney();
    const reports: BatchReport<RecordResult>[] = [];
    const events: SdkEvent[] = [];
    const errors: unknown[] = [];

    const watcher = journey.watch({
      configPath,
      debounceMs: 25,
      onEvent: (event) => events.push(event),
      onCycleComplete: (info) => reports.push(info.report),
      onError: (error) => errors.push(error),
    });
    try {
      await waitFor(() => reports.length >= 1, 5000);
      expect(reports[0]!.failed).toBe(1);
      expect(watcher.watchedDirectories().length).toBeGreaterThan(0);

      writeFileSync(projectPath, '{"schemaVersion":1,"name":"broken again"}');
      await waitFor(() => reports.length >= 2, 8000);
      expect(reports[1]!.failed).toBe(1);
      expect(watcher.cycleCount).toBeGreaterThanOrEqual(2);
      expect(errors).toEqual([]);
      const cycleStarts = events.filter(
        (event) => event.type === 'start' && event.operation === 'watch',
      );
      expect(cycleStarts.length).toBeGreaterThanOrEqual(2);
    } finally {
      await watcher.close();
    }
    expect(watcher.closed).toBe(true);
    expect(events.some((event) => event.type === 'progress' && event.itemId === 'broken')).toBe(
      true,
    );
  });

  it('rejects watch paths that overlap recording outputs and supports cancellation', async () => {
    const dir = tempDir();
    const projectPath = writeProjectFile(dir);
    const configPath = join(dir, 'batch.json');
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          out: 'runs',
          watchPaths: ['runs'],
          projects: [{ id: 'demo', project: projectPath }],
        },
        null,
        2,
      )}\n`,
    );
    const journey = createJourney();
    expect(() => journey.watch({ configPath })).toThrow(/feedback loop/i);
    try {
      journey.watch({ configPath });
    } catch (error) {
      expect(error).toBeInstanceOf(SdkError);
      expect((error as SdkError).code).toBe('watch.output-overlap');
    }

    const cleanConfig = join(dir, 'clean-batch.json');
    writeFileSync(
      cleanConfig,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          out: 'runs',
          projects: [{ id: 'demo', project: projectPath }],
        },
        null,
        2,
      )}\n`,
    );
    expect(() => journey.watch({ configPath: cleanConfig, watchPaths: [dir] })).toThrow(
      /feedback loop/i,
    );

    const controller = new AbortController();
    const watcher = journey.watch({
      configPath: cleanConfig,
      runOnStart: false,
      signal: controller.signal,
    });
    expect(watcher.cycleCount).toBe(0);
    controller.abort();
    expect(watcher.closed).toBe(true);
    await watcher.close();
  });
});

describe('SDK errors, configuration and provider isolation', () => {
  it('exposes structured error classes with stable JSON output', () => {
    const validation = new SdkValidationError('config', 'bad config', {
      details: { option: 'runsDir' },
    });
    expect(validation).toBeInstanceOf(SdkError);
    expect(validation).toBeInstanceOf(SdkValidationError);
    expect(validation.name).toBe('SdkValidationError');
    expect(validation.code).toBe('config');
    expect(validation.toJSON()).toEqual({
      name: 'SdkValidationError',
      code: 'config',
      message: 'bad config',
      details: { option: 'runsDir' },
    });
    expect(isSdkError(validation)).toBe(true);
    expect(isSdkError(new Error('plain'))).toBe(false);
    expect(isSdkError(null)).toBe(false);

    const cancelled = new SdkCancelledError();
    expect(cancelled.code).toBe('cancelled');
    expect(cancelled.name).toBe('SdkCancelledError');
    expect(cancelled.toJSON()).toEqual({
      name: 'SdkCancelledError',
      code: 'cancelled',
      message: 'Operation cancelled.',
    });
    expect(isSdkError(cancelled)).toBe(true);

    const confirmation = new SdkConfirmationError('confirm first');
    expect(confirmation.toJSON()).toEqual({
      name: 'SdkConfirmationError',
      code: 'confirmation-required',
      message: 'confirm first',
    });
    expect('cause' in validation.toJSON()).toBe(false);
  });

  it('validates configuration, option objects, signals and watch inputs before work starts', async () => {
    expect(() => createJourney(null as never)).toThrow(SdkValidationError);
    expect(() => createJourney([] as never)).toThrow(SdkValidationError);
    expect(() => createJourney({ runsDir: '   ' })).toThrow(/runsDir/i);
    expect(() => createJourney({ baselineDir: 42 as never })).toThrow(SdkValidationError);
    expect(() => createJourney({ apiKey: 'not-allowed' } as never)).toThrow(
      /Unknown createJourney option/,
    );
    expect(() => createJourney({ apiKey: 'not-allowed' } as never)).toThrow(SdkValidationError);

    const journey = createJourney({ runsDir: tempDir() });
    await expect(journey.plan(null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
    await expect(
      journey.plan({ url: 'http://app.test/', signal: {} as never }),
    ).rejects.toMatchObject({ code: 'invalid-signal' });
    await expect(journey.record(projectInput(), null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
    await expect(journey.exportRun(tempDir(), null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
    await expect(journey.batch.record('batch.json', null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
    expect(() => journey.watch(null as never)).toThrow(SdkValidationError);
    expect(() => journey.watch({ configPath: 'batch.json', signal: {} as never })).toThrow(
      /AbortSignal/i,
    );
    expect(() =>
      journey.watch({ configPath: 'batch.json', watchPaths: 'not-an-array' as never }),
    ).toThrow(/watchPaths/i);
    expect(() => journey.watch({ configPath: 'batch.json', debounceMs: -1 })).toThrow(
      /debounceMs/i,
    );
    expect(() => journey.watch({ configPath: 'batch.json', concurrency: 0 })).toThrow(
      /concurrency/i,
    );
    await expect(journey.drift.createBaseline('run', null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
    await expect(journey.drift.compare('run', null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
    await expect(journey.drift.accept('run', null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
    await expect(journey.drift.rollback(null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
    expect(() => journey.drift.previewRepair({}, null as never)).toThrow(SdkValidationError);
    expect(() => journey.drift.applyRepair('project.json', null as never)).toThrow(
      SdkValidationError,
    );
    expect(() => journey.drift.planRegeneration(null as never)).toThrow(SdkValidationError);
    await expect(journey.drift.regenerate(null as never)).rejects.toMatchObject({
      code: 'invalid-request',
    });
  });

  it('turns a pre-aborted signal into SdkCancelledError before work or events', async () => {
    const journey = createJourney({ runsDir: tempDir() });
    const controller = new AbortController();
    controller.abort();
    const events: SdkEvent[] = [];
    await expect(
      journey.plan({
        url: 'http://app.test/',
        mode: 'manual',
        manualSteps: projectInput().steps,
        signal: controller.signal,
        onEvent: (event) => events.push(event),
      }),
    ).rejects.toBeInstanceOf(SdkCancelledError);
    expect(events).toEqual([]);
    await expect(
      journey.record(projectInput(), { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'cancelled', name: 'SdkCancelledError' });
    await expect(
      journey.batch.record('batch.json', { signal: controller.signal }),
    ).rejects.toBeInstanceOf(SdkCancelledError);
    await expect(
      journey.drift.regenerate({
        sourceRunDir: 'missing',
        project: projectInput(),
        outDir: 'out',
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(SdkCancelledError);
  });

  it('keeps provider configuration isolated from the model-free engine', async () => {
    const previousKey = process.env['OPENAI_API_KEY'];
    const previousProvider = process.env['JOURNEY_AI_PROVIDER'];
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('unexpected network call');
    }) as typeof fetch;
    try {
      process.env['OPENAI_API_KEY'] = 'test-fixture-not-a-real-key';
      process.env['JOURNEY_AI_PROVIDER'] = 'openai';
      const journey = createJourney();
      expect(journey.capabilities().operations.planning).toEqual({
        modes: ['automatic', 'manual'],
        modelFree: true,
        aiProviders: false,
      });
      expect(journey.capabilities().safety.modelProviders).toBe(false);
      expect(journey.validateProject(projectInput()).valid).toBe(true);
      const result = await journey.plan({
        url: 'http://app.test/',
        mode: 'manual',
        manualSteps: projectInput().steps,
      });
      expect(result.modelFree).toBe(true);
      expect(fetchCalls).toBe(0);
      for (const option of ['ai', 'provider', 'model', 'apiKey', 'baseUrl']) {
        await expect(
          journey.plan({ url: 'http://app.test/', [option]: 'openai' } as never),
        ).rejects.toMatchObject({ code: 'unsupported-option' });
      }
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      if (previousKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previousKey;
      if (previousProvider === undefined) delete process.env['JOURNEY_AI_PROVIDER'];
      else process.env['JOURNEY_AI_PROVIDER'] = previousProvider;
    }
  });

  it('keeps package engine metadata aligned with the reported Node support range', () => {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), 'packages', 'sdk', 'package.json'), 'utf8'),
    ) as { engines?: { node?: string }; private?: boolean; exports?: Record<string, unknown> };
    const capabilities = createJourney().capabilities();
    expect(manifest.engines?.node).toBe(capabilities.runtime.supportedNodeRange);
    expect(capabilities.runtime.minimumNodeVersion).toBe('22.13');
    expect(manifest.private).toBe(true);
    expect(Object.keys(manifest.exports ?? {})).toEqual(['.']);
  });
});
