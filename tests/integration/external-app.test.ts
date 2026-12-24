import {
  discover,
  planNarrativeDeterministic,
  previewProject,
  recordProject,
  validateProject,
} from '@journey/core';
import { projectSchema } from '@journey/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Track C qualification for an independently developed application.
 *
 * Opt in by pointing JOURNEY_APP_URL at a locally controlled app, for example
 * a Swagger UI served with a mock backend:
 *
 *   JOURNEY_APP_URL=http://127.0.0.1:4321/
 *
 * It runs the real pipeline (discovery, deterministic planning, validation,
 * browser execution) and, with JOURNEY_APP_RECORD=1, a full recording and
 * export. Failures are written to the report as data: the point is an honest
 * compatibility record, not a green check.
 */
const url = process.env.JOURNEY_APP_URL;
const enabled = Boolean(url);
const record = process.env.JOURNEY_APP_RECORD === '1';
const label = process.env.JOURNEY_APP_LABEL ?? new URL(url ?? 'http://local.invalid').hostname;

describe.skipIf(!enabled)('external application qualification', () => {
  it('discovers, plans, executes and optionally records a local application', async () => {
    const outputDir = join(
      process.cwd(),
      'artifacts',
      'track-c',
      label.replace(/[^a-z0-9]+/gi, '-'),
    );
    mkdirSync(outputDir, { recursive: true });

    const discoveryStarted = Date.now();
    const discovery = await discover(url!, {
      maxPages: 10,
      maxDepth: 2,
      timeoutMs: 45_000,
      headless: true,
    });
    const discoveryMs = Date.now() - discoveryStarted;

    const planStarted = Date.now();
    const narrative = planNarrativeDeterministic(discovery, 16);
    const planMs = Date.now() - planStarted;
    const project = projectSchema.parse({
      schemaVersion: 1,
      name: `Track C ${label}`,
      target: { url: url! },
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: narrative.steps,
    });
    const validation = validateProject(project).map((issue) => ({
      code: issue.code,
      severity: issue.severity,
      message: issue.message,
    }));

    let execution: Record<string, unknown>;
    try {
      const started = Date.now();
      const { events, recoveries } = await previewProject(project, { headed: false });
      execution = {
        ok: true,
        durationMs: Date.now() - started,
        events: events.length,
        actions: events.map((event) => event.type),
        recoveries,
      };
    } catch (error) {
      execution = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    let recording: Record<string, unknown> | null = null;
    if (record) {
      try {
        const result = await recordProject(project, {
          outputDir,
          headed: false,
          pace: 'fast',
        });
        recording = {
          ok: true,
          runDir: result.runDir,
          videoPath: result.videoPath,
          durationMs: result.durationMs,
          frames: result.frameCount,
          output: result.output,
          recoveries: result.recoveries,
        };
      } catch (error) {
        recording = {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const report = {
      label,
      url,
      createdAt: new Date().toISOString(),
      discovery: {
        ms: discoveryMs,
        pages: discovery.pages.map((page) => ({
          url: page.url,
          title: page.title,
          depth: page.depth,
          elements: page.elements.length,
          headings: page.headings.length,
        })),
      },
      plan: {
        ms: planMs,
        steps: narrative.steps.length,
        stepsJson: narrative.steps,
        scenes: narrative.scenes,
        notes: narrative.notes,
      },
      validation,
      execution,
      recording,
    };
    writeFileSync(join(outputDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

    // The record is the deliverable; discovery must at least have worked.
    expect(discovery.pages.length).toBeGreaterThan(0);
  }, 600_000);
});
