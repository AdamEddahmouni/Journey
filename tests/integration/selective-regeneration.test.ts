import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { regenerateSelectively, recordProject } from '@journey/core';
import { projectSchema } from '@journey/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { closeServer, listenOnLoopback } from '../helpers/fixture-server.js';

/**
 * Real multi-scene selective-regeneration qualification. Opt in with
 * JOURNEY_SELECTIVE_DEMO=1 because it runs Chromium and FFmpeg.
 */
const enabled = process.env.JOURNEY_SELECTIVE_DEMO === '1';

function probeVideo(path: string): {
  codec: string;
  width: number;
  height: number;
  frameRate: string;
  frames: number;
  durationMs: number;
} {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height,r_frame_rate,nb_frames,duration',
      '-of',
      'json',
      path,
    ],
    { encoding: 'utf8', timeout: 30_000 },
  );
  const parsed = JSON.parse(raw) as {
    streams: Array<{
      codec_name: string;
      width: number;
      height: number;
      r_frame_rate: string;
      nb_frames?: string;
      duration?: string;
    }>;
  };
  const stream = parsed.streams[0]!;
  return {
    codec: stream.codec_name,
    width: stream.width,
    height: stream.height,
    frameRate: stream.r_frame_rate,
    frames: Number(stream.nb_frames ?? '0'),
    durationMs: Math.round(Number(stream.duration ?? '0') * 1000),
  };
}

function decodeVideo(path: string): void {
  execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'null', '-'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 60_000,
  });
}

function frameDigests(runDir: string): Map<string, string> {
  const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
    file: string;
  }>;
  const result = new Map<string, string>();
  for (const frame of frames) {
    const bytes = readFileSync(join(runDir, 'frames', frame.file));
    result.set(frame.file, createHash('sha256').update(bytes).digest('hex'));
  }
  return result;
}

describe.skipIf(!enabled)('selective regeneration with real browser and encoder', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reuses an unchanged scene, recaptures the repaired scene, and measures full replay', async () => {
    const root = join(process.cwd(), 'tests/fixtures/drifting');
    let liveVersion: 'v1' | 'v2' = 'v1';
    const server = createServer((request, response) => {
      const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const page =
        pathname === '/selective/summary'
          ? 'summary'
          : pathname === '/selective/detail'
            ? 'detail'
            : null;
      if (page === null) {
        response.writeHead(404).end('Not found');
        return;
      }
      const body = readFileSync(join(root, `selective-${liveVersion}`, `${page}.html`));
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(body);
    });
    const port = await listenOnLoopback(server);
    const origin = `http://127.0.0.1:${port}`;
    const workspace = mkdtempSync(join(tmpdir(), 'journey-selective-demo-'));
    dirs.push(workspace);
    const runsDir = join(workspace, 'runs');
    const selectiveDir = join(workspace, 'selective-run');
    const fallbackDir = join(workspace, 'fallback-run');
    const fullDir = join(workspace, 'full-runs');
    const repairedPath = join(workspace, 'repaired.journey.json');
    const evidence: Record<string, unknown> = {
      command:
        'JOURNEY_SELECTIVE_DEMO=1 pnpm exec vitest run tests/integration/selective-regeneration.test.ts --maxWorkers=1',
    };

    const makeProject = (buttonName: string) =>
      projectSchema.parse({
        schemaVersion: 1,
        name: 'Selective regeneration demo',
        target: { url: `${origin}/selective/summary` },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          {
            id: 'step-001',
            action: 'navigate',
            url: `${origin}/selective/summary`,
            scene: 'summary',
          },
          {
            id: 'step-002',
            action: 'assert',
            target: { strategy: 'css', selector: 'h1' },
            text: 'Summary',
            scene: 'summary',
          },
          { id: 'step-003', action: 'wait', durationMs: 900, scene: 'summary' },
          {
            id: 'step-004',
            action: 'navigate',
            url: `${origin}/selective/detail`,
            scene: 'detail',
          },
          {
            id: 'step-005',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: buttonName },
            scene: 'detail',
          },
          {
            id: 'step-006',
            action: 'assert',
            target: { strategy: 'css', selector: '#result' },
            text: 'Ready',
            scene: 'detail',
          },
          { id: 'step-007', action: 'wait', durationMs: 500, scene: 'detail' },
        ],
      });

    try {
      // 1. Full recording of version 1 with two independently navigable scenes.
      const first = await recordProject(makeProject('Show result'), {
        outputDir: runsDir,
        pace: 'fast',
        theme: 'dark',
        appRevision: 'fixture-v1',
        fixtureSeed: 'selective-demo',
      });
      expect(first.videoPath).not.toBeNull();
      const sourceDigests = frameDigests(first.runDir);
      expect(sourceDigests.size).toBeGreaterThanOrEqual(2);

      // 2. Repair only the detail scene after the application changes to v2.
      liveVersion = 'v2';
      const repairedProject = makeProject('View result');
      writeFileSync(repairedPath, `${JSON.stringify(repairedProject, null, 2)}\n`);

      // 3. Selective regeneration: summary frames reused, detail recaptured.
      const selectiveStarted = performance.now();
      const selective = await regenerateSelectively({
        sourceRunDir: first.runDir,
        projectPath: repairedPath,
        outDir: selectiveDir,
        appRevision: 'fixture-v2',
      });
      const selectiveWallMs = Math.round(performance.now() - selectiveStarted);
      expect(selective.mode).toBe('selective');
      expect(selective.plan.affectedStepIds).toEqual(['step-005']);
      expect(selective.plan.scenes.map((scene) => [scene.sceneId, scene.action])).toEqual([
        ['summary', 'reuse'],
        ['detail', 'recapture'],
      ]);
      expect(selective.timings.reusedFrames).toBeGreaterThan(0);
      expect(selective.timings.recapturedFrames).toBeGreaterThan(0);
      expect(selective.videoPath).not.toBeNull();
      expect(existsSync(selective.videoPath!)).toBe(true);
      expect(existsSync(join(selectiveDir, 'regeneration.json'))).toBe(true);
      const regeneration = JSON.parse(
        readFileSync(join(selectiveDir, 'regeneration.json'), 'utf8'),
      ) as {
        mode: string;
        plan: { mode: string; mediaCacheIdentity: string };
        timings: { reusedFrames: number; recapturedFrames: number };
      };
      expect(regeneration.mode).toBe('selective');
      expect(regeneration.plan.mediaCacheIdentity).toMatch(/^[0-9a-f]{64}$/);
      const selectiveManifest = JSON.parse(
        readFileSync(join(selectiveDir, 'run.json'), 'utf8'),
      ) as {
        status: string;
        video: string | null;
        output?: { width: number; height: number; fps: number; frames: number };
        environment?: {
          appRevision?: string | null;
          recording?: { skipExport?: boolean };
          capture?: { format?: string | null };
        };
      };
      expect(selectiveManifest.status).toBe('completed');
      expect(selectiveManifest.video).toBe('demo.mp4');
      expect(selectiveManifest.environment?.appRevision).toBe('fixture-v2');
      expect(selectiveManifest.environment?.recording?.skipExport).toBe(false);
      expect(selectiveManifest.environment?.capture?.format).toBe('mp4');
      const selectiveFrames = frameDigests(selectiveDir);
      const reusedDigestCount = [...selectiveFrames.values()].filter((digest) =>
        [...sourceDigests.values()].includes(digest),
      ).length;
      expect(reusedDigestCount).toBeGreaterThan(0);
      const selectiveMedia = probeVideo(selective.videoPath!);
      expect(selectiveMedia).toMatchObject({
        codec: 'h264',
        width: 1920,
        height: 1080,
        frameRate: '30/1',
      });
      expect(selectiveMedia.frames).toBeGreaterThan(0);
      decodeVideo(selective.videoPath!);

      // 4. Session-state uncertainty must fall back to a full replay.
      const fallback = await regenerateSelectively({
        sourceRunDir: first.runDir,
        projectPath: repairedPath,
        outDir: fallbackDir,
        sessionState: true,
        appRevision: 'fixture-v2',
      });
      expect(fallback.mode).toBe('full-replay');
      expect(fallback.fallbackReason).toContain('session-state');
      expect(fallback.videoPath).not.toBeNull();
      decodeVideo(fallback.videoPath!);
      const fallbackManifest = JSON.parse(readFileSync(join(fallbackDir, 'run.json'), 'utf8')) as {
        environment?: { appRevision?: string | null };
      };
      expect(fallbackManifest.environment?.appRevision).toBe('fixture-v2');
      const fallbackRecord = JSON.parse(
        readFileSync(join(fallbackDir, 'regeneration.json'), 'utf8'),
      ) as { mode: string; fallbackReason: string };
      expect(fallbackRecord).toMatchObject({ mode: 'full-replay' });
      expect(fallbackRecord.fallbackReason).toContain('session-state');
      expect(probeVideo(fallback.videoPath!).codec).toBe('h264');

      // 5. Cancellation during recapture leaves no partial output or staging directory.
      const cancelledDir = join(workspace, 'cancelled-run');
      const controller = new AbortController();
      const pending = regenerateSelectively({
        sourceRunDir: first.runDir,
        projectPath: repairedPath,
        outDir: cancelledDir,
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 300);
      await expect(pending).rejects.toThrow(/cancel|abort/i);
      expect(existsSync(cancelledDir)).toBe(false);
      expect(readdirSync(workspace).filter((entry) => entry.includes('.partial-'))).toEqual([]);
      evidence['cancellation'] = { partialOutputCreated: false, stagingLeftovers: 0 };

      // 6. Comparable full replay of the repaired project, measured separately.
      const fullStarted = performance.now();
      const full = await recordProject(repairedProject, {
        outputDir: fullDir,
        pace: 'fast',
        theme: 'dark',
        appRevision: 'fixture-v2',
        fixtureSeed: 'selective-demo',
      });
      const fullWallMs = Math.round(performance.now() - fullStarted);
      expect(full.videoPath).not.toBeNull();
      const fullMedia = probeVideo(full.videoPath!);
      expect(fullMedia).toMatchObject({
        codec: 'h264',
        width: 1920,
        height: 1080,
        frameRate: '30/1',
      });
      decodeVideo(full.videoPath!);

      evidence['sourceRecording'] = {
        media: probeVideo(first.videoPath!),
        frameCount: sourceDigests.size,
      };
      evidence['selective'] = {
        mode: selective.mode,
        planMode: selective.plan.mode,
        affectedStepIds: selective.plan.affectedStepIds,
        scenes: selective.plan.scenes.map((scene) => ({
          sceneId: scene.sceneId,
          action: scene.action,
          dependencies: scene.dependencies,
        })),
        mediaCacheIdentity: selective.plan.mediaCacheIdentity,
        timings: {
          ...selective.timings,
          wallMs: selectiveWallMs,
        },
        reusedFrameDigests: reusedDigestCount,
        videoFrameCount: selectiveManifest.output?.frames ?? null,
        media: selectiveMedia,
        decoded: true,
      };
      evidence['fallback'] = {
        mode: fallback.mode,
        reason: fallback.fallbackReason,
        media: probeVideo(fallback.videoPath!),
        decoded: true,
      };
      evidence['fullReplay'] = {
        timings: {
          captureMs: Math.round(full.timings?.captureMs ?? 0),
          exportMs: Math.round(full.timings?.exportMs ?? 0),
          renderMs: Math.round(full.timings?.renderMs ?? 0),
          encodeMs: Math.round(full.timings?.encodeMs ?? 0),
          wallMs: fullWallMs,
        },
        media: fullMedia,
        decoded: true,
      };
      evidence['comparison'] = {
        selectiveWallMs,
        fullReplayWallMs: fullWallMs,
        wallDifferenceMs: fullWallMs - selectiveWallMs,
        selectiveCaptureMs: selective.timings.captureMs,
        fullCaptureMs: Math.round(full.timings?.captureMs ?? 0),
        note: 'Measured on the same machine in this test; no theoretical speedup is asserted.',
      };
      const evidencePath = process.env.JOURNEY_SELECTIVE_DEMO_EVIDENCE;
      if (evidencePath) {
        mkdirSync(dirname(evidencePath), { recursive: true });
        writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      }
    } finally {
      await closeServer(server);
    }
  }, 300_000);
});
