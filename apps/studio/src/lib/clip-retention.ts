/**
 * Browser-local automatic clip retention preference.
 *
 * The choice is validated before use, like other stored Studio data. The
 * server owns the actual deletion policy; this module only saves the chosen
 * rule so it can be applied when a run preview loads or a clip is exported.
 */
import {
  DEFAULT_CLIP_RETENTION,
  parseClipRetentionSetting,
  type ClipRetentionSetting,
} from '@shared/clip-retention';

export const CLIP_RETENTION_STORAGE_KEY = 'journey.clipRetention.v1';
export { DEFAULT_CLIP_RETENTION };
export const parseClipRetention = parseClipRetentionSetting;
export type { ClipRetentionSetting };

export interface ClipRetentionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readClipRetention(storage: ClipRetentionStorage | null): ClipRetentionSetting {
  if (!storage) return DEFAULT_CLIP_RETENTION;
  try {
    const raw = storage.getItem(CLIP_RETENTION_STORAGE_KEY);
    if (!raw) return DEFAULT_CLIP_RETENTION;
    return parseClipRetentionSetting(JSON.parse(raw) as unknown);
  } catch {
    return DEFAULT_CLIP_RETENTION;
  }
}

export function writeClipRetention(
  storage: ClipRetentionStorage | null,
  setting: ClipRetentionSetting,
): void {
  try {
    storage?.setItem(CLIP_RETENTION_STORAGE_KEY, JSON.stringify(setting));
  } catch {
    // Quota or privacy-mode failures are non-fatal: the rule still applies in this session.
  }
}
