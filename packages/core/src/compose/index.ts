/**
 * Multi-clip composition prototype (ADR 0006) - isolated and experimental.
 *
 * A composition is an ordered list of clips over existing run directories plus
 * synthetic cards, with non-destructive trim ranges and half-open boundaries.
 * It renders through the same stage drawing as a normal export and streams raw
 * frames to FFmpeg in one pass, but it deliberately does not touch the released
 * project schema: a project with clips needs a schema-v2 decision, and this
 * module proves the media pipeline first. Nothing in the v0.3.0 release
 * depends on it.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import {
  createCanvas,
  loadImage,
  type Canvas,
  type Image,
  type SKRSContext2D,
} from '@napi-rs/canvas';
import { z } from 'zod';
import { drawStage, encoderSettings, THEMES, type ThemeName } from '../capture/compositor.js';
import { assertSafeFrameFileName } from '../capture/frames.js';
import { stageLayout } from '../capture/layout.js';
import {
  applyKeyframeMotion,
  clickRipples,
  DEFAULT_MOTION_PROFILE,
  planCamera,
  planCursor,
  type CameraKeyframe,
  type ClickRipple,
  type CursorPlan,
} from '../motion/index.js';
import type { CapturedFrame } from '../capture/index.js';
import type { Timeline } from '../timeline.js';

const clipIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, 'Clip ids use letters, digits, "-" and "_"');

const clipBase = {
  id: clipIdSchema,
  /** Trim on the source clock, half-open: [inMs, outMs). */
  inMs: z.number().int().min(0).max(3_600_000).optional(),
  outMs: z.number().int().min(1).max(3_600_000).optional(),
  /**
   * The transition that starts this clip. It overlaps the previous clip's
   * tail by its duration, so the composition is shorter than the sum.
   */
  transition: z
    .object({
      kind: z.enum(['cut', 'fade']).default('cut'),
      durationMs: z.number().int().min(0).max(5_000).default(0),
    })
    .optional(),
};

export const compositionClipSchema = z.discriminatedUnion('kind', [
  z.object({
    ...clipBase,
    kind: z.literal('run'),
    /** A Journey run directory, relative to the composition file or absolute. */
    runDir: z.string().min(1),
  }),
  z.object({
    ...clipBase,
    kind: z.literal('card'),
    card: z.object({
      title: z.string().min(1).max(120),
      subtitle: z.string().max(200).optional(),
      /** Defaults to 2.5 s. */
      durationMs: z.number().int().min(100).max(60_000).optional(),
    }),
  }),
]);

export type CompositionClip = z.infer<typeof compositionClipSchema>;

export const compositionSchema = z.object({
  /** The composition document is its own format, not a Journey project yet. */
  schemaVersion: z.literal(2),
  name: z.string().min(1).max(120),
  stage: z.object({
    width: z.number().int().min(320).max(7_680),
    height: z.number().int().min(240).max(4_320),
    fps: z.number().int().min(1).max(120),
  }),
  theme: z.enum(['light', 'dark']).default('dark'),
  clips: z.array(compositionClipSchema).min(1).max(50),
});

export type Composition = z.infer<typeof compositionSchema>;

/** Upper bound for a composition, matching the run timeline's own bound. */
export const MAX_COMPOSITION_MS = 60 * 60 * 1_000;

/** Parse untrusted input into a validated composition. */
export function parseComposition(input: unknown): Composition {
  const composition = compositionSchema.parse(input);
  assertClipRanges(composition);
  return composition;
}

/** A composition file is JSON; a v1 project is a different document. */
export function readComposition(path: string): Composition {
  return parseComposition(JSON.parse(readFileSync(path, 'utf8')));
}

export function writeComposition(composition: Composition, path: string): void {
  const checked = parseComposition(composition);
  writeFileSync(path, `${JSON.stringify(checked, null, 2)}\n`);
}

/**
 * Non-destructive edit operations. Each returns a new validated document and
 * leaves the input unchanged; a caller that duplicates or splits supplies the
 * new clip id so ids stay unique.
 */
export function duplicateClip(
  composition: Composition,
  clipId: string,
  newId: string,
): Composition {
  const index = composition.clips.findIndex((clip) => clip.id === clipId);
  if (index === -1) throw new Error(`No composition clip "${clipId}".`);
  const source = composition.clips[index]!;
  const copy = { ...source, id: newId } as CompositionClip;
  // The copy starts its own scene: it does not inherit the source's incoming
  // transition, which belongs to the source's position in the timeline.
  delete (copy as { transition?: unknown }).transition;
  const clips = [...composition.clips];
  clips.splice(index + 1, 0, copy);
  return parseComposition({ ...composition, clips });
}

export function removeClip(composition: Composition, clipId: string): Composition {
  const clips = composition.clips.filter((clip) => clip.id !== clipId);
  if (clips.length === composition.clips.length) {
    throw new Error(`No composition clip "${clipId}".`);
  }
  if (clips.length === 0) throw new Error('A composition needs at least one clip.');
  return parseComposition({ ...composition, clips });
}

/** Move a clip to a new index; the transitions travel with their clips. */
export function moveClip(composition: Composition, clipId: string, toIndex: number): Composition {
  const from = composition.clips.findIndex((clip) => clip.id === clipId);
  if (from === -1) throw new Error(`No composition clip "${clipId}".`);
  if (!Number.isFinite(toIndex)) throw new Error(`Invalid clip index ${toIndex}.`);
  const to = Math.max(0, Math.min(composition.clips.length - 1, Math.round(toIndex)));
  const clips = [...composition.clips];
  const [clip] = clips.splice(from, 1);
  clips.splice(to, 0, clip!);
  return parseComposition({ ...composition, clips });
}

/**
 * Split one recorded-run clip at a source time into two clips with a cut
 * between them. The total source range is preserved, so the composition's
 * length does not change. Cards are not split (they have no meaningful source
 * clock); the caller can duplicate them instead.
 */
export function splitClip(
  composition: Composition,
  clipId: string,
  atSourceMs: number,
  newId: string,
  baseDir = process.cwd(),
): Composition {
  const index = composition.clips.findIndex((clip) => clip.id === clipId);
  if (index === -1) throw new Error(`No composition clip "${clipId}".`);
  const clip = composition.clips[index]!;
  if (clip.kind !== 'run') throw new Error(`Clip "${clipId}" is a card and cannot be split.`);
  const resolved = resolveComposition(composition, baseDir).clips[index]!;
  const at = Math.round(atSourceMs);
  if (at <= resolved.sourceInMs || at >= resolved.sourceOutMs) {
    throw new Error(
      `Split point ${at} ms is outside clip "${clipId}" (${resolved.sourceInMs}-${resolved.sourceOutMs} ms).`,
    );
  }
  const first = { ...clip, outMs: at } as CompositionClip;
  const second = {
    ...clip,
    id: newId,
    inMs: at,
    transition: { kind: 'cut', durationMs: 0 },
  } as CompositionClip;
  const clips = [...composition.clips];
  clips.splice(index, 1, first, second);
  return parseComposition({ ...composition, clips });
}

/**
 * Content identity of a composition for caching: the validated document plus
 * the timeline and every source frame byte it references. Any change to a
 * trim, an order, a transition, a card or a source frame produces a new
 * fingerprint, so a cache keyed on it cannot return a stale render.
 */
export function compositionFingerprint(composition: Composition, baseDir = process.cwd()): string {
  const checked = parseComposition(composition);
  const hash = createHash('sha256');
  // Length-prefixed so concatenated fields cannot collide ("ab"+"c" vs "a"+"bc").
  const update = (value: string | Buffer): void => {
    const buffer = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
    hash.update(Buffer.from(`${buffer.length}:`));
    hash.update(buffer);
  };
  update(JSON.stringify(checked));
  for (const clip of checked.clips) {
    if (clip.kind !== 'run') continue;
    const runDir = resolve(baseDir, clip.runDir);
    const { frames } = readRunAssets(runDir);
    // Frame timing decides which source frame is shown, so it belongs to the
    // identity even when every file name and byte is unchanged.
    update(
      JSON.stringify(
        frames.map((frame) => ({
          file: frame.file,
          tMs: frame.tMs,
          presentedAtMs: frame.presentedAtMs ?? null,
        })),
      ),
    );
    update(readFileSync(join(runDir, 'timeline.json')));
    for (const frame of frames) {
      update(frame.file);
      update(readFileSync(join(runDir, 'frames', frame.file)));
    }
  }
  return hash.digest('hex');
}

/** Trim ranges must be ordered and clip ids unique. */
function assertClipRanges(composition: Composition): void {
  const ids = new Set<string>();
  for (const clip of composition.clips) {
    if (clip.inMs !== undefined && clip.outMs !== undefined && clip.outMs <= clip.inMs) {
      throw new Error(
        `Clip "${clip.id}": outMs (${clip.outMs}) must be greater than inMs (${clip.inMs}).`,
      );
    }
    if (ids.has(clip.id)) throw new Error(`Duplicate composition clip id "${clip.id}".`);
    ids.add(clip.id);
  }
}

interface RunAssets {
  frames: CapturedFrame[];
  timeline: Timeline;
  endMs: number;
}

/**
 * Read and validate a run's assets. A missing file is a named error with the
 * path, never a silently shorter composition.
 */
function readRunAssets(runDir: string): RunAssets {
  const framesPath = join(runDir, 'frames.json');
  const timelinePath = join(runDir, 'timeline.json');
  for (const path of [framesPath, timelinePath]) {
    if (!existsSync(path)) throw new Error(`Missing composition asset: ${path}`);
  }
  const rawFrames = JSON.parse(readFileSync(framesPath, 'utf8')) as Array<{
    file?: unknown;
    tMs?: unknown;
    presentedAtMs?: unknown;
  }>;
  if (!Array.isArray(rawFrames)) throw new Error(`frames.json is invalid in ${runDir}.`);
  const frames: CapturedFrame[] = rawFrames.map((frame) => {
    if (
      typeof frame.file !== 'string' ||
      !/^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*$/.test(frame.file) ||
      typeof frame.tMs !== 'number' ||
      !Number.isFinite(frame.tMs) ||
      frame.tMs < 0
    ) {
      throw new Error(
        'frames.json is invalid: every frame needs a plain file name and a timestamp.',
      );
    }
    if (!existsSync(join(runDir, 'frames', frame.file))) {
      throw new Error(`Missing composition asset: ${join(runDir, 'frames', frame.file)}`);
    }
    return frame as CapturedFrame;
  });
  const timeline = JSON.parse(readFileSync(timelinePath, 'utf8')) as Timeline;
  if (
    !timeline ||
    typeof timeline.endedAtMs !== 'number' ||
    timeline.endedAtMs < 0 ||
    !Array.isArray(timeline.events) ||
    !timeline.viewport
  ) {
    throw new Error(`timeline.json is invalid in ${runDir}.`);
  }
  const lastFrame = frames.reduce(
    (latest, frame) => Math.max(latest, frame.presentedAtMs ?? frame.tMs),
    0,
  );
  return { frames, timeline, endMs: Math.max(timeline.endedAtMs, lastFrame) };
}

/** One clip resolved against its source: trim, composition range and assets. */
export interface ResolvedClip {
  clip: CompositionClip;
  /** Half-open range on the composition clock. */
  startMs: number;
  endMs: number;
  /** Half-open range on the source clock. */
  sourceInMs: number;
  sourceOutMs: number;
  /** Absolute source directory, for run clips. */
  runDir?: string;
  run?: RunAssets;
}

/**
 * Place clips on the composition clock. A transition belongs to the clip that
 * starts it and overlaps the previous tail, so the total is
 * `sum(lengths) - sum(transitions)`.
 */
export function resolveComposition(
  composition: Composition,
  baseDir = process.cwd(),
): { clips: ResolvedClip[]; durationMs: number } {
  const resolved: ResolvedClip[] = [];
  let cursor = 0;
  composition.clips.forEach((clip, index) => {
    const sourceInMs = clip.inMs ?? 0;
    let sourceOutMs: number;
    let run: RunAssets | undefined;
    let runDir: string | undefined;
    if (clip.kind === 'run') {
      runDir = resolve(baseDir, clip.runDir);
      run = readRunAssets(runDir);
      sourceOutMs = clip.outMs ?? run.endMs;
      if (sourceOutMs > run.endMs + 1_000) {
        throw new Error(
          `Clip "${clip.id}": outMs (${sourceOutMs}) is beyond the source (${run.endMs} ms).`,
        );
      }
    } else {
      sourceOutMs = clip.outMs ?? sourceInMs + (clip.card.durationMs ?? 2_500);
    }
    if (sourceOutMs <= sourceInMs) {
      throw new Error(`Clip "${clip.id}" has an empty source range.`);
    }
    const previous = resolved[index - 1];
    const overlap =
      previous === undefined
        ? 0
        : Math.min(
            clip.transition?.durationMs ?? 0,
            previous.endMs - previous.startMs,
            sourceOutMs - sourceInMs,
          );
    const startMs = Math.max(0, cursor - overlap);
    const endMs = startMs + (sourceOutMs - sourceInMs);
    resolved.push({
      clip,
      startMs,
      endMs,
      sourceInMs,
      sourceOutMs,
      ...(runDir ? { runDir } : {}),
      ...(run ? { run } : {}),
    });
    cursor = endMs;
  });
  return { clips: resolved, durationMs: resolved.at(-1)?.endMs ?? 0 };
}

/** Which clip covers a composition time; the last clip owns its final instant. */
function clipAt(clips: ResolvedClip[], tMs: number): ResolvedClip | null {
  for (const clip of clips) {
    if (tMs >= clip.startMs && tMs < clip.endMs) return clip;
  }
  return clips.at(-1) ?? null;
}

function sourceFrameAt(frames: CapturedFrame[], tMs: number): CapturedFrame | null {
  let found: CapturedFrame | null = null;
  for (const frame of frames) {
    if ((frame.presentedAtMs ?? frame.tMs) <= tMs) found = frame;
    else break;
  }
  return found;
}

interface ClipPlans {
  camera: CameraKeyframe[];
  cursor: CursorPlan;
  ripples: ClickRipple[];
}

export interface CompositionExportOptions {
  outputPath: string;
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

export interface CompositionExportResult {
  outputPath: string;
  durationMs: number;
  frames: number;
}

/**
 * Render the composition to one MP4. Deterministic: the same document and the
 * same source frames produce the same output (no wall clock enters the input).
 * Only MP4 is qualified for the prototype.
 */
export async function exportComposition(
  compositionInput: Composition,
  options: CompositionExportOptions,
): Promise<CompositionExportResult> {
  const composition = parseComposition(compositionInput);
  const { clips, durationMs } = resolveComposition(composition);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error('The composition has no duration.');
  }
  // Same bound as a run timeline: a document is untrusted input and must not
  // be able to schedule an effectively unbounded render.
  if (durationMs > MAX_COMPOSITION_MS) {
    throw new Error(
      `The composition is ${(durationMs / 60_000).toFixed(1)} minutes long; the limit is ${MAX_COMPOSITION_MS / 60_000} minutes.`,
    );
  }
  if (!composition.stage.width || !composition.stage.height) {
    throw new Error('The composition stage is invalid.');
  }
  const { width, height, fps } = composition.stage;
  const frameMs = 1_000 / fps;
  const totalFrames = Math.max(1, Math.ceil(durationMs / frameMs));
  const theme = THEMES[composition.theme as ThemeName];

  // One motion plan per run clip, computed once from its own timeline: each
  // recording keeps its own camera direction instead of inventing a global one.
  const plans = new Map<string, ClipPlans>();
  for (const clip of clips) {
    if (!clip.run) continue;
    const { timeline } = clip.run;
    const planned = applyKeyframeMotion(
      timeline.events,
      planCamera(timeline.events, timeline.viewport, DEFAULT_MOTION_PROFILE),
      planCursor(timeline.events, timeline.viewport, DEFAULT_MOTION_PROFILE),
      timeline.viewport,
      DEFAULT_MOTION_PROFILE,
    );
    plans.set(clip.clip.id, {
      camera: planned.camera,
      cursor: planned.cursor,
      ripples: clickRipples(timeline.events),
    });
  }

  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  // Two reusable scratch canvases blend a fade without letting one clip's
  // opaque backdrop cover the other; allocating one per clip would grow with
  // the document.
  let scratchBefore: Canvas | null = null;
  let scratchAfter: Canvas | null = null;
  const scratch = (which: 'before' | 'after'): Canvas => {
    if (which === 'before') {
      scratchBefore ??= createCanvas(width, height);
      return scratchBefore;
    }
    scratchAfter ??= createCanvas(width, height);
    return scratchAfter;
  };
  // At most one decoded source frame per clip: a long composition must not
  // hold every frame of every source in memory.
  const decoded = new Map<string, { file: string; image: Image }>();

  const imageFor = async (clip: ResolvedClip, sourceMs: number): Promise<Image | null> => {
    if (!clip.run || !clip.runDir) return null;
    const frame = sourceFrameAt(clip.run.frames, sourceMs);
    if (!frame) return null;
    const current = decoded.get(clip.clip.id);
    if (current && current.file === frame.file) return current.image;
    const framesDir = resolve(clip.runDir, 'frames');
    const framePath = resolve(framesDir, assertSafeFrameFileName(frame.file));
    if (framePath === framesDir || !framePath.startsWith(framesDir + sep)) {
      throw new Error(`Unsafe frame file name: ${JSON.stringify(frame.file)}`);
    }
    const realFramesDir = realpathSync(framesDir);
    const realFramePath = realpathSync(framePath);
    if (realFramePath === realFramesDir || !realFramePath.startsWith(realFramesDir + sep)) {
      throw new Error(`Frame file escapes the frames directory: ${JSON.stringify(frame.file)}`);
    }
    const image = await loadImage(readFileSync(framePath));
    decoded.set(clip.clip.id, { file: frame.file, image });
    return image;
  };

  const renderClip = (clip: ResolvedClip, tMs: number, into: Canvas, image: Image | null): void => {
    const ctx = into.getContext('2d');
    if (!clip.run) {
      drawCard(ctx, width, height, theme, clip.clip.kind === 'card' ? clip.clip.card : undefined);
      return;
    }
    const plansForClip = plans.get(clip.clip.id)!;
    drawStage(ctx, {
      image,
      layout: stageLayout({ width, height }, clip.run.timeline.viewport),
      viewport: clip.run.timeline.viewport,
      tMs: clip.sourceInMs + (tMs - clip.startMs),
      theme,
      caption: captionHost(clip.run.timeline),
      profile: DEFAULT_MOTION_PROFILE,
      cameraKeyframes: plansForClip.camera,
      cursorPlan: plansForClip.cursor,
      ripples: plansForClip.ripples,
    });
  };

  const partialPath = `${options.outputPath}.part.mp4`;
  const ffmpeg = spawn('ffmpeg', [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'rawvideo',
    '-pixel_format',
    'rgba',
    '-video_size',
    `${width}x${height}`,
    '-framerate',
    String(fps),
    '-i',
    '-',
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    encoderSettings('mp4').preset ?? 'medium',
    '-crf',
    String(encoderSettings('mp4').crf),
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    partialPath,
  ]);
  const stderr: string[] = [];
  ffmpeg.stderr.on('data', (chunk: Buffer) => {
    stderr.push(chunk.toString());
    if (stderr.length > 100) stderr.shift();
  });
  ffmpeg.stdin.on('error', () => {});
  const finished = new Promise<void>((resolvePromise, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code) =>
      code === 0
        ? resolvePromise()
        : reject(new Error(`FFmpeg exited with code ${code}: ${stderr.join('').slice(-2_000)}`)),
    );
  });
  const write = (buffer: Buffer): Promise<void> =>
    new Promise((resolveWrite, reject) =>
      ffmpeg.stdin.write(buffer, (error?: Error | null) =>
        error ? reject(error) : resolveWrite(),
      ),
    );

  try {
    for (let index = 0; index < totalFrames; index += 1) {
      if (options.signal?.aborted) throw new Error('Composition export cancelled.');
      const t = index * frameMs;
      const primary = clipAt(clips, t);
      if (!primary) continue;
      const primaryImage = await imageFor(primary, primary.sourceInMs + (t - primary.startMs));
      const next = clips.find((candidate) => candidate.startMs > primary.startMs);
      // Only the primary and the fading-in clip can be needed again: drop every
      // other decoded image so memory does not grow with the document.
      for (const id of decoded.keys()) {
        if (id !== primary.clip.id && id !== next?.clip.id) decoded.delete(id);
      }
      const fading =
        next !== undefined &&
        next.clip.transition?.kind === 'fade' &&
        t >= next.startMs &&
        t < primary.endMs;
      if (fading && next) {
        const progress = (t - next.startMs) / Math.max(1, primary.endMs - next.startMs);
        const before = scratch('before');
        const after = scratch('after');
        renderClip(primary, Math.min(t, primary.endMs - 1), before, primaryImage);
        renderClip(next, t, after, await imageFor(next, next.sourceInMs + (t - next.startMs)));
        context.globalAlpha = 1;
        context.drawImage(before, 0, 0);
        context.globalAlpha = Math.min(1, Math.max(0, progress));
        context.drawImage(after, 0, 0);
        context.globalAlpha = 1;
      } else {
        renderClip(primary, Math.min(t, primary.endMs - 1), canvas, primaryImage);
      }
      await write(canvas.data());
      if (index % 15 === 0) options.onProgress?.(index / totalFrames);
    }
    ffmpeg.stdin.end();
    await finished;
  } catch (error) {
    // A failed source read must reject promptly: close stdin and force-kill an
    // FFmpeg process that can otherwise wait on the open pipe after SIGTERM.
    ffmpeg.stdin.destroy();
    ffmpeg.kill('SIGKILL');
    await finished.catch(() => {});
    try {
      if (existsSync(partialPath)) unlinkSync(partialPath);
    } catch {
      // Best effort.
    }
    throw error;
  }
  if (!existsSync(partialPath) || statSync(partialPath).size === 0) {
    throw new Error('FFmpeg reported success but wrote no composition.');
  }
  renameSync(partialPath, options.outputPath);
  options.onProgress?.(1);
  return {
    outputPath: options.outputPath,
    durationMs: (totalFrames * 1_000) / fps,
    frames: totalFrames,
  };
}

function captionHost(timeline: Timeline): string {
  const navigate = timeline.events.find((event) => event.type === 'navigate');
  if (navigate && navigate.type === 'navigate') {
    try {
      return new URL(navigate.url).host;
    } catch {
      // Fall through.
    }
  }
  return 'localhost';
}

/** A synthetic card: the same stage backdrop and type scale as an overlay. */
function drawCard(
  ctx: SKRSContext2D,
  width: number,
  height: number,
  theme: (typeof THEMES)[ThemeName],
  card: { title: string; subtitle?: string | undefined } | undefined,
): void {
  const background = ctx.createLinearGradient(0, 0, 0, height);
  background.addColorStop(0, theme.bgTop);
  background.addColorStop(1, theme.bgBottom);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  if (!card) return;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = theme.dark ? '#f8fafc' : '#0f172a';
  ctx.font = `600 ${Math.round(height * 0.06)}px system-ui, sans-serif`;
  ctx.fillText(
    card.title,
    width / 2,
    height / 2 - (card.subtitle ? height * 0.04 : 0),
    width * 0.8,
  );
  if (card.subtitle) {
    ctx.fillStyle = theme.caption;
    ctx.font = `400 ${Math.round(height * 0.032)}px system-ui, sans-serif`;
    ctx.fillText(card.subtitle, width / 2, height / 2 + height * 0.055, width * 0.8);
  }
  ctx.fillStyle = theme.accent;
  ctx.fillRect(width / 2 - 24, height / 2 + (card.subtitle ? height * 0.11 : height * 0.06), 48, 3);
}
