/**
 * Exported clip files inside run folders: listing, serving, safe cleanup and
 * optional automatic retention.
 *
 * A run directory is local data and may be untrusted. Only regular files
 * directly inside a real run folder whose names match `exportRun`'s clip
 * pattern count as clips. Links, folders, the run's main video and every other
 * artifact are never listed or removed. Automatic retention only removes
 * clips whose file name carries a valid export timestamp, so files it cannot
 * date stay for manual cleanup.
 */

import { lstatSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { ClipRetentionRule } from '../shared/clip-retention.js';
import type {
  ClipCleanupResponse,
  ExportedClipSummary,
  RunClipsResponse,
} from '../shared/types.js';

/** Output clip names produced by `exportRun`; one plain path segment. */
export const CLIP_FILE_PATTERN = /^clip-[A-Za-z0-9._-]+\.(mp4|webm|gif)$/;

/** `timestampId` in core writes UTC without a trailing Z; older fixtures may have one. */
const CLIP_TIMESTAMP_PATTERN =
  /^clip-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z?\.(?:mp4|webm|gif)$/;
const DAY_MS = 24 * 60 * 60 * 1_000;

interface RunClipEntry extends ExportedClipSummary {
  path: string;
}

/** Resolve a real run folder inside the runs root without following links. */
export function resolveRunDirectory(runsDir: string, id: string): string | null {
  try {
    const realRunsDir = realpathSync(runsDir);
    const entry = readdirSync(realRunsDir, { withFileTypes: true }).find(
      (candidate) =>
        candidate.name === id && candidate.isDirectory() && !candidate.isSymbolicLink(),
    );
    if (entry === undefined) return null;
    const realRunDir = realpathSync(join(realRunsDir, entry.name));
    if (relative(realRunsDir, realRunDir) !== entry.name) return null;
    return realRunDir;
  } catch {
    return null;
  }
}

/**
 * Resolve one clip entry inside a real run folder. Regular files only, no
 * links, and never the run's main video when it is supplied.
 */
function resolveClipEntry(
  realRunDir: string,
  name: string,
  mainVideo: string | null,
): RunClipEntry | null {
  if (!CLIP_FILE_PATTERN.test(name)) return null;
  const candidate = join(realRunDir, name);
  let realCandidate: string;
  let bytes: number;
  try {
    const linkStats = lstatSync(candidate);
    if (!linkStats.isFile() || linkStats.isSymbolicLink()) return null;
    realCandidate = realpathSync(candidate);
    if (relative(realRunDir, realCandidate) !== name) return null;
    const stats = statSync(realCandidate);
    if (!stats.isFile()) return null;
    bytes = stats.size;
  } catch {
    return null;
  }
  if (mainVideo !== null && realCandidate === mainVideo) return null;
  return { file: name, path: realCandidate, bytes };
}

function readClipEntries(
  runsDir: string,
  id: string,
  mainVideo: string | null,
): { realRunDir: string | null; clips: RunClipEntry[] } {
  const realRunDir = resolveRunDirectory(runsDir, id);
  if (realRunDir === null) return { realRunDir: null, clips: [] };
  let names: string[];
  try {
    names = readdirSync(realRunDir);
  } catch {
    return { realRunDir, clips: [] };
  }
  const clips: RunClipEntry[] = [];
  for (const name of names) {
    const entry = resolveClipEntry(realRunDir, name, mainVideo);
    if (entry !== null) clips.push(entry);
  }
  // Clip names start with an ISO timestamp: newest first.
  clips.sort((a, b) => b.file.localeCompare(a.file));
  return { realRunDir, clips };
}

/** Export time from a clip name, or null when the name has no valid timestamp. */
function clipExportedAtMs(name: string): number | null {
  const match = CLIP_TIMESTAMP_PATTERN.exec(name);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, millisecond] = match;
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined ||
    millisecond === undefined
  ) {
    return null;
  }
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}.${millisecond}Z`;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  // Reject dates that JavaScript normalizes (for example February 30).
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() + 1 !== Number(month) ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second) ||
    date.getUTCMilliseconds() !== Number(millisecond)
  ) {
    return null;
  }
  return time;
}

/** Resolve one served clip inside a run directory. */
export function resolveRunClip(runsDir: string, id: string, file: string): string | null {
  const realRunDir = resolveRunDirectory(runsDir, id);
  if (realRunDir === null) return null;
  return resolveClipEntry(realRunDir, file, null)?.path ?? null;
}

/** Exported clips of a run, newest first, without exposing filesystem paths. */
export function listRunClips(
  runsDir: string,
  id: string,
  mainVideo: string | null,
): RunClipsResponse {
  const { clips } = readClipEntries(runsDir, id, mainVideo);
  return {
    clips: clips.map(({ file, bytes }) => ({ file, bytes })),
    totalBytes: clips.reduce((sum, clip) => sum + clip.bytes, 0),
  };
}

/** Remove one already-selected set of clips with the shared safety checks. */
function removeClipEntries(
  realRunDir: string | null,
  clips: readonly RunClipEntry[],
  mainVideo: string | null,
): ClipCleanupResponse {
  let removed = 0;
  let bytes = 0;
  let failed = 0;
  const removedFiles: string[] = [];
  if (realRunDir !== null) {
    for (const clip of clips) {
      try {
        // Re-check just before removal so a link swapped in after the listing
        // is never followed out of the run directory.
        const current = resolveClipEntry(realRunDir, clip.file, mainVideo);
        if (current === null || current.path !== clip.path) {
          failed += 1;
          continue;
        }
        unlinkSync(current.path);
        removed += 1;
        bytes += clip.bytes;
        removedFiles.push(clip.file);
      } catch (error) {
        // Already gone: not a failure. Another error (for example a file held
        // open on Windows) leaves the file in place and is reported.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        failed += 1;
      }
    }
  }
  return { removed, bytes, failed, removedFiles };
}

/**
 * Remove exported clips from a run directory. The main video, the manifest
 * with its last-export record and every other artifact stay untouched.
 */
export function cleanupRunClips(
  runsDir: string,
  id: string,
  mainVideo: string | null,
): ClipCleanupResponse {
  const { realRunDir, clips } = readClipEntries(runsDir, id, mainVideo);
  return removeClipEntries(realRunDir, clips, mainVideo);
}

/**
 * Apply an automatic retention rule using the same safe removal path as
 * manual cleanup. Only clips with a valid export timestamp in their name are
 * considered; clips without one stay for manual cleanup. `nowMs` is
 * injectable so age decisions are deterministic in tests.
 */
export function pruneRunClips(
  runsDir: string,
  id: string,
  mainVideo: string | null,
  rule: ClipRetentionRule,
  nowMs: number = Date.now(),
): ClipCleanupResponse {
  const { realRunDir, clips } = readClipEntries(runsDir, id, mainVideo);
  const dated = clips.flatMap((clip) => {
    const exportedAtMs = clipExportedAtMs(clip.file);
    return exportedAtMs === null ? [] : [{ clip, exportedAtMs }];
  });
  let selected: RunClipEntry[];
  if (rule.mode === 'newest') {
    dated.sort(
      (left, right) =>
        right.exportedAtMs - left.exportedAtMs || right.clip.file.localeCompare(left.clip.file),
    );
    selected = dated.slice(rule.keep).map(({ clip }) => clip);
  } else {
    const cutoffMs = nowMs - rule.days * DAY_MS;
    // A clip exported exactly at the cutoff is not older than the rule allows.
    selected = dated.filter(({ exportedAtMs }) => exportedAtMs < cutoffMs).map(({ clip }) => clip);
  }
  return removeClipEntries(realRunDir, selected, mainVideo);
}
