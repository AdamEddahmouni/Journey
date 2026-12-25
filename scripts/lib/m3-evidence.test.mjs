import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearSyntheticM3Outputs, SYNTHETIC_M3_OUTPUTS } from './m3-evidence.mjs';

const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('clearSyntheticM3Outputs', () => {
  it('removes only the synthetic outputs and keeps live evidence', () => {
    const root = mkdtempSync(join(tmpdir(), 'journey-m3-evidence-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'live-smoke'), { recursive: true });
    writeFileSync(join(root, 'live-smoke', 'shot.png'), 'live');
    mkdirSync(join(root, 'shell-live'), { recursive: true });
    writeFileSync(join(root, 'shell-live', 'studio-export.png'), 'live');
    writeFileSync(join(root, 'README.md'), 'notes');
    mkdirSync(join(root, 'runs', 'old-run'), { recursive: true });
    writeFileSync(join(root, 'runs', 'old-run', 'run.json'), '{}');
    mkdirSync(join(root, 'projects'), { recursive: true });
    writeFileSync(join(root, 'projects', 'saved.json'), '{}');
    for (const name of [
      'session.json',
      'studio-evidence.json',
      'demo.journey.json',
      'evidence.json',
    ]) {
      writeFileSync(join(root, name), '{}');
    }

    clearSyntheticM3Outputs(root);

    expect(SYNTHETIC_M3_OUTPUTS).toEqual([
      'runs',
      'projects',
      'session.json',
      'studio-evidence.json',
      'demo.journey.json',
      'evidence.json',
    ]);
    for (const name of SYNTHETIC_M3_OUTPUTS) {
      expect(existsSync(join(root, name))).toBe(false);
    }
    expect(existsSync(join(root, 'live-smoke', 'shot.png'))).toBe(true);
    expect(existsSync(join(root, 'shell-live', 'studio-export.png'))).toBe(true);
    expect(existsSync(join(root, 'README.md'))).toBe(true);
  });
});
