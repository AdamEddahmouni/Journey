import { discover, planDeterministic, recordProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * J015 representative recordings: the automatic planner's own output is
 * recorded for each application archetype, so before/after comparisons are
 * real demonstrations and not handcrafted plans.
 *
 * Opt in with JOURNEY_RECORDINGS=1. The label names the output set under
 * artifacts/j015/recordings/ (gitignored), e.g. baseline or improved.
 */
const enabled = process.env.JOURNEY_RECORDINGS === '1';
const label = process.env.JOURNEY_RECORDINGS_LABEL ?? 'current';

const FIXTURES = ['/landing/', '/spa/', '/forms/', '/dashboard/', '/configurator/', '/hostile/'];

const presentation: JourneyProject['presentation'] = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

interface RecordedFixture {
  path: string;
  steps: number;
  actions: string[];
  runDir: string | null;
  video: string | null;
  durationMs: number | null;
  frames: number | null;
  error?: string;
}

describe.skipIf(!enabled)('J015 representative recordings', () => {
  it('records one automatically planned demonstration per fixture', async () => {
    const { server, origin } = await startFixtureServer();
    const outputDir = join(process.cwd(), 'artifacts', 'j015', 'recordings', label);
    mkdirSync(outputDir, { recursive: true });
    const index: RecordedFixture[] = [];

    try {
      for (const path of FIXTURES) {
        const url = `${origin}${path}`;
        try {
          const discovery = await discover(url, {
            maxPages: 10,
            maxDepth: 2,
            timeoutMs: 45_000,
            headless: true,
          });
          const steps = planDeterministic(discovery);
          const project: JourneyProject = {
            schemaVersion: 1,
            name: `J015 ${path}`,
            target: { url },
            presentation,
            steps,
          };
          const result = await recordProject(project, {
            outputDir: join(outputDir, path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')),
            pace: 'fast',
            theme: 'dark',
          });
          index.push({
            path,
            steps: steps.length,
            actions: steps.map((step) => step.action),
            runDir: result.runDir,
            video: result.videoPath,
            durationMs: result.durationMs,
            frames: result.frameCount,
          });
          console.log(`${path}: ${result.videoPath ?? '(no video)'}`);
        } catch (error) {
          index.push({
            path,
            steps: 0,
            actions: [],
            runDir: null,
            video: null,
            durationMs: null,
            frames: null,
            error: error instanceof Error ? error.message : String(error),
          });
          console.log(`${path}: FAILED ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } finally {
      writeFileSync(join(outputDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
      await closeServer(server);
    }

    expect(index.filter((entry) => entry.video !== null)).toHaveLength(FIXTURES.length);
  }, 900_000);
});
