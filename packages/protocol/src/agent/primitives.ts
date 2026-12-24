import { z } from 'zod';

/** An id shared by every agent action and journal entry. */
export const agentIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, 'IDs may only contain letters, digits, "-" and "_"');

/**
 * A pixel point on the physical virtual desktop. Negative coordinates are
 * valid when a monitor sits left of or above the primary one.
 */
export const pointSchema = z.object({
  x: z.number().int().min(-32_768).max(32_767),
  y: z.number().int().min(-32_768).max(32_767),
});

/**
 * How a desktop application is named: an executable or bundle identity such
 * as "notepad.exe" or "com.apple.TextEdit", never a filesystem path.
 */
export const appIdentitySchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !/[\\/]/.test(value), 'Use an application identity, not a path');

/**
 * How a UI element is addressed: the application and optional window it lives
 * in, plus its accessibility role and name. The semantic identity is the role
 * and normalized name within that app/window; `automationId` is only a
 * tie-breaker, never the sole identity, so `name` is always required.
 */
export const elementQuerySchema = z.object({
  app: appIdentitySchema,
  windowTitleMatch: z.string().min(1).max(200).optional(),
  role: z.string().min(1).max(60).optional(),
  name: z.string().min(1).max(200),
  automationId: z.string().min(1).max(200).optional(),
});

export type ElementQuery = z.infer<typeof elementQuerySchema>;

/** ISO-8601 UTC timestamp. */
export const timestampSchema = z.iso.datetime();
