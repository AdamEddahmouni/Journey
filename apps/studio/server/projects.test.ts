import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { JourneyProject } from '@journey/protocol';
import { ProjectStore } from './projects.js';

const directory = mkdtempSync(join(tmpdir(), 'journey-projects-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const project: JourneyProject = {
  schemaVersion: 1,
  name: 'Stored project',
  target: { url: 'http://localhost:3000' },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
};

describe('ProjectStore', () => {
  it('saves and reads a project through the atomic replace', () => {
    const store = new ProjectStore(join(directory, 'saved'));
    const summary = store.save(project);
    expect(store.get(summary.id)?.name).toBe('Stored project');
    expect(store.list().map((entry) => entry.id)).toContain(summary.id);
  });

  it('ignores an oversized stored file instead of reading it', () => {
    const storeDirectory = join(directory, 'oversized');
    const store = new ProjectStore(storeDirectory);
    writeFileSync(join(storeDirectory, 'huge.journey.json'), 'x'.repeat(5 * 1024 * 1024 + 1));
    expect(store.list()).toEqual([]);
    expect(store.get('huge')).toBeNull();
  });

  it('never resolves an id outside the store directory', () => {
    const store = new ProjectStore(join(directory, 'escape'));
    expect(store.get('..')).toBeNull();
    expect(() => store.save(project, '..')).toThrow(/Invalid project id/);
  });
});
