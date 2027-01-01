import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseTerminalProfile, type TerminalProfile } from '@journey/core';
import { safeParseOrchestration, type OrchestrationDocument } from '@journey/protocol';
import { CliUsageError } from '../ci.js';
import { formatDocumentIssues, printableLine } from '../cli-helpers.js';

/**
 * Read one JSON file. The parser message is replaced because it can quote the
 * file contents, which may hold private values.
 */
export function readJsonFile(path: string, label: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new CliUsageError(`${label} ${path} could not be read.`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new CliUsageError(`${label} ${path} is not valid JSON.`);
  }
}

/**
 * Load private local terminal profiles, keyed by their `id`. The shared core
 * parser checks types, env names, secret names and NUL bytes before any step
 * starts, so a bad profile is a validation error and never reaches launch.
 */
export function loadTerminalProfiles(files: readonly string[]): Map<string, TerminalProfile> {
  const profiles = new Map<string, TerminalProfile>();
  for (const file of files) {
    const path = resolve(file);
    if (!existsSync(path)) {
      throw new CliUsageError(`Terminal profile file not found: ${path}.`);
    }
    const parsed = parseTerminalProfile(readJsonFile(path, 'Terminal profile'), {
      requireLaunch: true,
    });
    if (!parsed.ok) {
      throw new CliUsageError(`Terminal profile ${path} ${parsed.issue}.`);
    }
    const profile = parsed.profile;
    if (profiles.has(profile.id)) {
      throw new CliUsageError(
        `Duplicate terminal profile id "${printableLine(profile.id.slice(0, 60))}".`,
      );
    }
    profiles.set(profile.id, profile);
  }
  return profiles;
}

/** Parse and validate an orchestration document; playback references are resolved separately. */
export function loadOrchestrationDocument(file: string): OrchestrationDocument {
  const path = resolve(file);
  if (!existsSync(path)) {
    throw new CliUsageError(`Orchestration document not found: ${path}.`);
  }
  const parsed = safeParseOrchestration(readJsonFile(path, 'Orchestration document'));
  if (!parsed.success) {
    const issues = formatDocumentIssues(parsed.error.issues);
    throw new CliUsageError(`Invalid orchestration document: ${issues}. File: ${path}.`);
  }
  return parsed.data;
}
