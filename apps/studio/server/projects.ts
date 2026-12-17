import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import type { StoredProjectSummary } from '../shared/types.js';

/** A stored project is small; anything larger is not one of ours. */
const MAX_STORED_PROJECT_BYTES = 5 * 1024 * 1024;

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
    const target = join(this.directory, `${projectId}.journey.json`);
    // Atomic replace: a crash mid-write must not truncate a saved project.
    const temporary = `${target}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`);
    renameSync(temporary, target);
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
    const path = join(this.directory, name);
    const size = statSync(path).size;
    if (size > MAX_STORED_PROJECT_BYTES) {
      throw new Error(`Stored project ${name} is too large (${size} bytes).`);
    }
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as StoredFile;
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
