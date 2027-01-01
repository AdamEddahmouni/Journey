import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSession } from '@journey/protocol';
import { exportRun } from '../replay/index.js';
import { DesktopRecorder } from '../desktop/recording.js';
import { FakeDesktop } from '../desktop/fake.js';
import { frameGeometryOf, type ScreenFrame } from '../desktop/surface.js';
import { runAgentSession } from '../desktop/loop.js';
import { projectSessionToDesktopProject, writeDesktopProjection } from './projection.js';
import { applyDesktopProjectToRun } from './run-project.js';

// Export shells out to FFmpeg; CI verify jobs do not install it, so this test
// is skipped there like the other media export tests.
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-m3-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function png(width: number, height: number, color: string): Buffer {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

function frameGeometry() {
  return frameGeometryOf({ x: 100, y: 50, width: 640, height: 400 }, { width: 320, height: 200 });
}

class FrameDesktop extends FakeDesktop {
  frames = 0;
  override async captureFrame(): Promise<ScreenFrame> {
    this.frames += 1;
    return {
      png: png(320, 200, this.frames % 2 === 0 ? '#1d4ed8' : '#0f172a'),
      geometry: frameGeometry(),
    };
  }
}

const recordedSession: AgentSession = {
  schemaVersion: 1,
  kind: 'agent.session',
  id: 'session-fixture',
  createdAt: '2026-12-24T00:00:00.000Z',
  platform: 'windows',
  instruction: 'Show the save flow',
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
      app: 'terminal.exe',
      startedAt: '2026-12-24T00:00:10.000Z',
      risk: 'consequential',
      decision: 'confirm',
      result: 'executed',
      durationMs: 400,
    },
    {
      action: {
        kind: 'pointer',
        id: 'a3',
        gesture: { type: 'click', point: { x: 1, y: 1 }, button: 'left' },
      },
      startedAt: '2026-12-24T00:00:12.000Z',
      risk: 'reversible',
      decision: 'deny',
      result: 'refused',
    },
  ],
};

interface FixtureFrame {
  file: string;
  tMs: number;
  width: number;
  height: number;
  stepId?: string;
  phase?: 'before' | 'after';
}

interface FixtureAction {
  id: string;
  kind: string;
  app?: string;
  startedAtMs: number;
  endedAtMs?: number;
  result?: string;
}

function writeRecordingFixture(
  sessionId: string,
  fixture: { frames: FixtureFrame[]; actions: FixtureAction[]; endedAtMs: number },
): string {
  const dir = tempDir();
  mkdirSync(join(dir, 'frames'), { recursive: true });
  fixture.frames.forEach((frame, index) => {
    writeFileSync(
      join(dir, 'frames', frame.file),
      png(320, 200, index % 2 === 0 ? '#111827' : '#1d4ed8'),
    );
  });
  writeFileSync(join(dir, 'frames.json'), JSON.stringify(fixture.frames));
  writeFileSync(
    join(dir, 'recording.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: 'agent.recording',
      sessionId,
      createdAt: '2026-12-24T00:00:00.000Z',
      endedAtMs: fixture.endedAtMs,
      geometry: frameGeometry(),
      viewport: { width: 320, height: 200 },
      frames: fixture.frames.length,
      framesBytes: 100,
      maxBytes: 1_000_000,
      actions: fixture.actions,
    }),
  );
  writeFileSync(join(dir, 'session.json'), JSON.stringify(recordedSession));
  return dir;
}

function writeRawRecording(sessionId: string, offsetMs = 0): string {
  return writeRecordingFixture(sessionId, {
    frames: [
      {
        file: '00001.png',
        tMs: offsetMs,
        width: 320,
        height: 200,
        stepId: 'a1',
        phase: 'before',
      },
      {
        file: '00002.png',
        tMs: 10_000 + offsetMs,
        width: 320,
        height: 200,
        stepId: 'a2',
        phase: 'after',
      },
    ],
    actions: [
      {
        id: 'a1',
        kind: 'pointer',
        startedAtMs: offsetMs,
        endedAtMs: 500 + offsetMs,
        result: 'executed',
      },
      {
        id: 'a2',
        kind: 'keys',
        startedAtMs: 10_000 + offsetMs,
        endedAtMs: 10_400 + offsetMs,
        result: 'executed',
      },
    ],
    endedAtMs: 10_400 + offsetMs,
  });
}

describe('desktop recording and projection (M3)', () => {
  it('records opt-in frames and a timeline sidecar through the agent loop', async () => {
    const runs = tempDir();
    const surface = new FrameDesktop([{ app: 'notepad.exe', title: 'Untitled - Notepad' }]);
    const recorder = new DesktopRecorder(surface, { outputDir: runs, sessionId: 'session-rec' });
    const actions = [
      { kind: 'pointer', id: 'x', gesture: { type: 'click', point: { x: 200, y: 150 } } },
      { kind: 'keys', id: 'x', input: { type: 'text', text: 'hello' } },
    ];
    const session = await runAgentSession({
      sessionId: 'session-rec',
      instruction: 'Click and type',
      surface,
      planner: { propose: async () => actions.shift() },
      model: { provider: 'script', name: 'scripted' },
      recorder,
    });
    expect(session.outcome).toBe('completed');
    expect(recorder.error()).toBeNull();
    expect(recorder.runDir).not.toBeNull();
    const runDir = recorder.runDir!;
    expect(recorder.frames.length).toBe(4);
    expect(existsSync(join(runDir, 'frames', '00001.png'))).toBe(true);
    expect(existsSync(join(runDir, 'frames.json'))).toBe(true);
    expect(existsSync(join(runDir, 'timeline.json'))).toBe(true);
    expect(existsSync(join(runDir, 'recording.json'))).toBe(true);
    expect(existsSync(join(runDir, 'session.json'))).toBe(true);
    const recorded = JSON.parse(readFileSync(join(runDir, 'recording.json'), 'utf8')) as {
      geometry: { frame: { width: number; height: number } };
      actions: Array<{ id: string; startedAtMs: number }>;
    };
    expect(recorded.geometry.frame).toEqual({ width: 320, height: 200 });
    expect(recorded.actions.map((action) => action.id)).toEqual(['a1', 'a2']);
    const timeline = JSON.parse(readFileSync(join(runDir, 'timeline.json'), 'utf8')) as {
      viewport: { width: number; height: number };
      events: Array<{ type: string; x?: number; y?: number }>;
    };
    expect(timeline.viewport).toEqual({ width: 320, height: 200 });
    // Physical (200,150) maps to frame (50,50) with origin (100,50) and scale 2.
    expect(timeline.events[0]).toMatchObject({ type: 'click', x: 50, y: 50 });
    expect(JSON.stringify(timeline.events)).not.toContain('hello');
  });

  it('projects executed entries, trims idle time, maps focus and reports redaction', () => {
    const recordingDir = writeRawRecording(recordedSession.id);
    const result = projectSessionToDesktopProject(recordedSession, {
      recordingDir,
      name: 'Save flow',
      maxIdleGapMs: 1_000,
      presentation: { width: 640, height: 360, fps: 8 },
    });
    expect(result.project.schemaVersion).toBe(2);
    expect(result.project.steps).toHaveLength(2);
    expect(result.project.steps.map((step) => step.id)).toEqual(['a1', 'a2']);
    expect(result.project.steps[0]).toMatchObject({
      scene: 'notepad.exe',
      atMs: 0,
      holdMs: 500,
      focus: { x: 0, y: 0, width: 0.3125, height: 0.25 },
      description: 'click 420,150',
    });
    expect(result.project.steps[1]!.atMs).toBe(1_500);
    expect(result.project.steps[1]!.holdMs).toBe(400);
    expect(result.project.steps[1]!.scene).toBe('terminal.exe');
    expect(result.project.steps[0]!.description).not.toContain('secret');
    expect(result.project.source?.redaction).toEqual({
      totalEntries: 3,
      executedEntries: 2,
      redactedEntries: 1,
      redactedActionIds: ['a2'],
    });
    expect(result.frames.map((frame) => frame.tMs)).toEqual([0, 1_500]);
    expect(result.timeline.viewport).toEqual({ width: 320, height: 200 });
    expect(result.timeline.events[0]).toMatchObject({ type: 'click', x: 160, y: 50 });
    expect(JSON.stringify(result.project)).not.toContain('secret-password');
    expect(() => projectSessionToDesktopProject({ ...recordedSession, entries: [] })).toThrow(
      /no executed actions/,
    );
  });

  it('caps the opening idle gap before the first action and frame', () => {
    const recordingDir = writeRawRecording(recordedSession.id, 60_000);
    const result = projectSessionToDesktopProject(recordedSession, {
      recordingDir,
      maxIdleGapMs: 1_000,
    });
    expect(result.project.steps.map((step) => [step.id, step.atMs, step.holdMs])).toEqual([
      ['a1', 1_000, 500],
      ['a2', 2_500, 400],
    ]);
    expect(result.frames.map((frame) => frame.tMs)).toEqual([1_000, 2_500]);
    expect(result.timeline.endedAtMs).toBe(3_200);
  });

  it('rejects live terminal actions instead of projecting them into a desktop project', () => {
    const terminalSession: AgentSession = {
      ...recordedSession,
      entries: [
        {
          action: { kind: 'terminal', id: 't1', operation: 'command', command: 'pnpm test' },
          risk: 'consequential',
          decision: 'allow',
          result: 'executed',
        },
      ],
    };
    expect(() => projectSessionToDesktopProject(terminalSession)).toThrow(/non-desktop actions/);
  });

  it('rejects a recording that belongs to another session', () => {
    const recordingDir = writeRawRecording('another-session');
    expect(() => projectSessionToDesktopProject(recordedSession, { recordingDir })).toThrow(
      /different session/,
    );
  });

  it('drops frames from actions that did not execute and keeps the projected run valid', () => {
    const failedSession: AgentSession = {
      ...recordedSession,
      entries: [recordedSession.entries[0]!, { ...recordedSession.entries[1]!, result: 'failed' }],
    };
    const recordingDir = writeRecordingFixture(failedSession.id, {
      frames: [
        { file: '00001.png', tMs: 0, width: 320, height: 200, stepId: 'a1', phase: 'before' },
        { file: '00002.png', tMs: 500, width: 320, height: 200, stepId: 'a1', phase: 'after' },
        { file: '00003.png', tMs: 1_000, width: 320, height: 200, stepId: 'a2', phase: 'before' },
        { file: '00004.png', tMs: 1_400, width: 320, height: 200, stepId: 'a2', phase: 'after' },
      ],
      actions: [
        {
          id: 'a1',
          kind: 'pointer',
          app: 'notepad.exe',
          startedAtMs: 0,
          endedAtMs: 500,
          result: 'executed',
        },
        { id: 'a2', kind: 'keys', startedAtMs: 1_000, endedAtMs: 1_400, result: 'failed' },
      ],
      endedAtMs: 1_400,
    });
    const result = projectSessionToDesktopProject(failedSession, {
      recordingDir,
      maxIdleGapMs: 1_000,
    });
    expect(result.project.steps.map((step) => step.id)).toEqual(['a1']);
    expect(result.frames.map((frame) => frame.file)).toEqual(['00001.png', '00002.png']);
    expect(result.warnings).toContain(
      'Skipped 2 frame(s) recorded for actions that did not execute.',
    );
    const expectedBytes =
      statSync(join(recordingDir, 'frames', '00001.png')).size +
      statSync(join(recordingDir, 'frames', '00002.png')).size;
    expect(result.project.source?.recording.frames).toBe(2);
    expect(result.project.source?.recording.framesBytes).toBe(expectedBytes);

    const written = writeDesktopProjection(failedSession, recordingDir, {
      outputDir: tempDir(),
      maxIdleGapMs: 1_000,
    });
    expect(written.frames.map((frame) => frame.file)).toEqual(['00001.png', '00002.png']);
    expect(
      (JSON.parse(readFileSync(join(written.runDir, 'frames.json'), 'utf8')) as unknown[]).length,
    ).toBe(2);
    const projectedMeta = JSON.parse(
      readFileSync(join(written.runDir, 'recording.json'), 'utf8'),
    ) as {
      frames: number;
      framesBytes: number;
      actions: Array<{ id: string; kind?: string; app?: string }>;
    };
    expect(projectedMeta.frames).toBe(2);
    expect(projectedMeta.framesBytes).toBe(expectedBytes);
    expect(projectedMeta.actions).toHaveLength(1);
    expect(projectedMeta.actions[0]).toMatchObject({
      id: 'a1',
      kind: 'pointer',
      app: 'notepad.exe',
    });
    expect(() => applyDesktopProjectToRun(written.runDir, written.project)).not.toThrow();
  });

  it.skipIf(!hasFfmpeg)(
    'writes a run directory and exports MP4/GIF and a cached re-export without desktop actions',
    async () => {
      const recordingDir = writeRawRecording(recordedSession.id);
      const runs = tempDir();
      const projectOut = join(tempDir(), 'save-flow.journey.json');
      const written = writeDesktopProjection(recordedSession, recordingDir, {
        outputDir: runs,
        projectOut,
        name: 'Save flow',
        maxIdleGapMs: 1_000,
        presentation: { width: 640, height: 360, fps: 8, motion: 'none' },
      });
      expect(existsSync(projectOut)).toBe(true);
      expect(existsSync(join(written.runDir, 'demo.journey.json'))).toBe(true);
      expect(existsSync(join(written.runDir, 'frames', '00001.png'))).toBe(true);
      const manifest = JSON.parse(readFileSync(join(written.runDir, 'run.json'), 'utf8')) as {
        source: string;
        sessionId: string;
        status: string;
        viewport: { width: number; height: number };
      };
      expect(manifest).toMatchObject({
        source: 'desktop',
        sessionId: 'session-fixture',
        status: 'captured',
        viewport: { width: 320, height: 200 },
      });

      const mp4 = join(written.runDir, 'demo.mp4');
      await exportRun(written.runDir, { outputPath: mp4, format: 'mp4' });
      expect(existsSync(mp4)).toBe(true);
      const afterMp4 = JSON.parse(readFileSync(join(written.runDir, 'run.json'), 'utf8')) as {
        status: string;
        video: string;
        output: { width: number; height: number };
      };
      expect(afterMp4.status).toBe('completed');
      expect(afterMp4.video).toBe('demo.mp4');
      expect(afterMp4.output.width).toBe(640);

      const gif = join(written.runDir, 'demo.gif');
      await exportRun(written.runDir, { outputPath: gif, format: 'gif', fps: 8 });
      expect(existsSync(gif)).toBe(true);

      let cacheHit = false;
      const repeat = join(written.runDir, 'repeat.mp4');
      await exportRun(written.runDir, {
        outputPath: repeat,
        format: 'mp4',
        onCache: (hit) => {
          cacheHit = hit;
        },
      });
      expect(cacheHit).toBe(true);
      expect(readFileSync(repeat)).toEqual(readFileSync(mp4));
    },
    120_000,
  );

  it('fails clearly when no recording frames exist', () => {
    const runs = tempDir();
    expect(() => writeDesktopProjection(recordedSession, undefined, { outputDir: runs })).toThrow(
      /recording directory is required|without recorded frames/,
    );
    const empty = tempDir();
    expect(() => writeDesktopProjection(recordedSession, empty, { outputDir: runs })).toThrow(
      /without recorded frames/,
    );
  });
});
