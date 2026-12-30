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
import { basename, dirname, join, relative, sep } from 'node:path';
import { regeneratePresentationOnly, recordProject } from '@journey/core';
import { projectSchema } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { closeServer, listenOnLoopback } from '../helpers/fixture-server.js';

/**
 * Real browser + FFmpeg qualification of presentation-only regeneration. Opt
 * in with JOURNEY_PRESENTATION_DEMO=1 because it records and encodes media.
 */
const enabled = process.env.JOURNEY_PRESENTATION_DEMO === '1';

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

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function listFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files.sort();
}

function digestTree(dir: string): Record<string, string> {
  return Object.fromEntries(
    listFiles(dir).map((file) => [
      relative(dir, file).split(sep).join('/'),
      sha256(readFileSync(file)),
    ]),
  );
}

function frameDigests(runDir: string): Record<string, string> {
  const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
    file: string;
  }>;
  return Object.fromEntries(
    frames.map((frame) => [frame.file, sha256(readFileSync(join(runDir, 'frames', frame.file)))]),
  );
}

describe.skipIf(!enabled)('presentation-only regeneration with real browser and encoder', () => {
  it('reuses recorded evidence, refuses step changes, replaces atomically and cancels cleanly', async () => {
    const server = createServer((_request, response) => {
      const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Presentation regeneration fixture</title></head>
  <body>
    <main>
      <h1>Journey fixture</h1>
      <button id="action" type="button">Show result</button>
      <p id="result">Waiting</p>
    </main>
    <script>
      document.getElementById('action').addEventListener('click', () => {
        document.getElementById('result').textContent = 'Ready';
      });
    </script>
  </body>
</html>`;
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(html);
    });
    const port = await listenOnLoopback(server);
    const origin = `http://127.0.0.1:${port}`;
    const workspace = mkdtempSync(join(tmpdir(), 'journey-presentation-only-demo-'));
    const runsDir = join(workspace, 'runs');
    const outDir = join(workspace, 'presentation-run');
    const evidence: Record<string, unknown> = {
      command:
        'JOURNEY_PRESENTATION_DEMO=1 pnpm exec vitest run tests/integration/presentation-only-regeneration.test.ts --maxWorkers=1',
      workspace: null,
    };

    try {
      const sourceProject = projectSchema.parse({
        schemaVersion: 1,
        name: 'Presentation regeneration demo',
        target: { url: `${origin}/` },
        presentation: {
          width: 960,
          height: 540,
          fps: 12,
          theme: 'dark',
          motion: 'smooth',
          captureViewport: { width: 960, height: 540 },
        },
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/` },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'css', selector: '#action' },
          },
          { id: 'step-003', action: 'wait', durationMs: 500 },
          {
            id: 'step-004',
            action: 'assert',
            target: { strategy: 'css', selector: '#result' },
            text: 'Ready',
          },
        ],
      });
      const recorded = await recordProject(sourceProject, {
        outputDir: runsDir,
        pace: 'fast',
        theme: 'dark',
        deviceScaleFactor: 1,
        appRevision: 'fixture-v1',
        fixtureSeed: 'presentation-demo',
      });
      expect(recorded.videoPath).not.toBeNull();
      expect(existsSync(recorded.videoPath!)).toBe(true);
      const sourceRun = recorded.runDir;
      const sourceVideo = recorded.videoPath!;
      const sourceBefore = digestTree(sourceRun);
      const sourceFrameDigests = frameDigests(sourceRun);
      const sourceFrames = JSON.parse(
        readFileSync(join(sourceRun, 'frames.json'), 'utf8'),
      ) as Array<{
        file: string;
      }>;
      const sourceManifest = JSON.parse(readFileSync(join(sourceRun, 'run.json'), 'utf8')) as {
        recording?: unknown;
        viewport: { width: number; height: number };
        environment?: unknown;
      };
      const sourceTimeline = readFileSync(join(sourceRun, 'timeline.json'));
      const sourceFramesJson = readFileSync(join(sourceRun, 'frames.json'));

      const edited = projectSchema.parse({
        ...sourceProject,
        presentation: {
          ...sourceProject.presentation,
          theme: 'light',
          stage: { background: 'grid', radius: 24 },
          cursor: 'dot',
          brand: {
            name: 'Journey',
            accent: '#38bdf8',
            font: 'serif',
            logo: { text: 'Journey', position: 'bottom-right' },
          },
          elements: [
            {
              id: 'title-opening',
              kind: 'title',
              text: 'Presentation only',
              subtitle: 'Reused recorded evidence',
              fromMs: 0,
              durationMs: 1200,
            },
            {
              id: 'caption-detail',
              kind: 'caption',
              text: 'Same steps, new render',
              fromMs: 600,
              durationMs: 1500,
            },
            {
              id: 'end-card',
              kind: 'end',
              text: 'Thank you',
              subtitle: 'No browser capture',
              anchor: 'end',
            },
          ],
        },
      });

      const startedAt = performance.now();
      const result = await regeneratePresentationOnly(sourceRun, {
        project: edited,
        outDir,
        format: 'mp4',
        quality: 'draft',
      });
      const regenerateWallMs = Math.round(performance.now() - startedAt);
      expect(result.mode).toBe('presentation-only');
      expect(result.runDir).toBe(outDir);
      expect(result.videoPath).toBe(join(outDir, 'demo.mp4'));
      expect(result.sourceRunId).toBe(basename(sourceRun));
      expect(result.reusedFrames).toBe(sourceFrames.length);

      // Original recorded evidence is untouched, byte-for-byte.
      expect(digestTree(sourceRun)).toEqual(sourceBefore);
      const sourceAfter = digestTree(sourceRun);
      expect(sourceAfter).toEqual(sourceBefore);

      // The new run carries identical evidence and only the edited presentation.
      expect(readFileSync(join(outDir, 'timeline.json')).equals(sourceTimeline)).toBe(true);
      expect(readFileSync(join(outDir, 'frames.json')).equals(sourceFramesJson)).toBe(true);
      expect(frameDigests(outDir)).toEqual(sourceFrameDigests);
      const outputProject = projectSchema.parse(
        JSON.parse(readFileSync(join(outDir, 'demo.journey.json'), 'utf8')),
      );
      expect(outputProject.steps).toEqual(edited.steps);
      expect(outputProject.presentation).toEqual(edited.presentation);
      expect(existsSync(join(outDir, 'presentation-regeneration.json'))).toBe(true);
      expect(existsSync(join(outDir, '.journey-cache'))).toBe(false);

      const provenance = JSON.parse(readFileSync(result.provenancePath, 'utf8')) as {
        schemaVersion: number;
        kind: string;
        browserCapture: boolean;
        reusedFrames: number;
        source: {
          runId: string;
          timelineDigest: string;
          framesDigest: string;
          projectDigest: string;
        };
        target: { projectDigest: string; presentationDigest: string; video: string };
      };
      expect(provenance).toMatchObject({
        schemaVersion: 1,
        kind: 'journey.presentation-regeneration',
        browserCapture: false,
        reusedFrames: sourceFrames.length,
        source: {
          runId: basename(sourceRun),
          timelineDigest: sha256(sourceTimeline),
          framesDigest: result.framesDigest,
        },
        target: {
          projectDigest: result.targetProjectDigest,
          presentationDigest: result.presentationDigest,
          video: 'demo.mp4',
        },
      });
      expect(provenance.source.projectDigest).toBe(result.sourceProjectDigest);
      for (const digest of [
        provenance.source.timelineDigest,
        provenance.source.framesDigest,
        provenance.source.projectDigest,
        provenance.target.projectDigest,
        provenance.target.presentationDigest,
      ]) {
        expect(digest).toMatch(/^[0-9a-f]{64}$/);
      }

      const outputManifest = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as {
        id: string;
        status: string;
        project: string;
        video: string | null;
        frames: number;
        viewport: { width: number; height: number };
        recording?: unknown;
        environment?: unknown;
        output?: { width: number; height: number; fps: number; frames: number };
        timings?: Record<string, unknown>;
      };
      expect(outputManifest).toMatchObject({
        id: basename(outDir),
        status: 'completed',
        project: 'demo.journey.json',
        video: 'demo.mp4',
        frames: sourceFrames.length,
        viewport: sourceManifest.viewport,
        recording: sourceManifest.recording,
      });
      expect(outputManifest.environment).toEqual(sourceManifest.environment);
      expect(outputManifest.output).toMatchObject({ width: 960, height: 540, fps: 12 });
      expect(outputManifest.timings?.['captureMs']).toBeUndefined();

      const outputMedia = probeVideo(result.videoPath);
      expect(outputMedia).toMatchObject({
        codec: 'h264',
        width: 960,
        height: 540,
        frameRate: '12/1',
      });
      expect(outputMedia.frames).toBeGreaterThan(0);
      decodeVideo(result.videoPath);
      const sourceMedia = probeVideo(sourceVideo);
      expect(sha256(readFileSync(result.videoPath))).not.toBe(sha256(readFileSync(sourceVideo)));
      expect(sourceMedia.codec).toBe('h264');

      // A step change is refused before any staging or export.
      const changedSteps = projectSchema.parse({
        ...edited,
        steps: edited.steps.map((step) =>
          step.id === 'step-003' && step.action === 'wait' ? { ...step, durationMs: 800 } : step,
        ),
      });
      const refusedDir = join(workspace, 'changed-steps');
      await expect(
        regeneratePresentationOnly(sourceRun, {
          project: changedSteps,
          outDir: refusedDir,
          quality: 'draft',
        }),
      ).rejects.toMatchObject({ code: 'presentation.steps-changed' });
      expect(existsSync(refusedDir)).toBe(false);

      // Existing output is refused unless replace is set; replace is atomic.
      const outputDigestBefore = digestTree(outDir);
      await expect(
        regeneratePresentationOnly(sourceRun, {
          project: edited,
          outDir,
          quality: 'draft',
        }),
      ).rejects.toMatchObject({ code: 'presentation.exists' });
      expect(digestTree(outDir)).toEqual(outputDigestBefore);
      const replaced = await regeneratePresentationOnly(sourceRun, {
        project: edited,
        outDir,
        replace: true,
        quality: 'draft',
      });
      expect(replaced.videoPath).toBe(join(outDir, 'demo.mp4'));
      expect(existsSync(replaced.videoPath)).toBe(true);
      decodeVideo(replaced.videoPath);
      const leftovers = readdirSync(workspace).filter(
        (entry) => entry.includes('.partial-') || entry.includes('.backup-'),
      );
      expect(leftovers).toEqual([]);

      // Cancellation during encoding leaves no output or staging directory.
      const cancelDir = join(workspace, 'cancelled-run');
      const controller = new AbortController();
      const pending = regeneratePresentationOnly(sourceRun, {
        project: edited,
        outDir: cancelDir,
        quality: 'draft',
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 120);
      await expect(pending).rejects.toMatchObject({ code: 'presentation.cancelled' });
      expect(existsSync(cancelDir)).toBe(false);
      expect(readdirSync(workspace).filter((entry) => entry.includes('.partial-'))).toEqual([]);
      expect(digestTree(sourceRun)).toEqual(sourceBefore);

      evidence['source'] = {
        runId: basename(sourceRun),
        frames: sourceFrames.length,
        frameFileDigests: sourceFrameDigests,
        media: sourceMedia,
        videoBytes: readFileSync(sourceVideo).length,
        recordingConfig: sourceManifest.recording ?? null,
      };
      evidence['editedPresentation'] = {
        theme: edited.presentation.theme,
        stage: edited.presentation.stage,
        cursor: edited.presentation.cursor,
        brand: edited.presentation.brand,
        elements: edited.presentation.elements?.map((element) => ({
          id: element.id,
          kind: element.kind,
        })),
      };
      evidence['result'] = {
        mode: result.mode,
        reusedFrames: result.reusedFrames,
        timelineDigest: result.timelineDigest,
        framesDigest: result.framesDigest,
        sourceProjectDigest: result.sourceProjectDigest,
        targetProjectDigest: result.targetProjectDigest,
        presentationDigest: result.presentationDigest,
        regenerateWallMs,
        browserCacheAbsent: true,
        sourceUnchanged: true,
        evidenceByteIdentical: true,
      };
      evidence['output'] = {
        media: outputMedia,
        decoded: true,
        videoBytes: readFileSync(result.videoPath).length,
        videoDigestChanged: true,
        manifest: {
          id: outputManifest.id,
          status: outputManifest.status,
          video: outputManifest.video,
          output: outputManifest.output,
          timings: outputManifest.timings,
        },
        provenance,
      };
      evidence['replace'] = { refusedWithoutReplace: true, atomicReplace: true };
      evidence['stepsChanged'] = { refused: true, code: 'presentation.steps-changed' };
      evidence['cancellation'] = {
        cancelledCode: 'presentation.cancelled',
        partialOutputCreated: false,
        stagingLeftovers: 0,
      };
      evidence['workspace'] = process.env.JOURNEY_PRESENTATION_DEMO_KEEP === '1' ? workspace : null;
      const evidencePath = process.env.JOURNEY_PRESENTATION_DEMO_EVIDENCE;
      if (evidencePath) {
        mkdirSync(dirname(evidencePath), { recursive: true });
        writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      }
    } finally {
      await closeServer(server);
      if (process.env.JOURNEY_PRESENTATION_DEMO_KEEP !== '1') {
        rmSync(workspace, { recursive: true, force: true });
      }
    }
  }, 180_000);
});
