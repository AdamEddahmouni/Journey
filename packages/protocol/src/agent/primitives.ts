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

/** ISO-8601 UTC timestamp. */
export const timestampSchema = z.iso.datetime();
