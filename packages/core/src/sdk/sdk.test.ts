import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { RecordOptions, RecordResult } from '../replay/index.js';
import type { JourneyProject } from '@journey/protocol';
import { createJourneyClient, JourneySdkError } from './index.js';

const fixturePath = fileURLToPath(
  new URL('../../../../examples/fixture-demo/demo.journey.json', import.meta.url),
);
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as unknown;

describe('Journey SDK facade', () => {
  it('validates a real fixture project and reports schema errors', () => {
    const client = createJourneyClient();
    const ok = client.validateProject(fixture);
    expect(ok.ok).toBe(true);
    expect(ok.issues.filter((issue) => issue.severity === 'error')).toEqual([]);

    const invalid = client.validateProject({ schemaVersion: 1, name: 'broken' });
    expect(invalid.ok).toBe(false);
    expect(invalid.issues[0]?.code).toBe('schema-invalid');
    expect(invalid.issues[0]?.severity).toBe('error');
    expect(invalid.issues[0]?.message).toBeTruthy();
  });

  it('plans through the injected driver with the deterministic default mode', async () => {
    const planDriver = vi.fn(async () => ({
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      planner: 'deterministic' as const,
      notes: [],
    }));
    const client = createJourneyClient({ plan: planDriver });
    const result = await client.plan({ url: 'http://app.test/', goal: 'Show the home page' });
    expect(result.steps).toHaveLength(1);
    expect(planDriver).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://app.test/',
        goal: 'Show the home page',
        mode: 'automatic',
      }),
    );
  });

  it('records through the injected driver, passes options and refuses invalid projects', async () => {
    const recordDriver = vi.fn(
      async (_project: JourneyProject, _options: RecordOptions) =>
        ({
          runDir: '/tmp/run',
          videoPath: '/tmp/run/demo.mp4',
          durationMs: 10,
          frameCount: 1,
          output: null,
          recoveries: [],
        }) satisfies RecordResult,
    );
    const client = createJourneyClient({ record: recordDriver });
    const result = await client.record(fixture, { outputDir: '/tmp/out', theme: 'dark' });
    expect(result.runDir).toBe('/tmp/run');
    expect(recordDriver).toHaveBeenCalledWith(
      expect.objectContaining({ name: expect.any(String) }),
      {
        outputDir: '/tmp/out',
        theme: 'dark',
      },
    );
    await expect(
      client.record({ schemaVersion: 99 }, { outputDir: '/tmp/out' }),
    ).rejects.toMatchObject({
      name: 'JourneySdkError',
      code: 'invalid-project',
    });
    await expect(
      client.record({ schemaVersion: 99 }, { outputDir: '/tmp/out' }),
    ).rejects.toBeInstanceOf(JourneySdkError);
    expect(recordDriver).toHaveBeenCalledTimes(1);
  });

  it('maps invalid input and cancellation to typed JourneySdkError codes', async () => {
    const controller = new AbortController();
    controller.abort();
    const recordDriver = vi.fn();
    const planDriver = vi.fn();
    const client = createJourneyClient({ record: recordDriver, plan: planDriver });

    const invalid = await client
      .record({ schemaVersion: 99 }, { outputDir: '/tmp/out' })
      .catch((error) => error);
    expect(invalid).toBeInstanceOf(JourneySdkError);
    expect(invalid.code).toBe('invalid-project');

    await expect(
      client.record(fixture, { outputDir: '/tmp/out', signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'JourneySdkError', code: 'aborted' });
    expect(recordDriver).not.toHaveBeenCalled();

    const abortingPlan = vi.fn(async () => {
      const error = new Error('cancelled');
      error.name = 'AbortError';
      throw error;
    });
    const abortedClient = createJourneyClient({ plan: abortingPlan });
    const aborted = await abortedClient.plan({ url: 'http://app.test/' }).catch((error) => error);
    expect(aborted).toBeInstanceOf(JourneySdkError);
    expect(aborted.code).toBe('aborted');
  });

  it('re-composes an existing run through the export driver', async () => {
    const exportDriver = vi.fn(async () => '/tmp/run/demo.mp4');
    const client = createJourneyClient({ exportRun: exportDriver });
    const video = await client.exportRun('/tmp/run', { theme: 'light' });
    expect(video).toBe('/tmp/run/demo.mp4');
    expect(exportDriver).toHaveBeenCalledWith('/tmp/run', { theme: 'light' });
  });
});
