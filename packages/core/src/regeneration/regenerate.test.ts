import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JourneyProject } from '@journey/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import type { CapturedFrame } from '../capture/index.js';
import type { DiscoveredElement, DiscoveredPage, DiscoveryResult } from '../explorer/index.js';
import type { Timeline } from '../timeline.js';
import {
  assessProject,
  buildSceneProvenance,
  groupProjectScenes,
  parseSceneProvenanceDocument,
  PROVENANCE_FILE,
  snapshotsFromDiscovery,
  type SceneProvenanceDocument,
} from './index.js';
import {
  assertBatchedIntermediateScenesReadOnly,
  buildRegenerationPlan,
  executeRegeneration,
  RegenerationExecutionError,
  RegenerationPlanError,
  validateRegenerationPlan,
} from './regenerate.js';

const base = 'http://localhost:4010';
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-regen-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function el(
  partial: Partial<DiscoveredElement> & { role: string; name: string },
): DiscoveredElement {
  return {
    text: partial.name,
    sensitive: false,
    href: null,
    tag: partial.role === 'button' ? 'button' : 'input',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: null,
    top: 100,
    state: {},
    ...partial,
  };
}

function page(url: string, partial: Partial<DiscoveredPage> = {}): DiscoveredPage {
  const headings = partial.headings ?? ['Page'];
  return {
    url,
    parentUrl: null,
    depth: 0,
    title: partial.title ?? 'Page',
    headings,
    headingDetails: partial.headingDetails ?? headings.map((text) => ({ text, level: 1, top: 40 })),
    landmarks: [],
    elements: [],
    links: [],
    dynamic: false,
    settleMs: 0,
    viewport: { width: 1440, height: 900 },
    ...partial,
  };
}

function discovery(buttonName: string | null): DiscoveryResult {
  return {
    startUrl: `${base}/`,
    pages: [
      page(`${base}/`, {
        title: 'Overview',
        headings: ['Overview'],
        elements: [el({ role: 'link', name: 'Onboarding', href: `${base}/onboarding` })],
      }),
      page(`${base}/onboarding`, {
        title: 'Onboarding',
        headings: ['Set up workspace'],
        elements: [
          el({ role: 'textbox', name: 'Workspace name', top: 180 }),
          ...(buttonName === null ? [] : [el({ role: 'button', name: buttonName, top: 260 })]),
        ],
      }),
      page(`${base}/pricing`, {
        title: 'Pricing',
        headings: ['Plans'],
        elements: [el({ role: 'button', name: 'Compare plans', top: 200 })],
      }),
    ],
  };
}

const presentation = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark' as const,
  motion: 'smooth' as const,
};

const project: JourneyProject = {
  schemaVersion: 1,
  name: 'Acme demo',
  target: { url: base },
  presentation,
  steps: [
    { id: 'step-001', scene: 'Overview', action: 'navigate', url: `${base}/` },
    { id: 'step-002', scene: 'Overview', action: 'wait', durationMs: 500 },
    { id: 'step-003', scene: 'Onboarding', action: 'navigate', url: `${base}/onboarding` },
    {
      id: 'step-004',
      scene: 'Onboarding',
      action: 'type',
      target: { strategy: 'role', role: 'textbox', name: 'Workspace name' },
      text: 'Acme',
    },
    {
      id: 'step-005',
      scene: 'Onboarding',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Continue' },
    },
    { id: 'step-006', scene: 'Pricing', action: 'navigate', url: `${base}/pricing` },
    {
      id: 'step-007',
      scene: 'Pricing',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Compare plans' },
    },
  ],
};

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function makeSourceRun(
  root: string,
  viewport: { width: number; height: number } = { width: 1920, height: 1080 },
): {
  runDir: string;
  provenance: SceneProvenanceDocument;
  timeline: Timeline;
  frames: CapturedFrame[];
  timelineRaw: string;
  framesRaw: string;
} {
  const runId = 'source-run';
  const runDir = join(root, runId);
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  const frames: CapturedFrame[] = [0, 500, 1000, 1500, 2000, 2500].map((tMs, index) => ({
    file: `frame-${index}.jpg`,
    tMs,
    width: viewport.width,
    height: viewport.height,
  }));
  for (const frame of frames)
    writeFileSync(join(runDir, 'frames', frame.file), `frame-${frame.file}`);
  const timeline: Timeline = {
    viewport,
    endedAtMs: 3000,
    events: [
      { type: 'navigate', tMs: 0, url: `${base}/` },
      { type: 'navigate', tMs: 1000, url: `${base}/onboarding` },
      { type: 'navigate', tMs: 2000, url: `${base}/pricing` },
    ],
  };
  const timelineRaw = `${JSON.stringify(timeline, null, 2)}\n`;
  const framesRaw = `${JSON.stringify(frames, null, 2)}\n`;
  writeFileSync(join(runDir, 'timeline.json'), timelineRaw);
  writeFileSync(join(runDir, 'frames.json'), framesRaw);
  const provenance = buildSceneProvenance(
    project,
    {
      runId,
      projectFile: 'demo.journey.json',
      videoFile: null,
      timeline,
      frames,
      timelineDigest: sha256(timelineRaw),
      framesManifestDigest: sha256(framesRaw),
    },
    { snapshots: snapshotsFromDiscovery(discovery('Continue')) },
  );
  writeFileSync(join(runDir, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`);
  return { runDir, provenance, timeline, frames, timelineRaw, framesRaw };
}

function makeExecutablePlan(
  root: string,
  viewport: { width: number; height: number } = { width: 1920, height: 1080 },
) {
  const source = makeSourceRun(root, viewport);
  const assessment = assessProject(project, {
    runDir: source.runDir,
    freshDiscovery: discovery(null),
  });
  const plan = buildRegenerationPlan(project, assessment, source.provenance);
  return { source, plan };
}

function fakeRun(
  outputDir: string,
  options: {
    fail?: boolean;
    viewport?: { width: number; height: number };
    timeline?: Timeline;
    frames?: CapturedFrame[];
    runName?: string;
  } = {},
): {
  runDir: string;
  durationMs: number;
  frameCount: number;
} {
  if (options.fail) throw new Error('recorder failed');
  const viewport = options.viewport ?? { width: 1920, height: 1080 };
  const runDir = join(outputDir, options.runName ?? 'scene-onboarding');
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  const frames =
    options.frames ??
    [0, 400, 800].map((tMs, index) => ({
      file: `new-${index}.jpg`,
      tMs,
      width: viewport.width,
      height: viewport.height,
    }));
  for (const frame of frames)
    writeFileSync(join(runDir, 'frames', frame.file), `new-${frame.file}`);
  const timeline: Timeline = options.timeline ?? {
    viewport,
    endedAtMs: 900,
    events: [
      { type: 'navigate', tMs: 0, url: `${base}/onboarding` },
      { type: 'click', tMs: 400, x: 20, y: 20, box: null, label: 'Continue setup' },
    ],
  };
  writeFileSync(join(runDir, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
  writeFileSync(join(runDir, 'frames.json'), `${JSON.stringify(frames, null, 2)}\n`);
  return { runDir, durationMs: 900, frameCount: 3 };
}

describe('selective regeneration', () => {
  it('builds a conservative plan: current scenes reuse, changed independent scene recaptures', () => {
    const root = tempDir();
    const { source, plan } = makeExecutablePlan(root);
    expect(plan.summary).toMatchObject({
      reuseScenes: 2,
      recaptureScenes: 1,
      reviewScenes: 0,
      blockedScenes: 0,
      executable: true,
    });
    expect(plan.scenes.map((scene) => [scene.name, scene.action, scene.independent])).toEqual([
      ['Overview', 'reuse', true],
      ['Onboarding', 'recapture', true],
      ['Pricing', 'reuse', false],
    ]);
    expect(plan.source.timelineDigest).toBe(source.provenance.capture.timelineDigest);
    expect(plan.source.runId).toBe('source-run');
    expect(validateRegenerationPlan(plan)).toEqual({ ok: true, plan });
  });

  it('marks non-independent scenes blocked and review-required scenes as review', () => {
    const root = tempDir();
    const dependent: JourneyProject = {
      ...project,
      steps: project.steps.filter((step) => step.id !== 'step-003'),
    };
    const provenance = buildSceneProvenance(
      dependent,
      {
        runId: 'dep',
        projectFile: 'demo.journey.json',
        videoFile: null,
        timeline: {
          viewport: { width: 1920, height: 1080 },
          endedAtMs: 3000,
          events: [
            { type: 'navigate', tMs: 0, url: `${base}/` },
            { type: 'navigate', tMs: 1000, url: `${base}/onboarding` },
            { type: 'navigate', tMs: 2000, url: `${base}/pricing` },
          ],
        },
        frames: [0, 500, 1000, 1500, 2000, 2500].map((tMs, index) => ({
          file: `frame-${index}.jpg`,
          tMs,
          width: 1920,
          height: 1080,
        })),
        timelineDigest: 'unused',
        framesManifestDigest: 'unused',
      },
      { snapshots: snapshotsFromDiscovery(discovery('Continue')) },
    );
    const assessment = assessProject(dependent, {
      provenance,
      freshDiscovery: discovery(null),
    });
    const plan = buildRegenerationPlan(dependent, assessment, provenance);
    const onboarding = plan.scenes.find((scene) => scene.name === 'Onboarding')!;
    expect(onboarding.status).toBe('requires_recapture');
    expect(onboarding.action).toBe('blocked');
    expect(onboarding.reason).toContain('does not begin with a navigation');
    expect(plan.summary.executable).toBe(false);

    const source = makeSourceRun(root);
    const renamed = assessProject(project, {
      provenance: source.provenance,
      freshDiscovery: discovery('Continue to workspace'),
    });
    // A possible rename is review-required, never auto-recaptured.
    const renamedPlan = buildRegenerationPlan(project, renamed, source.provenance);
    expect(renamedPlan.scenes[1]?.action).toBe('review');
    expect(renamedPlan.summary.executable).toBe(false);
  });

  it('rejects malformed plans, missing provenance and verification failures', () => {
    expect(validateRegenerationPlan(null).ok).toBe(false);
    expect(validateRegenerationPlan({ schemaVersion: 2 }).ok).toBe(false);
    const root = tempDir();
    const { plan } = makeExecutablePlan(root);
    expect(validateRegenerationPlan({ ...plan, extra: true }).ok).toBe(false);
    expect(
      validateRegenerationPlan({
        ...plan,
        scenes: plan.scenes.map((scene, index) =>
          index === 0 ? { ...scene, capture: null } : scene,
        ),
      }).ok,
    ).toBe(false);
    expect(
      validateRegenerationPlan({
        ...plan,
        scenes: plan.scenes.map((scene, index) =>
          index === 1 ? { ...scene, id: plan.scenes[0]!.id } : scene,
        ),
      }).ok,
    ).toBe(false);

    const missing = assessProject(project, { provenance: null });
    expect(() =>
      buildRegenerationPlan(
        project,
        missing,
        parseSceneProvenanceDocument({}).ok ? ({} as never) : ({} as never),
      ),
    ).toThrow(RegenerationPlanError);
    expect(() =>
      buildRegenerationPlan(
        { ...project, target: { url: 'http://localhost:9999' } },
        assessProject(project, {
          provenance: makeExecutablePlan(root).source.provenance,
          freshDiscovery: discovery('Continue'),
        }),
        makeExecutablePlan(root).source.provenance,
      ),
    ).toThrow(RegenerationPlanError);
  });

  it('assembles reused and recaptured scenes into a new run and leaves the source untouched', async () => {
    const root = tempDir();
    const { source, plan } = makeExecutablePlan(root);
    const outputDir = join(root, 'regenerated');
    let exportedInside = '';
    let recorderCalls = 0;
    const result = await executeRegeneration(plan, {
      project,
      runDir: source.runDir,
      outputDir,
      approve: true,
      recorder: async (recProject, options) => {
        recorderCalls += 1;
        expect(recProject.steps.map((step) => step.scene)).toEqual([
          'Onboarding',
          'Onboarding',
          'Onboarding',
        ]);
        expect(options.browserEngine).toBe('chromium');
        expect(options.skipExport).toBe(true);
        expect(options.pace).toBeUndefined();
        expect(options.capture?.viewport).toEqual({ width: 1920, height: 1080 });
        return fakeRun(options.outputDir) as never;
      },
      exporter: async (runDir, options) => {
        exportedInside = runDir;
        expect(options.format).toBe('mp4');
        const output = join(runDir, 'export-select.mp4');
        writeFileSync(output, 'fake-mp4');
        return output;
      },
    });
    expect(recorderCalls).toBe(1);
    expect(result.reusedScenes).toEqual(['Overview', 'Pricing']);
    expect(result.recapturedScenes).toEqual(['Onboarding']);
    expect(result.timeline).toMatchObject({
      durationMs: 2900,
      frames: 7,
      width: 1920,
      height: 1080,
    });
    expect(result.outputPath).toBe(join(outputDir, 'export-select.mp4'));
    expect(existsSync(result.outputPath!)).toBe(true);
    expect(existsSync(join(outputDir, 'frames'))).toBe(true);
    expect(existsSync(join(outputDir, 'recaptured', 'scene-onboarding', 'frames.json'))).toBe(true);
    expect(existsSync(join(outputDir, 'regeneration.json'))).toBe(true);
    const outTimeline = JSON.parse(
      readFileSync(join(outputDir, 'timeline.json'), 'utf8'),
    ) as Timeline;
    expect(outTimeline.endedAtMs).toBe(2900);
    expect(outTimeline.events.map((event) => event.tMs)).toEqual([0, 1000, 1400, 1900]);
    const outFrames = JSON.parse(
      readFileSync(join(outputDir, 'frames.json'), 'utf8'),
    ) as CapturedFrame[];
    expect(outFrames.map((frame) => frame.tMs)).toEqual([0, 500, 1000, 1400, 1800, 1900, 2400]);
    expect(outFrames.every((frame) => existsSync(join(outputDir, 'frames', frame.file)))).toBe(
      true,
    );
    expect(exportedInside).not.toBe(outputDir);
    // Source artifacts are byte-identical after regeneration.
    expect(readFileSync(join(source.runDir, 'timeline.json'), 'utf8')).toBe(source.timelineRaw);
    expect(readFileSync(join(source.runDir, 'frames.json'), 'utf8')).toBe(source.framesRaw);
    expect(result.validation.sourceUnchanged).toBe(true);
  });

  it('opt-in batches independently navigable scenes with exclusive intermediate boundaries', async () => {
    const root = tempDir();
    const multiProject: JourneyProject = {
      schemaVersion: 1,
      name: 'Acme demo',
      target: { url: base },
      presentation,
      steps: [
        { id: 'step-001', scene: 'Overview', action: 'navigate', url: `${base}/` },
        { id: 'step-002', scene: 'Overview', action: 'wait', durationMs: 500 },
        { id: 'step-003', scene: 'Pricing', action: 'navigate', url: `${base}/pricing` },
        { id: 'step-004', scene: 'Pricing', action: 'wait', durationMs: 500 },
        { id: 'step-005', scene: 'Reports', action: 'navigate', url: `${base}/reports` },
        {
          id: 'step-006',
          scene: 'Reports',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Generate report' },
        },
      ],
    };
    const runId = 'multi-source';
    const runDir = join(root, runId);
    mkdirSync(join(runDir, 'frames'), { recursive: true });
    const sourceFrames: CapturedFrame[] = [0, 500, 1000, 1500, 2000, 2500].map((tMs, index) => ({
      file: `frame-${index}.jpg`,
      tMs,
      width: 1920,
      height: 1080,
    }));
    for (const frame of sourceFrames)
      writeFileSync(join(runDir, 'frames', frame.file), `frame-${frame.file}`);
    const sourceTimeline: Timeline = {
      viewport: { width: 1920, height: 1080 },
      endedAtMs: 3000,
      events: [
        { type: 'navigate', tMs: 0, url: `${base}/` },
        { type: 'navigate', tMs: 1000, url: `${base}/pricing` },
        { type: 'navigate', tMs: 2000, url: `${base}/reports` },
      ],
    };
    const timelineRaw = `${JSON.stringify(sourceTimeline, null, 2)}\n`;
    const framesRaw = `${JSON.stringify(sourceFrames, null, 2)}\n`;
    writeFileSync(join(runDir, 'timeline.json'), timelineRaw);
    writeFileSync(join(runDir, 'frames.json'), framesRaw);
    const provenance = buildSceneProvenance(
      multiProject,
      {
        runId,
        projectFile: 'demo.journey.json',
        videoFile: null,
        timeline: sourceTimeline,
        frames: sourceFrames,
        timelineDigest: sha256(timelineRaw),
        framesManifestDigest: sha256(framesRaw),
      },
      { snapshots: snapshotsFromDiscovery(discovery('Generate report')) },
    );
    writeFileSync(join(runDir, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`);
    const changedProject: JourneyProject = {
      ...multiProject,
      steps: multiProject.steps.map((step) => {
        if (step.id === 'step-004') return { ...step, durationMs: 700 };
        if (step.id === 'step-006') {
          return {
            ...step,
            target: { strategy: 'role', role: 'button', name: 'Create report' },
          };
        }
        return step;
      }),
    };
    const assessment = assessProject(changedProject, {
      runDir,
      freshDiscovery: discovery('Create report'),
    });
    const plan = buildRegenerationPlan(changedProject, assessment, provenance);
    expect(plan.scenes.map((scene) => [scene.name, scene.action])).toEqual([
      ['Overview', 'reuse'],
      ['Pricing', 'recapture'],
      ['Reports', 'recapture'],
    ]);
    const outputDir = join(root, 'regenerated-multi');
    let recorderCalls = 0;
    const result = await executeRegeneration(plan, {
      project: changedProject,
      runDir,
      outputDir,
      approve: true,
      batchIndependentRecaptures: true,
      recorder: async (recProject, options) => {
        recorderCalls += 1;
        expect(recProject.steps.map((step) => step.scene)).toEqual([
          'Pricing',
          'Pricing',
          'Reports',
          'Reports',
        ]);
        return fakeRun(options.outputDir, {
          runName: 'batched-recapture',
          timeline: {
            viewport: { width: 1920, height: 1080 },
            endedAtMs: 2200,
            events: [
              { type: 'navigate', tMs: 0, url: `${base}/pricing` },
              { type: 'wait', tMs: 400 },
              { type: 'navigate', tMs: 1000, url: `${base}/reports` },
              {
                type: 'click',
                tMs: 1400,
                x: 0,
                y: 0,
                box: null,
                label: 'Create report',
              },
            ],
          },
          frames: [0, 500, 1000, 1100, 1500, 2000, 2200].map((tMs, index) => ({
            file: `batched-${index}.jpg`,
            tMs,
            width: 1920,
            height: 1080,
          })),
        }) as never;
      },
      exporter: async (runDir) => {
        const output = join(runDir, 'export-select.mp4');
        writeFileSync(output, 'fake-mp4');
        return output;
      },
    });
    expect(recorderCalls).toBe(1);
    expect(result.reusedScenes).toEqual(['Overview']);
    expect(result.recapturedScenes).toEqual(['Pricing', 'Reports']);
    expect(result.recapturedRuns).toHaveLength(2);
    expect(result.recapturedRuns.map((entry) => entry.sceneName)).toEqual(['Pricing', 'Reports']);
    const outTimeline = JSON.parse(
      readFileSync(join(outputDir, 'timeline.json'), 'utf8'),
    ) as Timeline;
    expect(
      outTimeline.events.filter((event) => event.type === 'navigate').map((event) => event.url),
    ).toEqual([`${base}/`, `${base}/pricing`, `${base}/reports`]);
    expect(outTimeline.events.filter((event) => event.type === 'click')).toHaveLength(1);
    expect(result.recapturedRuns.map((entry) => entry.frames)).toEqual([2, 5]);
    const outFrames = JSON.parse(
      readFileSync(join(outputDir, 'frames.json'), 'utf8'),
    ) as CapturedFrame[];
    expect(outFrames.filter((frame) => frame.file.endsWith('batched-2.jpg'))).toHaveLength(1);
    expect(outFrames.filter((frame) => frame.file.endsWith('batched-6.jpg'))).toHaveLength(1);
    expect(outTimeline.endedAtMs).toBeGreaterThan(2000);
  });

  it('does not batch recaptures unless explicitly opted in', async () => {
    const root = tempDir();
    const multiProject: JourneyProject = {
      schemaVersion: 1,
      name: 'Acme demo',
      target: { url: base },
      presentation,
      steps: [
        { id: 'step-001', scene: 'Overview', action: 'navigate', url: `${base}/` },
        { id: 'step-002', scene: 'Overview', action: 'wait', durationMs: 500 },
        { id: 'step-003', scene: 'Pricing', action: 'navigate', url: `${base}/pricing` },
        { id: 'step-004', scene: 'Pricing', action: 'wait', durationMs: 500 },
        { id: 'step-005', scene: 'Reports', action: 'navigate', url: `${base}/reports` },
        {
          id: 'step-006',
          scene: 'Reports',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Generate report' },
        },
      ],
    };
    const runId = 'multi-source';
    const runDir = join(root, runId);
    mkdirSync(join(runDir, 'frames'), { recursive: true });
    const sourceFrames: CapturedFrame[] = [0, 500, 1000, 1500, 2000, 2500].map((tMs, index) => ({
      file: `frame-${index}.jpg`,
      tMs,
      width: 1920,
      height: 1080,
    }));
    for (const frame of sourceFrames)
      writeFileSync(join(runDir, 'frames', frame.file), `frame-${frame.file}`);
    const sourceTimeline: Timeline = {
      viewport: { width: 1920, height: 1080 },
      endedAtMs: 3000,
      events: [
        { type: 'navigate', tMs: 0, url: `${base}/` },
        { type: 'navigate', tMs: 1000, url: `${base}/pricing` },
        { type: 'navigate', tMs: 2000, url: `${base}/reports` },
      ],
    };
    writeFileSync(join(runDir, 'timeline.json'), `${JSON.stringify(sourceTimeline, null, 2)}\n`);
    writeFileSync(join(runDir, 'frames.json'), `${JSON.stringify(sourceFrames, null, 2)}\n`);
    const provenance = buildSceneProvenance(
      multiProject,
      {
        runId,
        projectFile: 'demo.journey.json',
        videoFile: null,
        timeline: sourceTimeline,
        frames: sourceFrames,
        timelineDigest: sha256(`${JSON.stringify(sourceTimeline, null, 2)}\n`),
        framesManifestDigest: sha256(`${JSON.stringify(sourceFrames, null, 2)}\n`),
      },
      { snapshots: snapshotsFromDiscovery(discovery('Generate report')) },
    );
    writeFileSync(join(runDir, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`);
    const changedProject: JourneyProject = {
      ...multiProject,
      steps: multiProject.steps.map((step) => {
        if (step.id === 'step-004') return { ...step, durationMs: 700 };
        if (step.id === 'step-006') {
          return {
            ...step,
            target: { strategy: 'role', role: 'button', name: 'Create report' },
          };
        }
        return step;
      }),
    };
    const plan = buildRegenerationPlan(
      changedProject,
      assessProject(changedProject, { runDir, freshDiscovery: discovery('Create report') }),
      provenance,
    );
    let recorderCalls = 0;
    const paces: Array<string | undefined> = [];
    await executeRegeneration(plan, {
      project: changedProject,
      runDir,
      outputDir: join(root, 'regenerated-separate'),
      approve: true,
      recorder: async (_recProject, options) => {
        recorderCalls += 1;
        paces.push(options.pace);
        return fakeRun(options.outputDir, { runName: `scene-${recorderCalls}` }) as never;
      },
      exporter: async (runDir) => {
        writeFileSync(join(runDir, 'export-select.mp4'), 'fake-mp4');
        return join(runDir, 'export-select.mp4');
      },
    });
    expect(recorderCalls).toBe(2);
    expect(paces).toEqual([undefined, undefined]);
  });

  it('rejects batched recapture when a non-final scene performs interactions', () => {
    const batchedProject: JourneyProject = {
      schemaVersion: 1,
      name: 'Batch guard',
      target: { url: base },
      presentation,
      steps: [
        { id: 'step-001', scene: 'Pricing', action: 'navigate', url: `${base}/pricing` },
        {
          id: 'step-002',
          scene: 'Pricing',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'See plans' },
        },
        { id: 'step-003', scene: 'Reports', action: 'navigate', url: `${base}/reports` },
        { id: 'step-004', scene: 'Reports', action: 'wait', durationMs: 400 },
      ],
    };
    const groups = groupProjectScenes(batchedProject);
    expect(() => assertBatchedIntermediateScenesReadOnly(groups)).toThrow(
      /only the final batched scene may perform interactions/i,
    );
  });

  it('cleans up staging when batched recapture fails before commit', async () => {
    const root = tempDir();
    const multiProject: JourneyProject = {
      schemaVersion: 1,
      name: 'Acme demo',
      target: { url: base },
      presentation,
      steps: [
        { id: 'step-001', scene: 'Overview', action: 'navigate', url: `${base}/` },
        { id: 'step-002', scene: 'Overview', action: 'wait', durationMs: 500 },
        { id: 'step-003', scene: 'Pricing', action: 'navigate', url: `${base}/pricing` },
        { id: 'step-004', scene: 'Pricing', action: 'wait', durationMs: 500 },
        { id: 'step-005', scene: 'Reports', action: 'navigate', url: `${base}/reports` },
        {
          id: 'step-006',
          scene: 'Reports',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Generate report' },
        },
      ],
    };
    const runId = 'multi-source';
    const runDir = join(root, runId);
    mkdirSync(join(runDir, 'frames'), { recursive: true });
    const sourceFrames: CapturedFrame[] = [0, 500, 1000, 1500, 2000, 2500].map((tMs, index) => ({
      file: `frame-${index}.jpg`,
      tMs,
      width: 1920,
      height: 1080,
    }));
    for (const frame of sourceFrames)
      writeFileSync(join(runDir, 'frames', frame.file), `frame-${frame.file}`);
    const sourceTimeline: Timeline = {
      viewport: { width: 1920, height: 1080 },
      endedAtMs: 3000,
      events: [
        { type: 'navigate', tMs: 0, url: `${base}/` },
        { type: 'navigate', tMs: 1000, url: `${base}/pricing` },
        { type: 'navigate', tMs: 2000, url: `${base}/reports` },
      ],
    };
    writeFileSync(join(runDir, 'timeline.json'), `${JSON.stringify(sourceTimeline, null, 2)}\n`);
    writeFileSync(join(runDir, 'frames.json'), `${JSON.stringify(sourceFrames, null, 2)}\n`);
    const provenance = buildSceneProvenance(
      multiProject,
      {
        runId,
        projectFile: 'demo.journey.json',
        videoFile: null,
        timeline: sourceTimeline,
        frames: sourceFrames,
        timelineDigest: sha256(`${JSON.stringify(sourceTimeline, null, 2)}\n`),
        framesManifestDigest: sha256(`${JSON.stringify(sourceFrames, null, 2)}\n`),
      },
      { snapshots: snapshotsFromDiscovery(discovery('Generate report')) },
    );
    writeFileSync(join(runDir, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`);
    const changedProject: JourneyProject = {
      ...multiProject,
      steps: multiProject.steps.map((step) => {
        if (step.id === 'step-004') return { ...step, durationMs: 700 };
        if (step.id === 'step-006') {
          return {
            ...step,
            target: { strategy: 'role', role: 'button', name: 'Create report' },
          };
        }
        return step;
      }),
    };
    const plan = buildRegenerationPlan(
      changedProject,
      assessProject(changedProject, { runDir, freshDiscovery: discovery('Create report') }),
      provenance,
    );
    const parentDir = join(root, 'outputs');
    mkdirSync(parentDir, { recursive: true });
    const outputDir = join(parentDir, 'batched-failed-out');
    await expect(
      executeRegeneration(plan, {
        project: changedProject,
        runDir,
        outputDir,
        approve: true,
        batchIndependentRecaptures: true,
        recorder: async (_recProject, _options) => {
          throw new Error('batched recorder failed');
        },
      }),
    ).rejects.toThrow(RegenerationExecutionError);
    expect(existsSync(outputDir)).toBe(false);
    expect(
      readdirSync(parentDir).some((name) => name.includes('.batched-failed-out.staging-')),
    ).toBe(false);

    await expect(
      executeRegeneration(plan, {
        project: changedProject,
        runDir,
        outputDir: join(parentDir, 'batched-nav-mismatch'),
        approve: true,
        batchIndependentRecaptures: true,
        recorder: async (_recProject, options) =>
          fakeRun(options.outputDir, {
            runName: 'batched-recapture',
            timeline: {
              viewport: { width: 1920, height: 1080 },
              endedAtMs: 2000,
              events: [
                { type: 'navigate', tMs: 100, url: `${base}/pricing` },
                { type: 'navigate', tMs: 900, url: `${base}/wrong-reports` },
              ],
            },
            frames: [100, 500, 900, 1500].map((tMs, index) => ({
              file: `batched-${index}.jpg`,
              tMs,
              width: 1920,
              height: 1080,
            })),
          }) as never,
      }),
    ).rejects.toThrow(/no matching navigation/i);
    expect(existsSync(join(parentDir, 'batched-nav-mismatch'))).toBe(false);
  });

  it('includes boundary frames on the default single-scene recapture path', async () => {
    const root = tempDir();
    const { source, plan } = makeExecutablePlan(root);
    const boundary = 900;
    const recorderFrames = [0, 400, boundary, 850].map((tMs, index) => ({
      file: `edge-${index}.jpg`,
      tMs,
      width: 1920,
      height: 1080,
    }));
    const result = await executeRegeneration(plan, {
      project,
      runDir: source.runDir,
      outputDir: join(root, 'single-edge'),
      approve: true,
      export: false,
      recorder: async (_recProject, options) =>
        fakeRun(options.outputDir, {
          timeline: {
            viewport: { width: 1920, height: 1080 },
            endedAtMs: boundary,
            events: [{ type: 'navigate', tMs: 0, url: base }],
          },
          frames: recorderFrames,
        }) as never,
    });
    expect(result.recapturedRuns[0]?.frames).toBe(4);
    expect(result.recapturedRuns[0]?.durationMs).toBe(boundary);
    const outFrames = JSON.parse(
      readFileSync(join(root, 'single-edge', 'frames.json'), 'utf8'),
    ) as CapturedFrame[];
    expect(outFrames.filter((frame) => frame.file.includes('edge-3.jpg'))).toHaveLength(1);
  });

  it('assigns batched boundary navigation and frames exclusively with timing fidelity', async () => {
    const root = tempDir();
    const multiProject: JourneyProject = {
      schemaVersion: 1,
      name: 'Acme demo',
      target: { url: base },
      presentation,
      steps: [
        { id: 'step-001', scene: 'Overview', action: 'navigate', url: `${base}/` },
        { id: 'step-002', scene: 'Overview', action: 'wait', durationMs: 500 },
        { id: 'step-003', scene: 'Pricing', action: 'navigate', url: `${base}/pricing` },
        { id: 'step-004', scene: 'Pricing', action: 'wait', durationMs: 500 },
        { id: 'step-005', scene: 'Reports', action: 'navigate', url: `${base}/reports` },
        {
          id: 'step-006',
          scene: 'Reports',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Generate report' },
        },
      ],
    };
    const runId = 'multi-source';
    const runDir = join(root, runId);
    mkdirSync(join(runDir, 'frames'), { recursive: true });
    const sourceFrames: CapturedFrame[] = [0, 500, 1000, 1500, 2000, 2500].map((tMs, index) => ({
      file: `frame-${index}.jpg`,
      tMs,
      width: 1920,
      height: 1080,
    }));
    for (const frame of sourceFrames)
      writeFileSync(join(runDir, 'frames', frame.file), `frame-${frame.file}`);
    const sourceTimeline: Timeline = {
      viewport: { width: 1920, height: 1080 },
      endedAtMs: 3000,
      events: [
        { type: 'navigate', tMs: 0, url: `${base}/` },
        { type: 'navigate', tMs: 1000, url: `${base}/pricing` },
        { type: 'navigate', tMs: 2000, url: `${base}/reports` },
      ],
    };
    writeFileSync(join(runDir, 'timeline.json'), `${JSON.stringify(sourceTimeline, null, 2)}\n`);
    writeFileSync(join(runDir, 'frames.json'), `${JSON.stringify(sourceFrames, null, 2)}\n`);
    const provenance = buildSceneProvenance(
      multiProject,
      {
        runId,
        projectFile: 'demo.journey.json',
        videoFile: null,
        timeline: sourceTimeline,
        frames: sourceFrames,
        timelineDigest: sha256(`${JSON.stringify(sourceTimeline, null, 2)}\n`),
        framesManifestDigest: sha256(`${JSON.stringify(sourceFrames, null, 2)}\n`),
      },
      { snapshots: snapshotsFromDiscovery(discovery('Generate report')) },
    );
    writeFileSync(join(runDir, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`);
    const changedProject: JourneyProject = {
      ...multiProject,
      steps: multiProject.steps.map((step) => {
        if (step.id === 'step-004') return { ...step, durationMs: 700 };
        if (step.id === 'step-006') {
          return {
            ...step,
            target: { strategy: 'role', role: 'button', name: 'Create report' },
          };
        }
        return step;
      }),
    };
    const plan = buildRegenerationPlan(
      changedProject,
      assessProject(changedProject, { runDir, freshDiscovery: discovery('Create report') }),
      provenance,
    );
    const boundaryMs = 1050;
    const batchedFrames = [150, 400, 700, boundaryMs, 1300, 1700, 2100].map((tMs, index) => ({
      file: `batched-${index}.jpg`,
      tMs,
      width: 1920,
      height: 1080,
    }));
    const batchedTimeline: Timeline = {
      viewport: { width: 1920, height: 1080 },
      endedAtMs: 2100,
      events: [
        { type: 'navigate', tMs: 150, url: `${base}/pricing` },
        { type: 'wait', tMs: 500 },
        { type: 'navigate', tMs: boundaryMs, url: `${base}/reports` },
        { type: 'click', tMs: 1500, x: 0, y: 0, box: null, label: 'Create report' },
      ],
    };
    const result = await executeRegeneration(plan, {
      project: changedProject,
      runDir,
      outputDir: join(root, 'regenerated-boundary'),
      approve: true,
      batchIndependentRecaptures: true,
      recorder: async (_recProject, options) =>
        fakeRun(options.outputDir, {
          runName: 'batched-recapture',
          timeline: batchedTimeline,
          frames: batchedFrames,
        }) as never,
      exporter: async (runDir) => {
        writeFileSync(join(runDir, 'export-select.mp4'), 'fake-mp4');
        return join(runDir, 'export-select.mp4');
      },
    });
    expect(result.recapturedRuns.map((entry) => entry.durationMs)).toEqual([900, 1050]);
    const outTimeline = JSON.parse(
      readFileSync(join(join(root, 'regenerated-boundary'), 'timeline.json'), 'utf8'),
    ) as Timeline;
    const navigations = outTimeline.events.filter((event) => event.type === 'navigate');
    expect(navigations.map((event) => event.url)).toEqual([
      `${base}/`,
      `${base}/pricing`,
      `${base}/reports`,
    ]);
    const reportsBoundary = navigations.find((event) => event.url === `${base}/reports`);
    expect(reportsBoundary).toBeTruthy();
    expect(
      navigations.filter(
        (event) => event.url === `${base}/reports` && event.tMs === reportsBoundary!.tMs,
      ),
    ).toHaveLength(1);
    expect(outTimeline.endedAtMs).toBe(result.timeline.durationMs);
    const outFrames = JSON.parse(
      readFileSync(join(join(root, 'regenerated-boundary'), 'frames.json'), 'utf8'),
    ) as CapturedFrame[];
    const boundaryFrames = outFrames.filter((frame) => frame.file.includes('batched-3.jpg'));
    expect(boundaryFrames).toHaveLength(1);
    expect(boundaryFrames[0]!.tMs).toBeGreaterThan(500);
  });

  it('recaptures changed scenes at the recorded portrait viewport', async () => {
    const root = tempDir();
    const viewport = { width: 450, height: 800 };
    const { source, plan } = makeExecutablePlan(root, viewport);
    const outputDir = join(root, 'regenerated-portrait');
    let seenCapture: unknown;
    const result = await executeRegeneration(plan, {
      project,
      runDir: source.runDir,
      outputDir,
      approve: true,
      recorder: async (_recProject, options) => {
        seenCapture = options.capture;
        return fakeRun(options.outputDir, { viewport }) as never;
      },
      exporter: async (runDir) => {
        const output = join(runDir, 'export-select.mp4');
        writeFileSync(output, 'fake-mp4');
        return output;
      },
    });
    expect(seenCapture).toEqual({ viewport });
    expect(result.recapturedScenes).toEqual(['Onboarding']);
    expect(result.timeline).toMatchObject({ width: 450, height: 800 });
    const outTimeline = JSON.parse(
      readFileSync(join(outputDir, 'timeline.json'), 'utf8'),
    ) as Timeline;
    expect(outTimeline.viewport).toEqual(viewport);
    const outFrames = JSON.parse(
      readFileSync(join(outputDir, 'frames.json'), 'utf8'),
    ) as CapturedFrame[];
    expect(outFrames.every((frame) => frame.width === 450 && frame.height === 800)).toBe(true);
  });

  it('refuses unapproved, stale, tampered, unsafe and overwriting executions', async () => {
    const root = tempDir();
    const { source, plan } = makeExecutablePlan(root);
    const recorder = async (_p: unknown, options: { outputDir: string }) =>
      fakeRun(options.outputDir) as never;
    await expect(
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir: join(root, 'out'),
        approve: false,
        recorder,
      }),
    ).rejects.toThrow(/explicit approval/);

    await expect(
      executeRegeneration(plan, {
        project: { ...project, name: 'Changed project' },
        runDir: source.runDir,
        outputDir: join(root, 'out'),
        approve: true,
        recorder,
      }),
    ).rejects.toThrow(/Project changed/);

    await expect(
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir: join(source.runDir, 'inside'),
        approve: true,
        recorder,
      }),
    ).rejects.toThrow(/new destination outside/);

    mkdirSync(join(root, 'existing'));
    await expect(
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir: join(root, 'existing'),
        approve: true,
        recorder,
      }),
    ).rejects.toThrow(/already exists/);

    const tamperedPlan = structuredClone(plan);
    tamperedPlan.scenes[0]!.capture!.startMs = 1;
    await expect(
      executeRegeneration(tamperedPlan, {
        project,
        runDir: source.runDir,
        outputDir: join(root, 'out'),
        approve: true,
        recorder,
      }),
    ).rejects.toThrow(/no longer matches recorded provenance/);

    // Modified source frame manifest is rejected and leaves no output behind.
    const originalFrames = readFileSync(join(source.runDir, 'frames.json'), 'utf8');
    writeFileSync(join(source.runDir, 'frames.json'), `${originalFrames} `);
    await expect(
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir: join(root, 'out'),
        approve: true,
        recorder,
      }),
    ).rejects.toThrow(/failed digest verification/);
    writeFileSync(join(source.runDir, 'frames.json'), originalFrames);
    expect(existsSync(join(root, 'out'))).toBe(false);

    // A failed recorder must not create the destination or change the source.
    await expect(
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir: join(root, 'failed-out'),
        approve: true,
        recorder: async (_p, options) => {
          fakeRun(options.outputDir, { fail: true });
          return fakeRun(options.outputDir) as never;
        },
      }),
    ).rejects.toThrow(RegenerationExecutionError);
    expect(existsSync(join(root, 'failed-out'))).toBe(false);
    expect(readFileSync(join(source.runDir, 'timeline.json'), 'utf8')).toBe(source.timelineRaw);

    const blockedPlan = { ...plan, summary: { ...plan.summary, executable: false } };
    await expect(
      executeRegeneration(blockedPlan, {
        project,
        runDir: source.runDir,
        outputDir: join(root, 'blocked-out'),
        approve: true,
        recorder,
      }),
    ).rejects.toThrow(/executable flag|not executable/);
  });

  it('rejects junction destination escapes and keeps one valid output under concurrent execution', async () => {
    const root = tempDir();
    const { source, plan } = makeExecutablePlan(root);
    const recorder = async (_p: unknown, options: { outputDir: string }) =>
      fakeRun(options.outputDir) as never;
    const exporter = async (runDir: string) => {
      const output = join(runDir, 'export-select.mp4');
      writeFileSync(output, 'fake-mp4');
      return output;
    };
    const link = join(root, 'link-to-source-run');
    symlinkSync(source.runDir, link, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir: join(link, 'escape-out'),
        approve: true,
        recorder,
      }),
    ).rejects.toThrow(/outside the source run folder/);
    expect(existsSync(join(source.runDir, 'escape-out'))).toBe(false);

    const outputDir = join(root, 'race-out');
    const results = await Promise.allSettled([
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir,
        approve: true,
        recorder,
        exporter,
      }),
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir,
        approve: true,
        recorder,
        exporter,
      }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(existsSync(join(outputDir, 'regeneration.json'))).toBe(true);
    expect(readFileSync(join(source.runDir, 'timeline.json'), 'utf8')).toBe(source.timelineRaw);
  });

  it('refuses to commit when a source frame file changes during regeneration', async () => {
    const root = tempDir();
    const { source, plan } = makeExecutablePlan(root);
    const frameFile = join(source.runDir, 'frames', 'frame-0.jpg');
    const original = readFileSync(frameFile, 'utf8');
    await expect(
      executeRegeneration(plan, {
        project,
        runDir: source.runDir,
        outputDir: join(root, 'frame-changed-out'),
        approve: true,
        export: false,
        recorder: async (_p: unknown, options: { outputDir: string }) => {
          writeFileSync(frameFile, 'tampered-during-regeneration');
          return fakeRun(options.outputDir) as never;
        },
      }),
    ).rejects.toThrow(/Source run changed/);
    expect(existsSync(join(root, 'frame-changed-out'))).toBe(false);
    writeFileSync(frameFile, original);
  });
});
