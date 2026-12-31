import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectSchema } from '@journey/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { makeRun, TEST_PRESENTATION } from '../drift/test-helpers.js';
import {
  PresentationRegenerationError,
  regeneratePresentationOnly,
  type PresentationRegenerationOptions,
} from './regeneration.js';

const steps = [
  { id: 'step-001', action: 'navigate' as const, url: 'http://app.test/' },
  { id: 'step-002', action: 'wait' as const, durationMs: 400 },
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-presentation-only-'));
  dirs.push(dir);
  return dir;
}

function makeSourceRun(
  dir: string,
  name = 'source-run',
): { sourceRunDir: string; sourceProject: ReturnType<typeof projectSchema.parse> } {
  const sourceRunDir = join(dir, name);
  makeRun(sourceRunDir, {
    steps,
    events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/' }],
    endedAtMs: 600,
    frames: [
      { file: '001.png', tMs: 100, presentedAtMs: 100, paint: [10, 20, 30] },
      { file: '002.png', tMs: 400, presentedAtMs: 400, paint: [30, 40, 50] },
    ],
    presentation: TEST_PRESENTATION,
  });
  const sourceProject = projectSchema.parse({
    schemaVersion: 1,
    name: 'Drift fixture',
    target: { url: 'http://app.test/' },
    presentation: TEST_PRESENTATION,
    steps,
  });
  return { sourceRunDir, sourceProject };
}

function editedProject(
  sourceProject: ReturnType<typeof projectSchema.parse>,
  changes: { steps?: typeof steps; presentation?: Record<string, unknown> } = {},
) {
  return projectSchema.parse({
    ...sourceProject,
    ...(changes.steps === undefined ? {} : { steps: changes.steps }),
    presentation: {
      ...sourceProject.presentation,
      theme: 'light',
      ...changes.presentation,
    },
  });
}

describe('presentation-only regeneration validation', () => {
  it('refuses changed steps with a typed error and leaves no staging behind', async () => {
    const dir = workspace();
    const { sourceRunDir, sourceProject } = makeSourceRun(dir);
    const project = editedProject(sourceProject, {
      steps: [steps[0]!, { id: 'step-002', action: 'wait', durationMs: 800 }],
    });
    const outDir = join(dir, 'changed-steps');
    await expect(
      regeneratePresentationOnly(sourceRunDir, { project, outDir }),
    ).rejects.toMatchObject({
      name: 'PresentationRegenerationError',
      code: 'presentation.steps-changed',
    });
    expect(existsSync(outDir)).toBe(false);
    expect(readdirSync(dir).filter((entry) => entry.includes('.partial-'))).toEqual([]);
  });

  it('refuses a source run without its stored project', async () => {
    const dir = workspace();
    const { sourceRunDir, sourceProject } = makeSourceRun(dir);
    rmSync(join(sourceRunDir, 'demo.journey.json'));
    await expect(
      regeneratePresentationOnly(sourceRunDir, {
        project: editedProject(sourceProject),
        outDir: join(dir, 'output'),
      }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-source' });
  });

  it('refuses a source run with a missing frame file', async () => {
    const dir = workspace();
    const { sourceRunDir, sourceProject } = makeSourceRun(dir);
    rmSync(join(sourceRunDir, 'frames', '002.png'));
    await expect(
      regeneratePresentationOnly(sourceRunDir, {
        project: editedProject(sourceProject),
        outDir: join(dir, 'output'),
      }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-source' });
  });

  it('refuses an existing output directory unless replace is set', async () => {
    const dir = workspace();
    const { sourceRunDir, sourceProject } = makeSourceRun(dir);
    const outDir = join(dir, 'existing');
    makeRun(outDir, {
      steps,
      events: [],
      endedAtMs: 600,
      frames: [{ file: '001.png', tMs: 0, paint: [1, 2, 3] }],
    });
    await expect(
      regeneratePresentationOnly(sourceRunDir, {
        project: editedProject(sourceProject),
        outDir,
      }),
    ).rejects.toMatchObject({ code: 'presentation.exists' });
    expect(existsSync(join(outDir, 'run.json'))).toBe(true);
  });

  it('refuses output paths that overlap the source run', async () => {
    const dir = workspace();
    const { sourceRunDir, sourceProject } = makeSourceRun(dir);
    const project = editedProject(sourceProject);
    await expect(
      regeneratePresentationOnly(sourceRunDir, {
        project,
        outDir: join(sourceRunDir, 'nested'),
      }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-output' });
    await expect(
      regeneratePresentationOnly(sourceRunDir, { project, outDir: dir }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-output' });
    await expect(
      regeneratePresentationOnly(sourceRunDir, { project, outDir: sourceRunDir }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-output' });
  });

  it('refuses an output path reached through a symlink into the source run', async () => {
    const dir = workspace();
    const { sourceRunDir, sourceProject } = makeSourceRun(dir);
    const link = join(dir, 'source-link');
    symlinkSync(sourceRunDir, link, process.platform === 'win32' ? 'junction' : 'dir');
    const outDir = join(link, 'new', 'output');
    await expect(
      regeneratePresentationOnly(sourceRunDir, {
        project: editedProject(sourceProject),
        outDir,
      }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-output' });
    expect(existsSync(join(sourceRunDir, 'new'))).toBe(false);
  });

  it('validates the target project and mutually exclusive project inputs', async () => {
    const dir = workspace();
    const { sourceRunDir, sourceProject } = makeSourceRun(dir);
    await expect(
      regeneratePresentationOnly(sourceRunDir, {
        project: { ...sourceProject, steps: [] } as never,
        outDir: join(dir, 'output'),
      }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-project' });
    await expect(
      regeneratePresentationOnly(sourceRunDir, {
        project: editedProject(sourceProject),
        projectPath: join(dir, 'also.journey.json'),
        outDir: join(dir, 'output'),
      }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-project' });
  });

  it('refuses unsupported formats, qualities and an aborted signal', async () => {
    const dir = workspace();
    const { sourceRunDir, sourceProject } = makeSourceRun(dir);
    const project = editedProject(sourceProject);
    const base: PresentationRegenerationOptions = {
      project,
      outDir: join(dir, 'output'),
    };
    await expect(
      regeneratePresentationOnly(sourceRunDir, { ...base, format: 'avi' as never }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-output' });
    await expect(
      regeneratePresentationOnly(sourceRunDir, { ...base, quality: 'ultra' as never }),
    ).rejects.toMatchObject({ code: 'presentation.invalid-output' });
    const controller = new AbortController();
    controller.abort();
    await expect(
      regeneratePresentationOnly(sourceRunDir, { ...base, signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'presentation.cancelled' });
    expect(existsSync(base.outDir)).toBe(false);
  });

  it('is an Error with a stable name and code', () => {
    const error = new PresentationRegenerationError('presentation.invalid-source', 'bad');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('PresentationRegenerationError');
    expect(error.code).toBe('presentation.invalid-source');
  });
});
