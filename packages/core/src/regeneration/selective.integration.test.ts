import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JourneyProject } from '@journey/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_EXPLORER_OPTIONS, discover } from '../explorer/index.js';
import { recordProject } from '../replay/index.js';
import {
  assessProject,
  buildSceneProvenance,
  PROVENANCE_FILE,
  snapshotsFromDiscovery,
} from './index.js';
import { buildRegenerationPlan, executeRegeneration } from './regenerate.js';

const dirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
  }
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function page(body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Regeneration fixture</title></head><body><main>${body}</main></body></html>`;
}

/** Controlled three-scene local app. Version 2 removes one report control. */
function fixtureHtml(version: 1 | 2): Record<string, string> {
  return {
    '/': page(
      `<h1>Overview</h1><nav><a href="/onboarding.html">Onboarding</a> <a href="/pricing.html">Pricing</a></nav><button type="button" onclick="document.getElementById('status').textContent='Overview started'">Start overview</button><p id="status">Overview idle</p>`,
    ),
    '/onboarding.html': page(
      `<h1>Onboarding</h1><label for="ws">Workspace name</label><input id="ws" /><p id="status">Onboarding idle</p>${version === 1 ? `<button type="button" onclick="document.getElementById('status').textContent='Onboarding continued'">Continue</button>` : `<button type="button" onclick="document.getElementById('status').textContent='Onboarding continued'">Create workspace</button>`}`,
    ),
    '/pricing.html': page(
      `<h1>Pricing</h1><button type="button" onclick="document.getElementById('status').textContent='Comparison shown'">Compare plans</button><p id="status">Pricing idle</p>`,
    ),
  };
}

describe('selective regeneration integration', () => {
  it('recaptures one changed scene in Chromium and exports a validated new presentation', async () => {
    let version: 1 | 2 = 1;
    const server = createServer((request, response) => {
      const pages = fixtureHtml(version);
      const key = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const body = pages[key] ?? pages['/']!;
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(body);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;
    const directory = mkdtempSync(join(tmpdir(), 'journey-regen-e2e-'));
    dirs.push(directory);

    const project: JourneyProject = {
      schemaVersion: 1,
      name: 'Regeneration fixture demo',
      target: { url: base },
      presentation: {
        width: 1920,
        height: 1080,
        fps: 30,
        theme: 'dark',
        motion: 'smooth',
      },
      steps: [
        { id: 'step-001', scene: 'Overview', action: 'navigate', url: `${base}/` },
        { id: 'step-002', scene: 'Overview', action: 'wait', durationMs: 300 },
        { id: 'step-003', scene: 'Onboarding', action: 'navigate', url: `${base}/onboarding.html` },
        {
          id: 'step-004',
          scene: 'Onboarding',
          action: 'type',
          target: { strategy: 'role', role: 'textbox', name: 'Workspace name' },
          text: 'Orbit',
        },
        {
          id: 'step-005',
          scene: 'Onboarding',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Continue' },
        },
        { id: 'step-006', scene: 'Pricing', action: 'navigate', url: `${base}/pricing.html` },
        {
          id: 'step-007',
          scene: 'Pricing',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Compare plans' },
        },
      ],
    };

    const initialDiscovery = await discover(base, {
      ...DEFAULT_EXPLORER_OPTIONS,
      maxPages: 5,
      maxDepth: 1,
      timeoutMs: 20_000,
      headless: true,
      browserEngine: 'chromium',
    });
    expect(initialDiscovery.pages.length).toBeGreaterThanOrEqual(3);

    const originalRoot = join(directory, 'original');
    const original = await recordProject(project, {
      outputDir: originalRoot,
      skipExport: true,
      pace: 'fast',
      browserEngine: 'chromium',
    });
    const originalTimeline = readFileSync(join(original.runDir, 'timeline.json'));
    const originalFrames = readFileSync(join(original.runDir, 'frames.json'));
    // recordProject has no extra discovery pass; attach structural snapshots
    // from the bounded discovery run for this qualification.
    const timeline = JSON.parse(originalTimeline.toString('utf8'));
    const frames = JSON.parse(originalFrames.toString('utf8'));
    const provenance = buildSceneProvenance(
      project,
      {
        runId: original.runDir.split(/[\\/]/).at(-1) ?? 'run',
        projectFile: 'demo.journey.json',
        videoFile: null,
        timeline,
        frames,
        browserEngine: 'chromium',
        browserEngineRequested: 'chromium',
        viewport: { width: 1920, height: 1080 },
        timelineDigest: sha256(originalTimeline),
        framesManifestDigest: sha256(originalFrames),
      },
      { snapshots: snapshotsFromDiscovery(initialDiscovery) },
    );
    writeFileSync(
      join(original.runDir, PROVENANCE_FILE),
      `${JSON.stringify(provenance, null, 2)}\n`,
    );

    version = 2;
    // The application renamed the onboarding button; update the project step
    // so recapture records the new control instead of the removed one.
    const updatedProject: JourneyProject = {
      ...project,
      steps: project.steps.map((step) =>
        step.id === 'step-005'
          ? {
              ...step,
              target: { strategy: 'role', role: 'button', name: 'Create workspace' },
            }
          : step,
      ),
    };

    const freshDiscovery = await discover(base, {
      ...DEFAULT_EXPLORER_OPTIONS,
      maxPages: 5,
      maxDepth: 1,
      timeoutMs: 20_000,
      headless: true,
      browserEngine: 'chromium',
    });
    const assessment = assessProject(updatedProject, {
      runDir: original.runDir,
      freshDiscovery,
      applicationVersion: '2.0.0',
    });
    const statuses = Object.fromEntries(
      assessment.scenes.map((scene) => [scene.name, scene.status]),
    );
    expect(statuses.Overview).toBe('current');
    expect(statuses.Onboarding).toBe('requires_recapture');
    expect(statuses.Pricing).toBe('current');

    const plan = buildRegenerationPlan(updatedProject, assessment, provenance);
    expect(plan.summary).toMatchObject({
      reuseScenes: 2,
      recaptureScenes: 1,
      executable: true,
    });
    expect(plan.scenes.map((scene) => scene.action)).toEqual(['reuse', 'recapture', 'reuse']);
    expect(plan.scenes[1]?.reason).toContain('recapture will record the updated steps');

    const started = performance.now();
    const result = await executeRegeneration(plan, {
      project: updatedProject,
      runDir: original.runDir,
      outputDir: join(directory, 'regenerated'),
      approve: true,
      quality: 'draft',
      applicationVersion: '2.0.0',
    });
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(120_000);
    expect(result.recapturedScenes).toEqual(['Onboarding']);
    expect(result.reusedScenes).toEqual(['Overview', 'Pricing']);
    expect(result.timeline.frames).toBeGreaterThan(0);
    expect(result.timeline.durationMs).toBeGreaterThan(0);
    expect(result.outputPath).not.toBeNull();
    expect(existsSync(result.outputPath!)).toBe(true);
    expect(readFileSync(result.outputPath!).length).toBeGreaterThan(1_000);
    expect(existsSync(join(result.outputRunDir, 'regeneration.json'))).toBe(true);
    expect(result.recapturedRuns[0]?.frames).toBeGreaterThan(0);
    // Original artifacts are untouched.
    expect(readFileSync(join(original.runDir, 'timeline.json')).equals(originalTimeline)).toBe(
      true,
    );
    expect(readFileSync(join(original.runDir, 'frames.json')).equals(originalFrames)).toBe(true);
    expect(result.validation.sourceUnchanged).toBe(true);

    // The exported file decodes and its duration matches the assembled timeline.
    const probe = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        result.outputPath!,
      ],
      { encoding: 'utf8' },
    );
    expect(probe.status, probe.stderr).toBe(0);
    const durationSeconds = Number(probe.stdout.trim());
    expect(Number.isFinite(durationSeconds)).toBe(true);
    expect(durationSeconds).toBeGreaterThan((result.timeline.durationMs / 1000) * 0.7);
    expect(durationSeconds).toBeLessThan((result.timeline.durationMs / 1000) * 1.3);
  }, 180_000);
});
