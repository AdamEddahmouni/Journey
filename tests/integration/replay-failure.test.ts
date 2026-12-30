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
    '/secret': html('<div id="result">CANARY_PRIVATE_PAGE_CONTENT</div>'),
    // Drops the connection on the approved origin so navigation fails fast.
    '/abort': (_request, response) => {
      response.destroy();
    },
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
        priorInteractions: false,
        step: { index: 0, id: 'step-001', action: 'navigate', target: `${origin}/hang` },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 120_000);

  it('redacts credentials, query values and page text from failure manifests', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'journey-record-privacy-'));
    try {
      const secretUrl = `${origin}/abort?access_token=CANARY_ACCESS_TOKEN&account=CANARY_ACCOUNT_9`;
      const navigationProject = projectFor('/secret', [
        { id: 'step-001', action: 'navigate', url: secretUrl },
      ]);
      await recordProject(navigationProject, {
        outputDir: directory,
        skipExport: true,
      }).catch((cause: unknown) => cause);
      const navigation = listRuns(directory)[0];
      expect(navigation?.failure).toBeDefined();
      expect(navigation?.failure?.step?.target).toContain('/abort');
      expect(navigation?.failure?.step?.target).toContain('access_token=redacted');
      expect(navigation?.failure?.step?.target).toContain('account=redacted');
      expect(navigation?.failure?.step?.target).not.toContain('CANARY');
      expect(navigation?.failure?.message).not.toContain('CANARY');
      expect(navigation?.error).toBe(navigation?.failure?.message);
      const navigationRaw = readFileSync(join(directory, navigation!.id, 'run.json'), 'utf8');
      expect(navigationRaw).not.toContain('CANARY_ACCESS_TOKEN');
      expect(navigationRaw).not.toContain('CANARY_ACCOUNT_9');

      const assertionProject = projectFor('/secret', [
        { id: 'step-001', action: 'navigate', url: `${origin}/secret` },
        {
          id: 'step-002',
          action: 'assert',
          target: { strategy: 'css', selector: '#result' },
          text: 'Expected public text',
        },
      ]);
      await recordProject(assertionProject, {
        outputDir: directory,
        skipExport: true,
      }).catch((cause: unknown) => cause);
      const assertion = listRuns(directory).find((run) => run.failure?.code === 'ASSERTION_FAILED');
      expect(assertion?.failure).toBeDefined();
      expect(assertion?.failure?.message).toContain('Assertion failed');
      expect(assertion?.failure?.message).not.toContain('CANARY_PRIVATE_PAGE_CONTENT');
      const assertionRaw = readFileSync(join(directory, assertion!.id, 'run.json'), 'utf8');
      expect(assertionRaw).not.toContain('CANARY_PRIVATE_PAGE_CONTENT');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 120_000);
});
