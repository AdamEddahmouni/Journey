/**
 * Deterministic project migration boundary.
 *
 * A migration answers "what is this document, and what does it become in the
 * current format?" It is pure and deterministic: the input is never mutated,
 * repeated calls return equal output, and any failure throws before producing
 * a partial document, so a caller can keep the source file untouched.
 *
 * Current state: browser v1 and desktop v2 are both current formats. Desktop
 * v2 is a separate kind, not a migration of browser v1 (ADR 0009), so both are
 * validated no-ops today (`changed: false`). When a browser or desktop version
 * 3 is introduced, its deterministic transformation belongs in this module,
 * before the final schema parse. Composition documents are a separate
 * experimental format and are rejected here.
 *
 * File-level contract for a Node caller (documented in
 * docs/usage/project-format.md):
 * 1. Read the source JSON; call `migrateProjectDocument(input, { dryRun: true })`
 *    first and show the plan to the user.
 * 2. Without `--dry-run`, call it again without `dryRun`; when `changed` is
 *    false nothing needs to be written.
 * 3. Before replacing, copy the source to a sibling `<file>.bak`.
 * 4. Write the serialized `document` to a temporary sibling file, then rename
 *    it over the source atomically. On any error, remove the temporary file and
 *    leave the source and its backup untouched.
 */

import {
  DESKTOP_PROJECT_VERSION,
  desktopProjectSchema,
  type DesktopProject,
} from './desktop-project.js';
import { inspectProjectDocument, type DocumentKind } from './documents.js';
import { SCHEMA_VERSION, projectSchema, type JourneyProject } from './schema.js';

export type ProjectMigrationErrorCode =
  'invalid-document' | 'unsupported-version' | 'not-a-project';

/** A migration could not proceed; the source document was not changed. */
export class ProjectMigrationError extends Error {
  override name = 'ProjectMigrationError';
  readonly code: ProjectMigrationErrorCode;

  constructor(code: ProjectMigrationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/**
 * The document is a real Journey-style document whose schema version this
 * reader does not support. The message names the supported versions so the
 * reader knows whether to upgrade Journey or use a different tool.
 */
export class UnsupportedProjectVersionError extends ProjectMigrationError {
  override name = 'UnsupportedProjectVersionError';
  readonly schemaVersion: number | null;
  readonly documentKind: DocumentKind;

  constructor(schemaVersion: number | null, documentKind: DocumentKind, message: string) {
    super('unsupported-version', message);
    this.schemaVersion = schemaVersion;
    this.documentKind = documentKind;
  }
}

export interface MigrateProjectOptions {
  /**
   * Ask for the migration plan without implying that a caller should write the
   * result. This function is pure either way; the flag is carried into the
   * result so a file-level wrapper can honour the dry run.
   */
  dryRun?: boolean | undefined;
}

export interface BrowserMigrationResult {
  kind: 'browser';
  format: 'journey-project-v1';
  fromVersion: number;
  toVersion: number;
  /** True when the version or format changed; false for a current-format no-op. */
  changed: boolean;
  dryRun: boolean;
  /** Fresh validated document; the input was not mutated. */
  document: JourneyProject;
  /** Ordered migration steps applied; empty for a current-format no-op. */
  steps: string[];
}

export interface DesktopMigrationResult {
  kind: 'desktop';
  format: 'journey-project-v2';
  fromVersion: number;
  toVersion: number;
  changed: boolean;
  dryRun: boolean;
  document: DesktopProject;
  steps: string[];
}

export type ProjectMigrationResult = BrowserMigrationResult | DesktopMigrationResult;

function formatIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string {
  return issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.map((segment) => String(segment)).join('.') || '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

/**
 * Classify, migrate and validate one untrusted project document.
 *
 * @throws ProjectMigrationError `not-a-project` for composition documents,
 * `unsupported-version` (as UnsupportedProjectVersionError) for an unknown or
 * future schema version, and `invalid-document` for malformed documents.
 */
export function migrateProjectDocument(
  input: unknown,
  options: MigrateProjectOptions = {},
): ProjectMigrationResult {
  const dryRun = options.dryRun === true;
  const inspection = inspectProjectDocument(input);

  if (inspection.kind === 'composition') {
    throw new ProjectMigrationError(
      'not-a-project',
      'Composition documents are a separate experimental format, not a Journey project. Use the composition reader; the project migrator does not convert them.',
    );
  }

  if (inspection.kind === 'unknown') {
    const reason = inspection.reason ?? 'Unrecognised Journey document.';
    const version = inspection.schemaVersion;
    if (version !== null && (version < 1 || version > DESKTOP_PROJECT_VERSION)) {
      throw new UnsupportedProjectVersionError(
        version,
        'unknown',
        `${reason} The original document was left unchanged. Upgrade Journey or export it with a tool that supports schemaVersion ${version}.`,
      );
    }
    throw new ProjectMigrationError('invalid-document', reason);
  }

  if (inspection.kind === 'browser') {
    const parsed = projectSchema.safeParse(input);
    if (!parsed.success) {
      throw new ProjectMigrationError(
        'invalid-document',
        `Invalid browser project (schemaVersion ${SCHEMA_VERSION}): ${formatIssues(parsed.error.issues)}`,
        { cause: parsed.error },
      );
    }
    return {
      kind: 'browser',
      format: 'journey-project-v1',
      fromVersion: SCHEMA_VERSION,
      toVersion: SCHEMA_VERSION,
      changed: false,
      dryRun,
      document: parsed.data,
      steps: [],
    };
  }

  const parsed = desktopProjectSchema.safeParse(input);
  if (!parsed.success) {
    throw new ProjectMigrationError(
      'invalid-document',
      `Invalid desktop project (schemaVersion ${DESKTOP_PROJECT_VERSION}): ${formatIssues(parsed.error.issues)}`,
      { cause: parsed.error },
    );
  }
  return {
    kind: 'desktop',
    format: 'journey-project-v2',
    fromVersion: DESKTOP_PROJECT_VERSION,
    toVersion: DESKTOP_PROJECT_VERSION,
    changed: false,
    dryRun,
    document: parsed.data,
    steps: [],
  };
}
