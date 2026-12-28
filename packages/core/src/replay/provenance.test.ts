import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JourneyProject } from '@journey/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assessProject,
  parseSceneProvenanceDocument,
  PROVENANCE_FILE,
} from '../regeneration/index.js';
import { recordProject } from './index.js';

/**
 * Integration evidence for B3: a real headless Chromium recording writes
 * provenance.json beside the canonical run artifacts, and assessment reads it
 * without modifying the run. Capture-only (skipExport) keeps the test quick.
 */
describe('recorded run provenance', () => {
  const dir = mkdtempSync(join(tmpdir(), 'journey-provenance-record-'));
  let server: ReturnType<typeof createServer>;
  let base = '';

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Provenance fixture</title></head>
  <body data-case="provenance">
    <main>
      <h1>Create your workspace</h1>
      <form aria-label="Create workspace" onsubmit="return false">
        <label for="workspace-name">Workspace name</label>
        <input id="workspace-name" name="workspace" type="text" />
        <button type="button">Continue</button>
      </form>
    </main>
  </body>
</html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes versioned provenance beside captured artifacts and assesses read-only', async () => {
    const project: JourneyProject = {
      schemaVersion: 1,
      name: 'Provenance fixture demo',
      target: { url: base },
      presentation: {
        width: 1920,
        height: 1080,
        fps: 30,
        theme: 'dark',
        motion: 'smooth',
      },
      steps: [
        { id: 'step-001', scene: 'Form', action: 'navigate', url: base },
        {
          id: 'step-002',
          scene: 'Form',
          action: 'type',
          target: { strategy: 'role', role: 'textbox', name: 'Workspace name' },
          text: 'Acme',
        },
      ],
    };
    const result = await recordProject(project, {
      outputDir: dir,
      skipExport: true,
      pace: 'fast',
      applicationVersion: '1.0.0',
      browserEngine: 'chromium',
    });
    expect(result.frameCount).toBeGreaterThan(0);
    const provenancePath = join(result.runDir, PROVENANCE_FILE);
    expect(existsSync(provenancePath)).toBe(true);
    const raw = JSON.parse(readFileSync(provenancePath, 'utf8'));
    const parsed = parseSceneProvenanceDocument(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.document.version).toBe(1);
    expect(parsed.document.application.version).toBe('1.0.0');
    expect(parsed.document.capture.runId).toBe(result.runDir.split(/[\\/]/).at(-1));
    expect(parsed.document.capture.frames).toBe(result.frameCount);
    expect(parsed.document.capture.videoFile).toBeNull();
    expect(parsed.document.scenes).toHaveLength(1);
    expect(parsed.document.scenes[0]).toMatchObject({
      name: 'Form',
      route: '/',
      actions: ['navigate', 'type'],
    });
    expect(parsed.document.scenes[0]!.targets).toEqual([
      { strategy: 'role', role: 'textbox', name: 'Workspace name' },
    ]);
    // recordProject cannot cheaply snapshot every route at capture time, so
    // content fingerprints stay unverified until supplied by a snapshot source.
    expect(parsed.document.scenes[0]!.stateFingerprint).toBeNull();

    const timelineBefore = readFileSync(join(result.runDir, 'timeline.json'));
    const assessment = assessProject(project, {
      runDir: result.runDir,
      noLiveReason: 'test does not re-observe the application',
    });
    expect(assessment.provenance.found).toBe(true);
    expect(assessment.captureDependencies.ok).toBe(true);
    expect(assessment.scenes[0]!.status).toBe('unknown');
    expect(readFileSync(join(result.runDir, 'timeline.json')).equals(timelineBefore)).toBe(true);
  }, 60_000);
});
