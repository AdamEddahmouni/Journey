import { z } from 'zod';
import { desktopProjectSchema } from './desktop-project.js';
import { projectSchema } from './schema.js';

export type ProjectSchemaVersion = 1 | 2;

/**
 * JSON Schema (draft 2020-12) for a Journey project document, generated from
 * the same Zod schema the readers validate with so editors cannot drift from
 * the runtime contract.
 *
 * The JSON Schema covers structure and field bounds. Semantic rules that need
 * cross-field checks (unique step ids, reachable navigation targets, motion
 * keyframe ordering and so on) are reported by `journey validate`.
 */
export function projectJsonSchema(version: ProjectSchemaVersion = 1): Record<string, unknown> {
  const source = version === 2 ? desktopProjectSchema : projectSchema;
  const schema = z.toJSONSchema(source, { target: 'draft-2020-12' }) as Record<string, unknown>;
  return {
    ...schema,
    title:
      version === 2
        ? 'Journey desktop project (schemaVersion 2)'
        : 'Journey project (schemaVersion 1)',
    description: `Structural schema for Journey project documents. Run "journey validate" for semantic checks.`,
  };
}

/** Deterministic JSON document for a project schema, ending in a newline. */
export function serializeProjectJsonSchema(version: ProjectSchemaVersion = 1): string {
  return `${JSON.stringify(projectJsonSchema(version), null, 2)}\n`;
}
