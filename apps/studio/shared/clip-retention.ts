/**
 * Shared clip retention shape, bounds and validation used by the Studio
 * server, browser storage and UI. The stored preference keeps both numbers so
 * switching modes does not lose the user's chosen values.
 */
import { z } from 'zod';

/** Upper bounds for an automatic clip retention rule. */
export const CLIP_RETENTION_MAX_NEWEST = 100;
export const CLIP_RETENTION_MAX_DAYS = 365;
export const DEFAULT_KEEP_NEWEST = 3;
export const DEFAULT_KEEP_DAYS = 7;

export type ClipRetentionMode = 'off' | 'newest' | 'days';

/** Saved browser preference: mode plus the remembered value for each mode. */
export interface ClipRetentionSetting {
  mode: ClipRetentionMode;
  keep: number;
  days: number;
}

/** Optional active rule sent to the server for one run directory. */
export type ClipRetentionRule = { mode: 'newest'; keep: number } | { mode: 'days'; days: number };

const keepSchema = z.number().int().min(1).max(CLIP_RETENTION_MAX_NEWEST);
const daysSchema = z.number().int().min(1).max(CLIP_RETENTION_MAX_DAYS);

/** Rule accepted by `POST /api/runs/:id/clips/retention`. */
export const clipRetentionRuleSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('newest'), keep: keepSchema }),
  z.object({ mode: z.literal('days'), days: daysSchema }),
]);

/** Bounded browser preference. */
export const clipRetentionSettingSchema = z.object({
  mode: z.enum(['off', 'newest', 'days']),
  keep: keepSchema,
  days: daysSchema,
});

export const DEFAULT_CLIP_RETENTION: ClipRetentionSetting = {
  mode: 'off',
  keep: DEFAULT_KEEP_NEWEST,
  days: DEFAULT_KEEP_DAYS,
};

/** Validate stored or user input; invalid values disable automatic retention. */
export function parseClipRetentionSetting(value: unknown): ClipRetentionSetting {
  const parsed = clipRetentionSettingSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_CLIP_RETENTION;
}

/** Active rule for a setting, or null when automatic retention is off. */
export function clipRetentionRule(setting: ClipRetentionSetting): ClipRetentionRule | null {
  if (setting.mode === 'off') return null;
  return setting.mode === 'newest'
    ? { mode: 'newest', keep: setting.keep }
    : { mode: 'days', days: setting.days };
}
