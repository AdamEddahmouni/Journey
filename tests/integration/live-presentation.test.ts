import { presentProject, type PresentationDecision } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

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
      expect(outcome.failure?.message).toContain('Could not resolve');
      expect(outcome.completed).toBe(false);
    } finally {
      await closeServer(server);
    }
  }, 120_000);
});
