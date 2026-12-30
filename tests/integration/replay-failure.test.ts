import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AmbiguousTargetError, listRuns, recordProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startRouteServer } from '../helpers/fixture-server.js';

/**
 * A real recording failure must leave a structured record in the run
 * manifest: which step failed, why, whether repeating it could repeat an
 * action, and never raw page markup.
 */
let server: Awaited<ReturnType<typeof startRouteServer>>['server'];
let origin: string;
/** Responses that never finish on their own, destroyed at teardown. */
const hangingResponses: ServerResponse[] = [];

const html =
  (body: string) =>
  (_request: unknown, response: ServerResponse): void => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><body><main><h1>Failure fixture</h1>${body}</main></body></html>`,
    );
  };

beforeAll(async () => {
  const started = await startRouteServer({
    '/ambiguous': html('<button>View report</button><button>View invoice</button>'),
    // Accepts the navigation request and never answers: the navigation was
    // already sent, so the step must be marked as an uncertain dispatch.
    '/hang': (_request, response) => {
      hangingResponses.push(response);
    },
  });
  server = started.server;
  origin = started.origin;
});

afterAll(async () => {
  for (const response of hangingResponses) response.destroy();
  await closeServer(server);
});

const projectFor = (path: string, steps: JourneyProject['steps']): JourneyProject => ({
  schemaVersion: 1,
  name: `Failure ${path}`,
  target: { url: `${origin}${path}` },
  presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'none' },
  steps,
});

describe('structured recording failures', () => {
  it('writes an ambiguous target failure that is not retryable', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'journey-record-failure-'));
    try {
      const project = projectFor('/ambiguous', [
        { id: 'step-001', action: 'navigate', url: `${origin}/ambiguous` },
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'View' },
        },
      ]);
      const error = await recordProject(project, {
        outputDir: directory,
        skipExport: true,
      }).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(AmbiguousTargetError);

      const manifest = listRuns(directory)[0];
      expect(manifest?.status).toBe('failed');
      expect(manifest?.failureStage).toBe('capture');
      expect(manifest?.failure).toMatchObject({
        code: 'AMBIGUOUS_TARGET',
        stage: 'capture',
        ambiguous: true,
        retryable: false,
        dispatchUncertain: false,
        step: { index: 1, id: 'step-002', action: 'click', target: 'button "View"' },
      });
      expect(manifest?.failure?.candidates?.length).toBeGreaterThanOrEqual(2);

      const raw = readFileSync(join(directory, manifest!.id, 'run.json'), 'utf8');
      expect(raw).toContain('"AMBIGUOUS_TARGET"');
      expect(raw).not.toContain('<button');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 120_000);

  it('marks a navigation that was sent but never confirmed as an uncertain dispatch', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'journey-record-uncertain-'));
    try {
      const project = projectFor('/hang', [
        { id: 'step-001', action: 'navigate', url: `${origin}/hang` },
      ]);
      const error = await recordProject(project, {
        outputDir: directory,
        skipExport: true,
      }).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(Error);

      const manifest = listRuns(directory)[0];
      expect(manifest?.status).toBe('failed');
      expect(manifest?.failure).toMatchObject({
        code: 'TARGET_NOT_FOUND',
        stage: 'capture',
        dispatchUncertain: true,
        retryable: false,
        step: { index: 0, id: 'step-001', action: 'navigate', target: `${origin}/hang` },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 120_000);
});
