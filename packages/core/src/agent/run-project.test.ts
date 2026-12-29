import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSession, DesktopProject } from '@journey/protocol';
import { writeDesktopProjection } from './projection.js';
import { applyDesktopProjectToRun } from './run-project.js';

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-run-project-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3J0QAAAABJRU5ErkJggg==',
  'base64',
);

const session: AgentSession = {
  schemaVersion: 1,
  kind: 'agent.session',
  id: 'session-run-project',
  createdAt: '2026-12-24T00:00:00.000Z',
  platform: 'windows',
  instruction: 'Click save and type a note',
  model: { provider: 'script', name: 'scripted' },
  outcome: 'completed',
  entries: [
    {
      action: {
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'click', point: { x: 420, y: 150 }, button: 'left' },
      },
      app: 'notepad.exe',
      startedAt: '2026-12-24T00:00:00.000Z',
      grounding: {
        strategy: 'ax-exact',
        role: 'Button',
        name: 'Save',
        bounds: { x: 100, y: 50, width: 200, height: 100 },
        confidence: 'high',
      },
      risk: 'reversible',
      decision: 'allow',
      result: 'executed',
      durationMs: 500,
    },
    {
      action: {
        kind: 'keys',
        id: 'a2',
        input: { type: 'text', text: '[redacted 5 chars]' },
      },
      app: 'notepad.exe',
      startedAt: '2026-12-24T00:00:01.500Z',
      risk: 'reversible',
      decision: 'allow',
      result: 'executed',
      durationMs: 400,
    },
  ],
};

function writeRecording(): string {
  const dir = tempDir();
  mkdirSync(join(dir, 'frames'), { recursive: true });
  for (const file of ['00001.png', '00002.png', '00003.png', '00004.png']) {
    writeFileSync(join(dir, 'frames', file), PNG);
  }
  writeFileSync(
    join(dir, 'frames.json'),
    JSON.stringify([
      { file: '00001.png', tMs: 0, width: 320, height: 200, stepId: 'a1', phase: 'before' },
      { file: '00002.png', tMs: 500, width: 320, height: 200, stepId: 'a1', phase: 'after' },
      { file: '00003.png', tMs: 1_500, width: 320, height: 200, stepId: 'a2', phase: 'before' },
      { file: '00004.png', tMs: 1_900, width: 320, height: 200, stepId: 'a2', phase: 'after' },
    ]),
  );
  writeFileSync(
    join(dir, 'recording.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: 'agent.recording',
      sessionId: session.id,
      createdAt: '2026-12-24T00:00:00.000Z',
      endedAtMs: 1_900,
      geometry: {
        bounds: { x: 100, y: 50, width: 640, height: 400 },
        frame: { width: 320, height: 200 },
        scale: 0.5,
      },
      viewport: { width: 320, height: 200 },
      frames: 4,
      framesBytes: PNG.length * 4,
      maxBytes: 1_000_000,
      actions: [
        { id: 'a1', kind: 'pointer', startedAtMs: 0, endedAtMs: 500, result: 'executed' },
        { id: 'a2', kind: 'keys', startedAtMs: 1_500, endedAtMs: 1_900, result: 'executed' },
      ],
    }),
  );
  return dir;
}

function projectRun(): { runDir: string; project: DesktopProject } {
  const written = writeDesktopProjection(session, writeRecording(), {
    outputDir: tempDir(),
    name: 'Editable flow',
    maxIdleGapMs: 1_000,
  });
  return { runDir: written.runDir, project: written.project };
}

describe('applyDesktopProjectToRun', () => {
  it('reproduces the stored timeline and frame timing for an unchanged project', () => {
    const { runDir, project } = projectRun();
    const beforeTimeline = JSON.parse(readFileSync(join(runDir, 'timeline.json'), 'utf8'));
    const beforeFrames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
      file: string;
      tMs: number;
    }>;

    const updated = applyDesktopProjectToRun(runDir, project);

    expect(updated.project.steps.map((step) => ({ atMs: step.atMs, holdMs: step.holdMs }))).toEqual(
      project.steps.map((step) => ({ atMs: step.atMs, holdMs: step.holdMs })),
    );
    expect(updated.timeline).toEqual(beforeTimeline);
    expect(updated.frames.map((frame) => ({ file: frame.file, tMs: frame.tMs }))).toEqual(
      beforeFrames.map((frame) => ({ file: frame.file, tMs: frame.tMs })),
    );
    expect(updated.frames.every((frame) => frame.stepId !== undefined)).toBe(true);
    expect(updated.frames.every((frame) => frame.phase !== undefined)).toBe(true);
    expect(JSON.parse(readFileSync(join(runDir, 'demo.journey.json'), 'utf8'))).toEqual(
      updated.project,
    );
  });

  it('re-schedules steps, frames and timeline when the project is edited', () => {
    const { runDir, project } = projectRun();
    const edited: DesktopProject = {
      ...project,
      presentation: { ...project.presentation, width: 640, height: 360, fps: 8 },
      steps: [
        { ...project.steps[1]!, holdMs: 400 },
        { ...project.steps[0]!, holdMs: 1_200, scene: 'Notes' },
      ],
    };

    const updated = applyDesktopProjectToRun(runDir, edited);

    expect(updated.project.presentation).toMatchObject({ width: 640, height: 360, fps: 8 });
    expect(updated.project.steps.map((step) => step.id)).toEqual(['a2', 'a1']);
    expect(updated.project.steps[0]).toMatchObject({ id: 'a2', atMs: 0, holdMs: 400 });
    expect(updated.project.steps[1]).toMatchObject({
      id: 'a1',
      atMs: 1_400,
      holdMs: 1_200,
      scene: 'Notes',
    });
    expect(updated.frames.map((frame) => [frame.file, frame.tMs])).toEqual([
      ['00003.png', 0],
      ['00004.png', 400],
      ['00001.png', 1_400],
      ['00002.png', 2_600],
    ]);
    expect(updated.timeline.events).toMatchObject([
      { type: 'type', tMs: 0 },
      { type: 'click', tMs: 1_400 },
    ]);
    expect(updated.timeline.endedAtMs).toBe(2_900);
    expect(JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8'))).toEqual(updated.frames);
    expect(JSON.parse(readFileSync(join(runDir, 'timeline.json'), 'utf8'))).toEqual(
      updated.timeline,
    );
    expect(JSON.parse(readFileSync(join(runDir, 'demo.journey.json'), 'utf8'))).toEqual(
      updated.project,
    );

    // Removing a step drops its frames from the render list but never deletes
    // the stored image files.
    const removed = applyDesktopProjectToRun(runDir, {
      ...updated.project,
      steps: [{ ...updated.project.steps[1]!, holdMs: 600 }],
    });
    expect(removed.project.steps).toMatchObject([{ id: 'a1', atMs: 0, holdMs: 600 }]);
    expect(removed.frames.map((frame) => [frame.file, frame.tMs])).toEqual([
      ['00001.png', 0],
      ['00002.png', 600],
    ]);
    expect(removed.timeline.endedAtMs).toBe(900);
    expect(existsSync(join(runDir, 'frames', '00003.png'))).toBe(true);
  });

  it('records Studio edit rebuild time in the run manifest and keeps earlier timings', () => {
    const { runDir, project } = projectRun();
    const manifestPath = join(runDir, 'run.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, timings: { exportMs: 42 } }));

    const updated = applyDesktopProjectToRun(runDir, {
      ...project,
      steps: [{ ...project.steps[0]!, holdMs: 500 }],
    });

    expect(updated.rebuildMs).toBeGreaterThanOrEqual(0);
    const saved = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      timings?: { exportMs?: number; rebuildMs?: number };
    };
    expect(saved.timings).toEqual({ exportMs: 42, rebuildMs: updated.rebuildMs });
  });

  it('re-times old projected runs whose frames have no step identity', () => {
    const { runDir, project } = projectRun();
    const framesPath = join(runDir, 'frames.json');
    const stored = JSON.parse(readFileSync(framesPath, 'utf8')) as Array<Record<string, unknown>>;
    writeFileSync(
      framesPath,
      JSON.stringify(
        stored.map(({ file, tMs, width, height }) => ({ file, tMs, width, height })),
        null,
        2,
      ),
    );
    const edited: DesktopProject = {
      ...project,
      steps: [{ ...project.steps[0]!, holdMs: 700 }, { ...project.steps[1]! }],
    };

    const updated = applyDesktopProjectToRun(runDir, edited);

    expect(
      updated.frames.map((frame) => [frame.file, frame.tMs, frame.stepId, frame.phase]),
    ).toEqual([
      ['00001.png', 0, 'a1', 'before'],
      ['00002.png', 700, 'a1', 'after'],
      ['00003.png', 1_700, 'a2', 'before'],
      ['00004.png', 2_100, 'a2', 'after'],
    ]);
    expect(updated.timeline.events).toMatchObject([
      { type: 'click', tMs: 0 },
      { type: 'type', tMs: 1_700 },
    ]);
    expect(updated.timeline.endedAtMs).toBe(2_400);
  });

  it('rejects mismatched identity, unknown steps or frames, empty frames and non-desktop runs', () => {
    const { runDir, project } = projectRun();
    const projectPath = join(runDir, 'demo.journey.json');
    const timelinePath = join(runDir, 'timeline.json');
    const framesPath = join(runDir, 'frames.json');
    const beforeProject = readFileSync(projectPath, 'utf8');
    const beforeTimeline = readFileSync(timelinePath, 'utf8');
    const beforeFrames = readFileSync(framesPath, 'utf8');
    const unchanged = () => {
      expect(readFileSync(projectPath, 'utf8')).toBe(beforeProject);
      expect(readFileSync(timelinePath, 'utf8')).toBe(beforeTimeline);
      expect(readFileSync(framesPath, 'utf8')).toBe(beforeFrames);
    };

    const mismatch: DesktopProject = {
      ...project,
      source: { ...project.source!, sessionId: 'another-session' },
    };
    expect(() => applyDesktopProjectToRun(runDir, mismatch)).toThrow(/different session/);
    unchanged();

    const { source: _source, ...withoutSource } = project;
    expect(() => applyDesktopProjectToRun(runDir, withoutSource)).toThrow(/session identity/);
    unchanged();

    const unknownStep = {
      ...project,
      steps: [{ ...project.steps[0]!, id: 'not-a-run-step' }],
    };
    expect(() => applyDesktopProjectToRun(runDir, unknownStep)).toThrow(/existing run steps/);
    unchanged();

    const storedFrames = JSON.parse(beforeFrames) as Array<Record<string, unknown>>;
    writeFileSync(
      framesPath,
      JSON.stringify(
        storedFrames.map((frame, index) => (index === 0 ? { ...frame, stepId: 'ghost' } : frame)),
      ),
    );
    expect(() => applyDesktopProjectToRun(runDir, project)).toThrow(/unknown step/);
    writeFileSync(framesPath, beforeFrames);

    // Keeping only a step whose frames were all removed leaves nothing to export.
    const firstOnly = storedFrames.filter((frame) => frame.stepId === 'a1');
    writeFileSync(framesPath, JSON.stringify(firstOnly));
    expect(() =>
      applyDesktopProjectToRun(runDir, { ...project, steps: [project.steps[1]!] }),
    ).toThrow(/no stored frames/);
    writeFileSync(framesPath, beforeFrames);
    unchanged();

    const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(join(runDir, 'run.json'), JSON.stringify({ ...manifest, source: 'browser' }));
    expect(() => applyDesktopProjectToRun(runDir, project)).toThrow(/projected desktop runs/);
    unchanged();
  });
});
