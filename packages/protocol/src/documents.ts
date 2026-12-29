/**
 * Document classification across the JSON documents Journey reads.
 *
 * Three formats exist, and two of them share the number 2:
 *
 * - browser project v1: `schemaVersion: 1`, no `kind` field;
 * - desktop project v2: `schemaVersion: 2`, `kind: "desktop"`;
 * - composition document v2: `schemaVersion: 2`, a `clips` array and no `kind` (ADR 0006,
 *   experimental and separate from the Journey project format).
 *
 * Type discrimination happens BEFORE any version migration: a reader must know which
 * kind of document it has before it decides whether a version is old, current or
 * unsupported. This module is deliberately pure and browser-safe (no Node imports).
 */

import { DESKTOP_PROJECT_VERSION } from './desktop-project.js';
import { SCHEMA_VERSION } from './schema.js';

/** Schema version of the separate experimental composition document. */
export const COMPOSITION_DOCUMENT_VERSION = 2;

export const DOCUMENT_KINDS = ['browser', 'desktop', 'composition', 'unknown'] as const;

export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_FORMATS = [
  'journey-project-v1',
  'journey-project-v2',
  'journey-composition-v2',
  'unknown',
] as const;

export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];

export interface DocumentInspection {
  /** Which document family the input looks like; `unknown` when it cannot be told. */
  kind: DocumentKind;
  /** Stable format identifier for logs, reports and migration code. */
  format: DocumentFormat;
  /** Integer `schemaVersion` when one was present and finite; otherwise null. */
  schemaVersion: number | null;
  /** True when a current Journey reader recognises and handles this format. */
  supported: boolean;
  /** True only for Journey projects (browser v1 or desktop v2), never compositions. */
  project: boolean;
  /** Why the input was not recognised; null for a recognised format. */
  reason: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'missing';
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function unknownDocument(reason: string, schemaVersion: number | null = null): DocumentInspection {
  return {
    kind: 'unknown',
    format: 'unknown',
    schemaVersion,
    supported: false,
    project: false,
    reason,
  };
}

/**
 * Inspect an untrusted JSON value and report which Journey document it is.
 *
 * This is a structural classification, not validation: a recognised document can
 * still fail its schema. It never throws and never migrates. Use it before
 * parsing, routing or migrating a document so an unknown version or a foreign
 * document produces a clear refusal instead of a confusing schema error.
 */
export function inspectProjectDocument(input: unknown): DocumentInspection {
  if (!isRecord(input)) {
    return unknownDocument('A Journey document must be a JSON object.');
  }

  const rawVersion = input.schemaVersion;
  if (
    typeof rawVersion !== 'number' ||
    !Number.isFinite(rawVersion) ||
    !Number.isInteger(rawVersion)
  ) {
    const found = typeof rawVersion === 'number' ? String(rawVersion) : describeValue(rawVersion);
    return unknownDocument(`schemaVersion must be a finite integer; found ${found}.`);
  }

  const kind = input.kind;
  const hasClips = Array.isArray(input.clips);

  if (rawVersion === SCHEMA_VERSION) {
    if (kind !== undefined) {
      return unknownDocument(
        `schemaVersion ${SCHEMA_VERSION} is the browser project format and has no "kind" field; found ${describeValue(kind)}.`,
        rawVersion,
      );
    }
    if (hasClips) {
      return unknownDocument(
        `schemaVersion ${SCHEMA_VERSION} is the browser project format, not a composition document; "clips" requires schemaVersion ${COMPOSITION_DOCUMENT_VERSION} without a "kind" field.`,
        rawVersion,
      );
    }
    return {
      kind: 'browser',
      format: 'journey-project-v1',
      schemaVersion: rawVersion,
      supported: true,
      project: true,
      reason: null,
    };
  }

  if (rawVersion === DESKTOP_PROJECT_VERSION) {
    if (kind === 'desktop') {
      if (hasClips) {
        return unknownDocument(
          'Conflicting document markers: schemaVersion 2 has both "kind": "desktop" (desktop project) and "clips" (composition document).',
          rawVersion,
        );
      }
      return {
        kind: 'desktop',
        format: 'journey-project-v2',
        schemaVersion: rawVersion,
        supported: true,
        project: true,
        reason: null,
      };
    }
    if (kind !== undefined) {
      return unknownDocument(
        `schemaVersion ${DESKTOP_PROJECT_VERSION} recognises kind "desktop" only; found ${describeValue(kind)}.`,
        rawVersion,
      );
    }
    if (hasClips) {
      const hasProjectFields = 'steps' in input || 'target' in input || 'presentation' in input;
      if (hasProjectFields) {
        return unknownDocument(
          'Conflicting document markers: schemaVersion 2 has composition "clips" and project fields ("steps", "target" or "presentation").',
          rawVersion,
        );
      }
      return {
        kind: 'composition',
        format: 'journey-composition-v2',
        schemaVersion: rawVersion,
        supported: true,
        project: false,
        reason: null,
      };
    }
    return unknownDocument(
      'schemaVersion 2 requires kind "desktop" for a desktop project, or a "clips" array for a composition document.',
      rawVersion,
    );
  }

  return unknownDocument(
    `Unsupported schemaVersion ${rawVersion}. Supported formats: browser projects (schemaVersion ${SCHEMA_VERSION}), desktop projects (schemaVersion ${DESKTOP_PROJECT_VERSION}, kind "desktop") and composition documents (schemaVersion ${COMPOSITION_DOCUMENT_VERSION}, clips).`,
    rawVersion,
  );
}

/** The classified document kind, without throwing. */
export function classifyProjectDocument(input: unknown): DocumentKind {
  return inspectProjectDocument(input).kind;
}

/** True only when the input is classified as a Journey project (browser v1 or desktop v2). */
export function isJourneyProjectDocument(input: unknown): boolean {
  return inspectProjectDocument(input).project;
}
