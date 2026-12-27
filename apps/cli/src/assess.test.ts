import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from './index.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-assess-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

async function run(args: string[]): Promise<void> {
  await createProgram().parseAsync(['node', 'journey', ...args]);
}

describe('journey assess', () => {
  it('reports unknown scenes with missing provenance without touching the run or live app', async () => {
    const dir = tempDir();
    const projectFile = join(dir, 'demo.journey.json');
    writeFileSync(
      projectFile,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Assess fixture',
        target: { url: 'http://localhost:3000' },
        presentation: {
          width: 1920,
          height: 1080,
          fps: 30,
          theme: 'dark',
          motion: 'smooth',
        },
        steps: [
          { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
          { id: 'step-002', action: 'wait', durationMs: 500 },
        ],
      }),
    );
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ id: 'legacy-run', status: 'completed' }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const report = join(dir, 'assessment.json');
    try {
      await run(['assess', projectFile, '--no-live', '--json', '--out', report]);
      const printed = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as {
        provenance: { found: boolean; error: string };
        scenes: Array<{ status: string; reasons: string[] }>;
      };
      expect(printed.provenance.found).toBe(false);
      expect(printed.provenance.error).toContain('missing provenance.json');
      expect(printed.scenes.every((scene) => scene.status === 'unknown')).toBe(true);
      expect(printed.scenes[0]!.reasons.join(' ')).toContain('missing provenance.json');
    } finally {
      log.mockRestore();
    }
  });

  it('accepts a project without scene labels and prints a readable assessment', async () => {
    const dir = tempDir();
    const projectFile = join(dir, 'demo.journey.json');
    writeFileSync(
      projectFile,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Legacy project',
        target: { url: 'http://localhost:3000' },
        presentation: {
          width: 1920,
          height: 1080,
          fps: 30,
          theme: 'dark',
          motion: 'smooth',
        },
        steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
      }),
    );
    const info = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run(['assess', projectFile, '--no-live']);
      const output = info.mock.calls.map((call) => String(call[0])).join('\n');
      expect(output).toContain('Assessment for Legacy project (read-only)');
      expect(output).toContain('live application: live application check skipped (--no-live)');
      expect(output).toContain('Scene 1: unknown');
    } finally {
      info.mockRestore();
    }
  });
});
