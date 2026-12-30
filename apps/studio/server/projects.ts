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
import { safeChild, safeRoot } from '@journey/core';
import { anyProjectSchema, slug, type AnyJourneyProject } from '@journey/protocol';
import type { StoredProjectSummary } from '../shared/types.js';

/** A stored project is small; anything larger is not one of ours. */
const MAX_STORED_PROJECT_BYTES = 5 * 1024 * 1024;

interface StoredFile {
  savedAt: string;
  project: AnyJourneyProject;
  /** Projected desktop run whose saved edits this project is linked to. */
  runId?: string;
}

/**
 * Local project persistence for Studio Lite.
 *
 * Each project is one human-readable JSON file: `<id>.journey.json`.
 */
export class ProjectStore {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = safeRoot(directory);
    mkdirSync(this.directory, { recursive: true });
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
          ...(stored.runId === undefined ? {} : { runId: stored.runId }),
        });
      } catch {
        // Ignore malformed project files.
      }
    }
    return summaries.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  get(id: string): AnyJourneyProject | null {
    try {
      return this.readFile(`${assertId(id)}.journey.json`).project;
    } catch {
      return null;
    }
  }

  save(projectInput: AnyJourneyProject, id?: string, runId?: string): StoredProjectSummary {
    const project = anyProjectSchema.parse(projectInput);
    const projectId = id
      ? assertId(id)
      : `${slug(project.name, 'project')}-${Date.now().toString(36)}`;
    const stored: StoredFile = {
      savedAt: new Date().toISOString(),
      project,
      ...(runId === undefined ? {} : { runId: assertId(runId, 'run') }),
    };
    const target = join(this.directory, `${projectId}.journey.json`);
    // Atomic replace: a crash mid-write must not truncate a saved project.
    const temporary = `${target}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`);
    renameSync(temporary, target);
    return {
      id: projectId,
      name: project.name,
      savedAt: stored.savedAt,
      ...(stored.runId === undefined ? {} : { runId: stored.runId }),
    };
  }

  /** The run a saved project is linked to, when it has one. */
  runIdFor(id: string): string | null {
    try {
      return this.readFile(`${assertId(id)}.journey.json`).runId ?? null;
    } catch {
      return null;
    }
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
    const path = safeChild(this.directory, name);
    const size = statSync(path).size;
    if (size > MAX_STORED_PROJECT_BYTES) {
      throw new Error(`Stored project ${name} is too large (${size} bytes).`);
    }
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as StoredFile;
    const runId =
      typeof parsed.runId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(parsed.runId)
        ? parsed.runId
        : undefined;
    return {
      savedAt: parsed.savedAt,
      project: anyProjectSchema.parse(parsed.project),
      ...(runId === undefined ? {} : { runId }),
    };
  }
}

function assertId(id: string, label = 'project'): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) throw new Error(`Invalid ${label} id "${id}".`);
  return id;
}
