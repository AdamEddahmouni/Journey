import { AmbiguousTargetError, presentProject, type PresentationDecision } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer, startRouteServer } from '../helpers/fixture-server.js';

/**
 * Live presentation (V020-H): the same validated engine driven step by step,
 * pausing only at safe boundaries and reporting exactly what ran.
 */
describe('live presentation', () => {
  const project = (origin: string): JourneyProject => ({
    schemaVersion: 1,
    name: 'Live presentation',
    target: { url: `${origin}/stateful/` },
    presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'none' },
    steps: [
      { id: 'step-001', action: 'navigate', url: `${origin}/stateful/` },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'tab', name: 'Overview' },
      },
      { id: 'step-003', action: 'scroll', target: { strategy: 'heading', name: 'Activity' } },
    ],
  });

  it('presents every step when the viewer keeps advancing', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const seen: number[] = [];
      const outcome = await presentProject(project(origin), {
        headed: false,
        requestAdvance: async (info) => {
          seen.push(info.index);
          return 'advance';
        },
      });
      expect(seen).toEqual([1, 2, 3]);
      expect(outcome).toMatchObject({ completed: true, executed: 3, total: 3, stopped: false });
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('re-asks after a pause and stops at the next safe boundary', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const script: PresentationDecision[] = ['advance', 'pause', 'advance', 'stop'];
      const outcome = await presentProject(project(origin), {
        headed: false,
        requestAdvance: async () => script.shift() ?? 'stop',
      });
      // The pause asks again before step 2; the stop then prevents step 3.
      expect(outcome).toMatchObject({ completed: false, executed: 2, stopped: true });
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('reports a failed step instead of pretending it ran', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const broken: JourneyProject = {
        ...project(origin),
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/stateful/` },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Not on this page' },
          },
        ],
      };
      const outcome = await presentProject(broken, {
        headed: false,
        requestAdvance: async () => 'advance',
      });
      expect(outcome.executed).toBe(1);
      expect(outcome.failure?.index).toBe(2);
      expect(outcome.failure?.message).toContain('could not resolve');
      expect(outcome.completed).toBe(false);
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('reports an ambiguous target as a failed step without executing it', async () => {
    const { server, origin } = await startRouteServer({
      '/duplicate': (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end('<!doctype html><main><button>Save</button><button>Save</button></main>');
      },
    });
    try {
      const ambiguous: JourneyProject = {
        ...project(origin),
        target: { url: `${origin}/duplicate` },
        steps: [
          { id: 'step-001', action: 'navigate', url: `${origin}/duplicate` },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Save' },
          },
        ],
      };
      const failures: Error[] = [];
      const outcome = await presentProject(ambiguous, {
        headed: false,
        requestAdvance: async () => 'advance',
        onStepError: async (_info, error) => {
          failures.push(error);
          return false;
        },
      });
      expect(outcome).toMatchObject({
        completed: false,
        executed: 1,
        total: 2,
        stopped: false,
        failure: { index: 2 },
      });
      expect(failures).toHaveLength(1);
      expect(failures[0]).toBeInstanceOf(AmbiguousTargetError);
      expect((failures[0] as AmbiguousTargetError).code).toBe('AMBIGUOUS_TARGET');
      expect(failures[0]?.message).toMatch(
        /^Run stopped: ambiguous target button "Save" resolved to 2 elements/,
      );
      expect(failures[0]?.message).not.toContain('Paused');
      expect(outcome.failure?.message).toContain('resolved to 2 elements');
    } finally {
      await closeServer(server);
    }
  }, 120_000);
});
