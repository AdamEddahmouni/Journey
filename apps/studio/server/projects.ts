import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import type { StoredProjectSummary } from '../shared/types.js';

interface StoredFile {
  savedAt: string;
  project: JourneyProject;
}

/**
 * Local project persistence for Studio Lite.
 *
 * Each project is one human-readable JSON file: `<id>.journey.json`.
 */
export class ProjectStore {
  constructor(private readonly directory: string) {
    mkdirSync(directory, { recursive: true });
  }

  list(): StoredProjectSummary[] {
    const summaries: StoredProjectSummary[] = [];
    for (const entry of readdirSync(this.directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.journey.json')) continue;
      try {
        const stored = this.readFile(entry.name);
        summaries.push({
          id: entry.name.replace(/\.journey\.json$/, ''),
          name: stored.project.name,
          savedAt: stored.savedAt,
        });
      } catch {
        // Ignore malformed project files.
      }
    }
    return summaries.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  get(id: string): JourneyProject | null {
    try {
      return this.readFile(`${assertId(id)}.journey.json`).project;
    } catch {
      return null;
    }
  }

  save(projectInput: JourneyProject, id?: string): StoredProjectSummary {
    const project = projectSchema.parse(projectInput);
    const projectId = id ? assertId(id) : `${slug(project.name)}-${Date.now().toString(36)}`;
    const stored: StoredFile = { savedAt: new Date().toISOString(), project };
    writeFileSync(
      join(this.directory, `${projectId}.journey.json`),
      `${JSON.stringify(stored, null, 2)}\n`,
    );
    return { id: projectId, name: project.name, savedAt: stored.savedAt };
  }

  remove(id: string): boolean {
    try {
      rmSync(join(this.directory, `${assertId(id)}.journey.json`));
      return true;
    } catch {
      return false;
    }
  }

  private readFile(name: string): StoredFile {
    const parsed = JSON.parse(readFileSync(join(this.directory, name), 'utf8')) as StoredFile;
    return { savedAt: parsed.savedAt, project: projectSchema.parse(parsed.project) };
  }
}

function assertId(id: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) throw new Error(`Invalid project id "${id}".`);
  return id;
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'project'
  );
}
