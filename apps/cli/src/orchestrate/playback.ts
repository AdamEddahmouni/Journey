/**
 * Local playback for `journey orchestrate`. A playback step names a stored
 * project by id and schemaVersion; `--project <id>=<path>` maps that id to a
 * local project file or run directory. Playback never creates a terminal
 * adapter and never dispatches terminal or desktop actions.
 *
 * - schemaVersion 1 browser projects run through the normal preview path
 *   (`previewProject`): the Actor executes the closed browser script under the
 *   normal plan validation and safety policy. It is headless unless a human
 *   terminal runs it without `--headless`.
 * - schemaVersion 2 desktop projects play from captured media: the run's
 *   stored frames and timeline are rendered to `playback.mp4` in the run
 *   directory with the normal export path (`exportRun`), like `journey export`.
 *   That creates or replaces the video and updates `run.json` when present;
 *   the stored project, frames and timeline are not changed and recorded
 *   desktop steps are never re-executed.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  assertValidProject,
  exportRun,
  previewProject,
  type OrchestrationPlayback,
} from '@journey/core';
import {
  agentIdSchema,
  safeParseAnyProject,
  type DesktopProject,
  type JourneyProject,
  type OrchestrationDocument,
  type OrchestrationProjectReference,
} from '@journey/protocol';
import { CliUsageError } from '../ci.js';
import { formatDocumentIssues, printableLine } from '../cli-helpers.js';
import { readJsonFile } from './loader.js';
import type { OrchestratePlaybackReport } from './report.js';

type ResolvedProject =
  | { schemaVersion: 1; project: JourneyProject }
  | { schemaVersion: 2; project: DesktopProject; runDir: string };

export interface LocalPlaybackOptions {
  /** Open a visible browser for browser playback; false keeps it headless. */
  headed: boolean;
  /** Allow consequential actions in schemaVersion 1 browser playback projects. */
  allowConsequentialActions: boolean;
  /** Browser playback progress messages. */
  onMessage?: ((message: string) => void) | undefined;
  /** Desktop render progress as a fraction from 0 to 1. */
  onProgress?: ((fraction: number) => void) | undefined;
}

export interface LocalPlayback {
  playback: OrchestrationPlayback;
  /** Played projects, appended when a playback step completes. */
  playbacks: OrchestratePlaybackReport[];
}

/** Parse repeatable `--project <id>=<path>` mappings. */
export function parseProjectMappings(entries: readonly string[]): Map<string, string> {
  const mappings = new Map<string, string>();
  for (const entry of entries) {
    const separator = entry.indexOf('=');
    const id = separator === -1 ? '' : entry.slice(0, separator);
    const path = separator === -1 ? '' : entry.slice(separator + 1);
    if (id.length === 0 || path.length === 0) {
      throw new CliUsageError('Project mapping must have the form id=path.');
    }
    if (!agentIdSchema.safeParse(id).success) {
      throw new CliUsageError(
        `Invalid project id "${printableLine(id.slice(0, 64))}": IDs may only contain letters, digits, "-" and "_".`,
      );
    }
    if (mappings.has(id)) {
      throw new CliUsageError(`Duplicate project mapping id "${id}".`);
    }
    mappings.set(id, path);
  }
  return mappings;
}

function playbackKey(reference: OrchestrationProjectReference): string {
  return `${reference.schemaVersion}:${reference.id}`;
}

function resolveMappedProject(
  reference: OrchestrationProjectReference,
  mappings: ReadonlyMap<string, string>,
): ResolvedProject {
  const mapped = mappings.get(reference.id);
  if (mapped === undefined) {
    throw new CliUsageError(
      `Playback project "${reference.id}" has no local mapping. Pass --project ${reference.id}=PATH with a local project file or run directory.`,
    );
  }
  const target = resolve(mapped);
  if (!existsSync(target)) {
    throw new CliUsageError(
      `Project mapping "${reference.id}" points to a path that does not exist: ${target}.`,
    );
  }
  const isDirectory = statSync(target).isDirectory();
  const runDir = isDirectory ? target : dirname(target);
  const file = isDirectory ? join(target, 'demo.journey.json') : target;
  if (!existsSync(file)) {
    throw new CliUsageError(
      `Project mapping "${reference.id}" points to a directory without demo.journey.json: ${target}.`,
    );
  }
  const parsed = safeParseAnyProject(readJsonFile(file, `Project "${reference.id}"`));
  if (!parsed.success) {
    const issues = formatDocumentIssues(parsed.error.issues);
    throw new CliUsageError(
      `Invalid project file for "${reference.id}": ${issues}. File: ${file}.`,
    );
  }
  const project = parsed.data;
  if (project.schemaVersion !== reference.schemaVersion) {
    throw new CliUsageError(
      `Playback project "${reference.id}" is schemaVersion ${project.schemaVersion}, but the step expects schemaVersion ${reference.schemaVersion}.`,
    );
  }
  if (project.schemaVersion === 1) {
    return { schemaVersion: 1, project };
  }
  for (const required of ['frames.json', 'timeline.json']) {
    if (!existsSync(join(runDir, required))) {
      throw new CliUsageError(
        `Playback project "${reference.id}" needs its run directory with frames.json and timeline.json. Pass that run directory as the --project value for ${reference.id}.`,
      );
    }
  }
  return { schemaVersion: 2, project, runDir };
}

/**
 * Resolve every playback reference before step 1 and validate browser projects
 * with the normal plan validation. Any missing mapping, wrong version or
 * invalid project is an input error before the runner starts.
 */
export function createLocalPlayback(
  document: OrchestrationDocument,
  mappings: ReadonlyMap<string, string>,
  options: LocalPlaybackOptions,
): LocalPlayback {
  const resolved = new Map<string, ResolvedProject>();
  for (const step of document.steps) {
    if (step.type !== 'playback') continue;
    const key = playbackKey(step.project);
    if (resolved.has(key)) continue;
    const project = resolveMappedProject(step.project, mappings);
    if (project.schemaVersion === 1) {
      assertValidProject(project.project, {
        allowConsequentialActions: options.allowConsequentialActions,
      });
    }
    resolved.set(key, project);
  }
  const playbacks: OrchestratePlaybackReport[] = [];
  const playback: OrchestrationPlayback = {
    resolve: (reference) => resolved.has(playbackKey(reference)),
    play: async (reference, playOptions) => {
      const project = resolved.get(playbackKey(reference));
      if (project === undefined) throw new Error('The playback project is not available.');
      if (project.schemaVersion === 1) {
        await previewProject(project.project, {
          headed: options.headed,
          allowConsequentialActions: options.allowConsequentialActions,
          signal: playOptions.signal,
          onProgress: options.onMessage,
        });
        playbacks.push({ projectId: reference.id, schemaVersion: 1 });
        return;
      }
      const video = await exportRun(project.runDir, {
        outputPath: join(project.runDir, 'playback.mp4'),
        signal: playOptions.signal,
        cache: true,
        onProgress: options.onProgress,
      });
      playbacks.push({ projectId: reference.id, schemaVersion: 2, video });
    },
  };
  return { playback, playbacks };
}
