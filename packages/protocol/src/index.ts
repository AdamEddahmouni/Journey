import { z } from 'zod';
import { desktopProjectSchema } from './desktop-project.js';
import { projectSchema } from './schema.js';

export * from './schema.js';
export * from './device.js';
export * from './brand-image.js';
export * from './naming.js';
export * from './desktop-project.js';
export * from './agent/index.js';
export * from './describe.js';
export * from './duration.js';
export * from './presentation.js';
export * from './json-schema.js';

/**
 * A project document as understood by current readers: v1 browser projects
 * (unchanged) or v2 desktop projects (ADR 0009). Older readers keep accepting
 * v1 and reject v2 with an explicit schema error.
 */
export const anyProjectSchema = z.union([projectSchema, desktopProjectSchema]);
export type AnyJourneyProject = z.infer<typeof anyProjectSchema>;

export function parseAnyProject(input: unknown): AnyJourneyProject {
  return anyProjectSchema.parse(input);
}

export function safeParseAnyProject(input: unknown): z.ZodSafeParseResult<AnyJourneyProject> {
  return anyProjectSchema.safeParse(input);
}
