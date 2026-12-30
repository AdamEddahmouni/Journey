import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  acceptBaseline,
  applyRepairProposal,
  buildRepairProposal,
  compareRunToBaseline,
  createBaseline,
  listRuns,
  observedFailureForStep,
  recordProject,
  writeDriftReport,
} from '@journey/core';
import { projectSchema } from '@journey/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { closeServer, listenOnLoopback } from '../helpers/fixture-server.js';

/**
 * End-to-end drift workflow: record version 1, baseline it, change the
 * application at the same URL, replay the saved project, detect and explain
 * target drift, repair the step, regenerate, accept the reviewed baseline and
 * verify the resulting media. Opt in with JOURNEY_DRIFT_DEMO=1 because it
 * needs Chromium and FFmpeg and produces two real recordings.
 */
const enabled = process.env.JOURNEY_DRIFT_DEMO === '1';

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

describe.skipIf(!enabled)('drift demo with a real application change', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('records v1, detects a changed target in v2, repairs, regenerates and accepts the baseline', async () => {
    const v1 = readFileSync(join(process.cwd(), 'tests/fixtures/drifting/app-v1/index.html'));
    const v2 = readFileSync(join(process.cwd(), 'tests/fixtures/drifting/app-v2/index.html'));
    let liveVersion: 'v1' | 'v2' = 'v1';
    const server = createServer((request, response) => {
      const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname === '/drifting/live/' || pathname === '/drifting/live/index.html') {
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        response.end(liveVersion === 'v1' ? v1 : v2);
        return;
      }
      response.writeHead(404).end('Not found');
    });
    const port = await listenOnLoopback(server);
    const origin = `http://127.0.0.1:${port}`;
    const workspace = mkdtempSync(join(tmpdir(), 'journey-drift-demo-'));
    dirs.push(workspace);
    const evidence: Record<string, unknown> = {
      command:
        'JOURNEY_DRIFT_DEMO=1 pnpm exec vitest run tests/integration/drift-demo.test.ts --maxWorkers=1',
      fixture: [
        'tests/fixtures/drifting/app-v1/index.html',
        'tests/fixtures/drifting/app-v2/index.html',
      ],
      steps: [],
    };
    const runsDir = join(workspace, 'runs');
    const baselineDir = join(workspace, 'baseline');
    const reportDir = join(workspace, 'report');
    const repairedPath = join(workspace, 'repaired.journey.json');
    const url = `${origin}/drifting/live/`;
    const originalProject = projectSchema.parse({
      schemaVersion: 1,
      name: 'Inventory control drift demo',
      target: { url },
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [
        { id: 'step-001', action: 'navigate', url },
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
        { id: 'step-004', action: 'wait', durationMs: 600 },
      ],
    });

    try {
      // 1. Record application revision 1.
      const first = await recordProject(originalProject, {
        outputDir: runsDir,
        pace: 'fast',
        theme: 'dark',
        appRevision: 'demo-v1',
        fixtureSeed: 'drift-demo',
      });
      expect(first.videoPath).not.toBeNull();
      expect(existsSync(first.videoPath!)).toBe(true);
      const firstManifest = JSON.parse(readFileSync(join(first.runDir, 'run.json'), 'utf8')) as {
        status: string;
        environment?: {
          engine?: string | null;
          browserVersion?: string | null;
          deviceScaleFactor?: number | null;
          fonts?: string[] | null;
          appRevision?: string | null;
          fixtureSeed?: string | null;
          recording?: { theme?: string; pace?: string } | null;
          capture?: { width?: number; height?: number; fps?: number; format?: string } | null;
        };
      };
      expect(firstManifest.status).toBe('completed');
      expect(firstManifest.environment).toMatchObject({
        deviceScaleFactor: 2,
        appRevision: 'demo-v1',
        fixtureSeed: 'drift-demo',
        recording: { theme: 'dark', pace: 'fast' },
        capture: { width: 1920, height: 1080, fps: 30, format: 'mp4' },
      });
      expect(firstManifest.environment?.engine).toMatch(/^chromium \d+/);
      expect(firstManifest.environment?.browserVersion).toMatch(/^\d+\./);
      const initialMedia = probeVideo(first.videoPath!);
      expect(initialMedia).toMatchObject({
        codec: 'h264',
        width: 1920,
        height: 1080,
        frameRate: '30/1',
      });
      expect(initialMedia.frames).toBeGreaterThan(0);
      decodeVideo(first.videoPath!);
      evidence['recordingV1'] = {
        runId: first.runDir.split('/').pop(),
        media: initialMedia,
        environment: firstManifest.environment,
      };
      (evidence['steps'] as string[]).push(
        '1. Recorded application revision 1 with real Chromium + FFmpeg',
      );

      // 2. Establish its baseline without supplying any manual metadata.
      const baseline = await createBaseline(first.runDir, { outDir: baselineDir });
      expect(baseline.metadata.appRevision).toBe('demo-v1');
      expect(baseline.metadata.browserVersion).toBe(firstManifest.environment?.browserVersion);
      expect(baseline.steps.map((step) => step.stepId)).toEqual([
        'step-001',
        'step-002',
        'step-003',
        'step-004',
      ]);
      expect(baseline.steps.every((step) => step.outcome?.status === 'passed')).toBe(true);
      evidence['baseline'] = {
        digest: baseline.digest,
        projectIdentity: baseline.metadata.projectIdentity,
        browserVersion: baseline.metadata.browserVersion,
        fontsRecorded: baseline.metadata.fonts !== null,
        recordingConfig: baseline.metadata.recordingConfig,
        captureMetadata: baseline.metadata.captureMetadata,
        stepCount: baseline.steps.length,
      };
      (evidence['steps'] as string[]).push(
        '2. Established content-stable baseline without manual environment metadata',
      );

      // 3. Change the application at the same URL.
      liveVersion = 'v2';

      // 4. Replay the saved project: the old button name no longer exists.
      await expect(
        recordProject(originalProject, {
          outputDir: runsDir,
          pace: 'fast',
          theme: 'dark',
          appRevision: 'demo-v2',
          fixtureSeed: 'drift-demo',
        }),
      ).rejects.toThrow(/Show result|target/i);
      const failedRun = listRuns(runsDir).find((run) => run.status === 'failed');
      expect(failedRun).toBeDefined();
      expect(failedRun?.failure).toMatchObject({
        code: 'TARGET_NOT_FOUND',
        step: { index: 1, id: 'step-002', action: 'click' },
      });
      const failedRunDir = join(runsDir, failedRun!.id);
      evidence['failedReplay'] = {
        runId: failedRun!.id,
        status: failedRun!.status,
        failure: failedRun!.failure,
      };
      (evidence['steps'] as string[]).push(
        '3. Changed the live application from v1 to v2 at the same URL',
      );
      (evidence['steps'] as string[]).push(
        '4. Replayed the saved project and captured a real TARGET_NOT_FOUND failure',
      );

      // 5. Detect the changed behavior.
      const failedComparison = await compareRunToBaseline(failedRunDir, baselineDir);
      expect(failedComparison.ok).toBe(false);
      const failedClick = failedComparison.differences.find(
        (difference) => difference.stepId === 'step-002',
      );
      expect(failedClick?.outcome).toMatchObject({
        stepId: 'step-002',
        status: 'failed',
        code: 'target-loss',
      });
      expect(failedClick?.classification).toBe('target-loss');
      expect(failedClick?.reasons.map((reason) => reason.code)).toContain('drift.target-loss');
      const failedReport = await writeDriftReport(failedComparison, {
        outDir: reportDir,
        baselineDir,
        runDir: failedRunDir,
      });
      expect(existsSync(failedReport.reportPath)).toBe(true);
      const reportHtml = readFileSync(failedReport.reportPath, 'utf8');
      expect(reportHtml).toContain('Content-Security-Policy');
      expect(reportHtml).toContain('drift.target-loss');
      evidence['failedComparison'] = {
        classification: failedComparison.classification,
        code: failedComparison.code,
        stepCode: failedClick?.code,
        reasons: failedClick?.reasons.map((reason) => reason.code),
        reportHasCsp: reportHtml.includes('Content-Security-Policy'),
        reportBytes: reportHtml.length,
      };
      (evidence['steps'] as string[]).push(
        '5. Detected the changed behavior as drift.target-loss and wrote a CSP-safe HTML report',
      );

      // 6. Explain the changed target through the observed failed outcome.
      const observed = observedFailureForStep(failedRunDir, 'step-002');
      expect(observed).toMatchObject({ status: 'failed', code: 'target-loss' });
      const projectDocument = JSON.parse(
        readFileSync(failedRunDir + '/demo.journey.json', 'utf8'),
      ) as unknown;
      const proposal = buildRepairProposal(projectDocument, {
        stepId: 'step-002',
        target: { strategy: 'role', role: 'button', name: 'View result' },
        reason: 'Application v2 renamed the primary button from "Show result" to "View result".',
        observedFailure: observed,
      });
      expect(proposal.changes).toEqual([
        {
          field: 'target',
          before: { strategy: 'role', role: 'button', name: 'Show result' },
          after: { strategy: 'role', role: 'button', name: 'View result' },
        },
      ]);
      expect(proposal.observedFailure?.stepId).toBe('step-002');
      evidence['repairProposal'] = {
        stepId: proposal.stepId,
        action: proposal.action,
        changes: proposal.changes,
        observedFailure: proposal.observedFailure,
        sourceProjectIdentity: proposal.sourceProjectIdentity,
        proposedProjectIdentity: proposal.proposedProjectIdentity,
        diff: proposal.unifiedDiff,
      };
      (evidence['steps'] as string[]).push(
        '6. Explained the changed target through the observed failure and a structured repair proposal',
      );

      // 7. Repair the affected step without overwriting the original project.
      const repaired = applyRepairProposal(join(failedRunDir, 'demo.journey.json'), proposal, {
        outPath: repairedPath,
        reviewer: 'Drift Demo Reviewer',
      });
      expect(repaired.projectPath).toBe(repairedPath);
      expect(existsSync(repaired.historyPath)).toBe(true);
      expect(existsSync(join(workspace, 'repaired.journey.json'))).toBe(true);
      const repairedProject = projectSchema.parse(repaired.project);
      evidence['repairApplied'] = {
        outputProject: 'repaired.journey.json',
        historyPath: repaired.historyPath.split('/').pop(),
        backupPath: repaired.backupPath,
        outputDigest: repaired.historyRecord.resultDigest,
      };
      (evidence['steps'] as string[]).push(
        '7. Applied the repair to a new project file with repair history; source project unchanged',
      );

      // 8. Regenerate the demonstration with the repaired project.
      const regenerated = await recordProject(repairedProject, {
        outputDir: runsDir,
        pace: 'fast',
        theme: 'dark',
        appRevision: 'demo-v2',
        fixtureSeed: 'drift-demo',
      });
      expect(regenerated.videoPath).not.toBeNull();
      const regeneratedManifest = JSON.parse(
        readFileSync(join(regenerated.runDir, 'run.json'), 'utf8'),
      ) as { status: string; environment?: { appRevision?: string | null } };
      expect(regeneratedManifest.status).toBe('completed');
      expect(regeneratedManifest.environment?.appRevision).toBe('demo-v2');
      evidence['regenerated'] = {
        runId: regenerated.runDir.split('/').pop(),
        appRevision: regeneratedManifest.environment?.appRevision,
        media: probeVideo(regenerated.videoPath!),
      };
      (evidence['steps'] as string[]).push(
        '8. Regenerated the demonstration from the repaired project with real Chromium + FFmpeg',
      );

      // 9. Review the drift and accept the new baseline with a reviewer name.
      const reviewed = await compareRunToBaseline(regenerated.runDir, baselineDir);
      expect(reviewed.ok).toBe(false);
      expect(reviewed.environment.mismatches).toEqual([]);
      expect(reviewed.alignment.targetChangedStepIds).toContain('step-002');
      expect(reviewed.projectChanged).toBe(true);
      const reviewedClick = reviewed.differences.find(
        (difference) => difference.stepId === 'step-002',
      );
      expect(reviewedClick?.outcome?.status).toBe('passed');
      expect(reviewedClick?.baselineTargetIdentity).not.toBe(
        reviewedClick?.candidateTargetIdentity,
      );
      expect(reviewedClick?.reasons.map((reason) => reason.code)).toContain(
        'alignment.target-changed',
      );
      const accepted = await acceptBaseline(baselineDir, regenerated.runDir, {
        reviewer: 'Drift Demo Reviewer',
        note: 'Reviewed v2 button rename and theme accent change; regenerated media verified.',
      });
      expect(accepted.review.reviewer).toBe('Drift Demo Reviewer');
      expect(accepted.review.previousDigest).toBe(baseline.digest);
      expect(accepted.baseline.digest).not.toBe(baseline.digest);
      expect(accepted.baseline.metadata.appRevision).toBe('demo-v2');
      expect(existsSync(join(baselineDir, 'backup', 'previous', 'baseline.json'))).toBe(true);
      expect(existsSync(join(baselineDir, 'review.json'))).toBe(true);
      evidence['reviewedComparison'] = {
        ok: reviewed.ok,
        classification: reviewed.classification,
        code: reviewed.code,
        targetChangedStepIds: reviewed.alignment.targetChangedStepIds,
        environmentMismatches: reviewed.environment.mismatches,
        stepReasons: reviewedClick?.reasons.map((reason) => reason.code),
      };
      evidence['acceptedBaseline'] = {
        reviewer: accepted.review.reviewer,
        previousDigest: accepted.review.previousDigest,
        newDigest: accepted.baseline.digest,
        appRevision: accepted.baseline.metadata.appRevision,
        backupPreserved: true,
      };
      (evidence['steps'] as string[]).push(
        '9. Reviewed the drift and accepted the new baseline with reviewer name and rollback backup',
      );

      // 10. Verify the resulting media.
      const finalMedia = probeVideo(regenerated.videoPath!);
      expect(finalMedia).toMatchObject({
        codec: 'h264',
        width: 1920,
        height: 1080,
        frameRate: '30/1',
      });
      expect(finalMedia.frames).toBeGreaterThan(0);
      expect(finalMedia.durationMs).toBeGreaterThan(1_000);
      decodeVideo(regenerated.videoPath!);
      evidence['finalMedia'] = { ...finalMedia, decoded: true };
      (evidence['steps'] as string[]).push(
        '10. Verified final media with ffprobe and full ffmpeg decode',
      );
      const evidencePath = process.env.JOURNEY_DRIFT_DEMO_EVIDENCE;
      if (evidencePath) {
        mkdirSync(dirname(evidencePath), { recursive: true });
        writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      }
    } finally {
      await closeServer(server);
    }
  }, 300_000);
});
