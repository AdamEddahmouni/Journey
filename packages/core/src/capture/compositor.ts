/**
 * Compositor - turns captured frames plus the interaction timeline into the
 * final cinematic video.
 *
 * Every output frame is rendered on a canvas: the captured page frame is
 * drawn with the planned camera transform, then the eased cursor, click
 * ripples and target highlights are overlaid. Raw RGBA frames stream into
 * FFmpeg, which encodes the H.264 MP4.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { createCanvas, loadImage, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import {
  elementOpacity,
  resolvePresentationElements,
  validateBrandLogoImage,
  type Brand,
  type PresentationElement,
  type ResolvedPresentationElement,
  type SceneTransition,
} from '@journey/protocol';
import {
  applyKeyframeMotion,
  cameraAt,
  clamp,
  clickRipples,
  cursorAt,
  DEFAULT_MOTION_PROFILE,
  planCamera,
  planCursor,
  type CameraKeyframe,
  type CameraState,
  type ClickRipple,
  type CursorPlan,
  type MotionProfile,
  type Point,
} from '../motion/index.js';
import type { Box, Timeline, ViewportSize } from '../timeline.js';
import { elapsedMs } from '../timings.js';
import type { CapturedFrame } from './index.js';
import {
  applicationFrames,
  assertSafeFrameFileName,
  framePresentationMs,
  MAX_FRAME_TIME_MS,
  orderFramesForComposition,
  sourceFrameAt,
} from './frames.js';
import {
  assertSupportedStage,
  REFERENCE_STAGE,
  stageLayout,
  type StageLayout,
  type StageSize,
} from './layout.js';
import {
  activeSceneTransition,
  resolveSceneTransition,
  sceneTransitionWindows,
  type VisualSceneTransitionKind,
} from './transitions.js';

export type ThemeName = 'light' | 'dark';

/** Supported local export containers. MP4 is the primary qualified format. */
export const VIDEO_FORMATS = ['mp4', 'webm', 'gif'] as const;
export type VideoFormat = (typeof VIDEO_FORMATS)[number];

/** Infer the format from a file extension, or null when it is unrecognized. */
export function videoFormatFromPath(path: string): VideoFormat | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.mp4')) return 'mp4';
  if (lower.endsWith('.webm')) return 'webm';
  if (lower.endsWith('.gif')) return 'gif';
  return null;
}

/**
 * GIF is a limited presentation format: a 30 fps 1080p GIF is enormous and
 * plays poorly. These are technical bounds for a useful file, not a claim
 * that GIF equals video quality.
 */
/**
 * Technical bounds for GIF. The one-pass palette encodes every frame branch in
 * memory before it can emit anything, so duration - not just resolution - has
 * to be bounded: measured peak FFmpeg RSS is roughly 3.7 MB per 720p frame.
 * 30 s at 20 fps is about 2.2 GB worst case. Longer demonstrations belong in
 * MP4 or WebM.
 */
export const GIF_LIMITS = {
  maxWidth: 1_280,
  maxHeight: 720,
  maxFps: 20,
  maxDurationMs: 30_000,
} as const;

/**
 * Raw frame volume above which a GIF export switches to the two-pass palette.
 * The one-pass filter graph buffers every frame in FFmpeg until the palette is
 * known (~4 bytes per pixel per frame); the two-pass path re-renders the clip
 * instead of holding it. 512 MiB is the documented memory-conscious bound: a
 * 720p GIF reaches it after roughly 7 seconds at 20 fps.
 */
export const GIF_TWO_PASS_THRESHOLD_BYTES = 512 * 1024 * 1024;

/**
 * Which GIF palette path a export uses. `auto` bounds memory: the one-pass
 * filter graph buffers every raw frame, so above the threshold the two-pass
 * path is chosen. The encoded output is identical either way (measured on a
 * real 10.8 s recording); only cost differs, so this is a resource decision,
 * never a quality one.
 */
export function gifPaletteStrategy(
  rawBytes: number,
  mode: 'auto' | 'single-pass' | 'two-pass' = 'auto',
): 'single-pass' | 'two-pass' {
  if (mode !== 'auto') return mode;
  return rawBytes > GIF_TWO_PASS_THRESHOLD_BYTES ? 'two-pass' : 'single-pass';
}

/** Encoding effort: draft is for iteration, high for the final output. */
export type ExportQuality = 'draft' | 'balanced' | 'high';

export const EXPORT_QUALITIES: readonly ExportQuality[] = ['draft', 'balanced', 'high'];

/**
 * The encoder settings for a format and quality. `balanced` is exactly the
 * v0.2.0 default, so an export without a quality option is unchanged.
 */
export function encoderSettings(
  format: VideoFormat,
  quality: ExportQuality = 'balanced',
): { preset?: string; crf: number } {
  if (format === 'webm') {
    // VP9: lower crf is better; draft trades detail for speed.
    return { crf: quality === 'draft' ? 38 : quality === 'high' ? 26 : 32 };
  }
  // H.264 (MP4) and GIF's per-frame palette source both use the x264 scale.
  return {
    preset: quality === 'draft' ? 'veryfast' : quality === 'high' ? 'slow' : 'medium',
    crf: quality === 'draft' ? 26 : quality === 'high' ? 16 : 18,
  };
}

function encoderArgs(format: VideoFormat, quality: ExportQuality = 'balanced'): string[] {
  const settings = encoderSettings(format, quality);
  switch (format) {
    case 'webm':
      return [
        '-an',
        '-c:v',
        'libvpx-vp9',
        '-b:v',
        '0',
        '-crf',
        String(settings.crf),
        '-row-mt',
        '1',
        '-cpu-used',
        quality === 'draft' ? '5' : quality === 'high' ? '1' : '2',
        '-pix_fmt',
        'yuv420p',
      ];
    case 'gif':
      return [
        '-an',
        '-vf',
        'split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3',
        '-loop',
        '0',
      ];
    case 'mp4':
      return [
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        settings.preset ?? 'medium',
        '-crf',
        String(settings.crf),
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
      ];
  }
}

/** Stage appearance options, mirroring the protocol's optional presentation fields. */
export interface StageAppearance {
  background?: 'theme' | 'dark' | 'light' | 'grid' | undefined;
  radius?: number | undefined;
  cursor?: 'arrow' | 'dot' | undefined;
}

/** Validate an optional clip span against the full composition length. */
function resolveCompositionClip(
  clip: { startMs: number; endMs: number } | undefined,
  durationMs: number,
): { startMs: number; endMs: number } | null {
  if (!clip) return null;
  if (!Number.isFinite(clip.startMs) || !Number.isFinite(clip.endMs)) {
    throw new Error('Clip range must use finite times.');
  }
  if (clip.startMs < 0 || clip.endMs <= clip.startMs) {
    throw new Error('Clip range must have a non-negative start and a later end.');
  }
  if (clip.startMs >= durationMs) {
    throw new Error(
      `Clip start ${Math.round(clip.startMs)} ms is outside the composition (${durationMs} ms).`,
    );
  }
  return { startMs: clip.startMs, endMs: Math.min(clip.endMs, durationMs) };
}

export interface ComposeOptions {
  runDir: string;
  frames: CapturedFrame[];
  timeline: Timeline;
  outputPath: string;
  /** Container to encode. Defaults to the output path's extension, then MP4. */
  format?: VideoFormat;
  /** Encoding effort. Defaults to `balanced`, the previous behavior. */
  quality?: ExportQuality;
  /**
   * GIF palette strategy. `auto` (default) uses the bounded two-pass path when
   * the raw frame volume exceeds {@link GIF_TWO_PASS_THRESHOLD_BYTES} and the
   * one-pass filter graph otherwise.
   */
  gifPalette?: 'auto' | 'single-pass' | 'two-pass' | undefined;
  theme?: ThemeName;
  fps?: number;
  /** Output canvas size; the application viewport is independent of it. */
  stage?: StageSize;
  /** Optional stage and cursor appearance; absent fields keep the default look. */
  appearance?: StageAppearance | undefined;
  /** Structured overlays (title cards, chapters, captions, callouts...). */
  elements?: PresentationElement[] | undefined;
  /** Brand configuration for the elements and the persistent mark. */
  brand?: Brand | undefined;
  /** Optional visual transition at recorded scene boundaries. */
  transition?: SceneTransition | undefined;
  profile?: MotionProfile | undefined;
  /**
   * Encode only a span of the composition on the run clock. Elements,
   * transitions, camera and cursor still resolve against the full run, so a
   * clip matches the same moment of a full export. Omitted encodes it all.
   */
  clip?: { startMs: number; endMs: number } | undefined;
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

export interface ComposeTimings {
  /** Compositor setup before frame rendering: validation, frame order, layout and motion plans. */
  rebuildMs: number;
  /** Canvas frame generation: image decode, drawing and pixel read. */
  renderMs: number;
  /** Writing raw frames to FFmpeg (including backpressure) and the final flush and close. */
  encodeMs: number;
}

export interface ComposeResult {
  /** Encoded media duration: rendered frames at the output rate. */
  durationMs: number;
  renderedFrames: number;
  width: number;
  height: number;
  fps: number;
  /** Local phase timings; present on a fresh compose, absent on cached media. */
  timings?: ComposeTimings | undefined;
}

export interface Theme {
  /** Whether this is a dark theme, which flips overlay scrims and text. */
  dark: boolean;
  bgTop: string;
  bgBottom: string;
  glow: string;
  pageBackdrop: string;
  windowBorder: string;
  shadow: string;
  caption: string;
  accent: string;
}

export const THEMES: Record<ThemeName, Theme> = {
  dark: {
    dark: true,
    bgTop: '#0a0d12',
    bgBottom: '#131923',
    glow: 'rgba(56, 189, 248, 0.10)',
    pageBackdrop: '#0f141b',
    windowBorder: 'rgba(255, 255, 255, 0.08)',
    shadow: 'rgba(0, 0, 0, 0.55)',
    caption: 'rgba(255, 255, 255, 0.35)',
    accent: '#7dd3fc',
  },
  light: {
    dark: false,
    bgTop: '#f6f7f9',
    bgBottom: '#e6e9ee',
    glow: 'rgba(255, 255, 255, 0.9)',
    pageBackdrop: '#ffffff',
    windowBorder: 'rgba(0, 0, 0, 0.08)',
    shadow: 'rgba(15, 23, 42, 0.18)',
    caption: 'rgba(15, 23, 42, 0.40)',
    accent: '#0284c7',
  },
};

export const TAIL_MS = 1_200;

/**
 * Final composition length of a run: the recorded timeline plus the final
 * hold, extended when the last usable frame is stamped later. Shared with
 * caption sidecar export so both use the same run clock.
 */
export function composedRunDurationMs(
  timeline: Pick<Timeline, 'endedAtMs' | 'events'>,
  frames: readonly CapturedFrame[],
): number {
  const ordered = applicationFrames(orderFramesForComposition(frames), timeline);
  const last = ordered[ordered.length - 1];
  const lastFrameMs = last === undefined ? 0 : framePresentationMs(last);
  const safeLastFrame = Number.isFinite(lastFrameMs) ? lastFrameMs : 0;
  return Math.max(
    1_000,
    Math.round(timeline.endedAtMs + TAIL_MS),
    Math.round(safeLastFrame + TAIL_MS),
  );
}

type LoadedImage = Awaited<ReturnType<typeof loadImage>>;

/** Scene inputs shared by video composition and single-frame preview composition. */
export interface CompositionSceneOptions {
  runDir: string;
  frames: CapturedFrame[];
  timeline: Timeline;
  theme: ThemeName;
  stage: StageSize;
  appearance?: StageAppearance | undefined;
  /** Structured overlays (title cards, chapters, captions, callouts...). */
  elements?: PresentationElement[] | undefined;
  brand?: Brand | undefined;
  /** Optional visual transition at recorded scene boundaries. */
  transition?: SceneTransition | undefined;
  profile?: MotionProfile | undefined;
}

interface RenderedSceneFrame {
  /** Active scene transition metadata for this frame, if any. */
  transition: { kind: VisualSceneTransitionKind; progress: number } | null;
}

interface CompositionRenderer {
  canvas: Canvas;
  durationMs: number;
  elements: ResolvedPresentationElement[];
  profile: MotionProfile;
  planned: { camera: CameraKeyframe[]; cursor: CursorPlan };
  /** Draw the stage at run-clock time `t`; the next call may reuse decoded images. */
  drawFrame(t: number): Promise<RenderedSceneFrame>;
  /** Caption fit and safe-area checks for the captions visible at `t`. */
  captionChecks(t: number): CaptionCheck[];
}

/**
 * Build the shared composition pipeline: frame ordering, element and brand
 * resolution, layout, motion plans, transition windows and the staged canvas.
 * `composeVideo` and the Studio preview both draw through this, so what the
 * preview shows is what an export renders.
 */
async function createCompositionRenderer(
  options: CompositionSceneOptions,
): Promise<CompositionRenderer> {
  const stage = options.stage;
  assertSupportedStage(stage);
  const theme = THEMES[options.theme];
  const viewport = options.timeline.viewport;
  const layout = stageLayout(stage, viewport, { radius: options.appearance?.radius });
  const orderedFrames = applicationFrames(
    orderFramesForComposition(options.frames),
    options.timeline,
  );
  const firstFrame = orderedFrames[0];
  if (!firstFrame) {
    throw new Error(
      options.frames.length === 0
        ? 'No captured frames to compose.'
        : 'No captured frame has a usable timestamp.',
    );
  }

  // Planned length: the recorded timeline plus a final hold. Extended if the
  // last frame is stamped after the timeline ended (clock skew), so no frame
  // is ever cut off.
  const lastFrameMs = framePresentationMs(orderedFrames[orderedFrames.length - 1]!);
  if (lastFrameMs > MAX_FRAME_TIME_MS) {
    throw new Error(`Frame timestamp ${Math.round(lastFrameMs)} ms is outside the run bound.`);
  }
  const durationMs = composedRunDurationMs(options.timeline, orderedFrames);
  // Resolve once: an end-anchored card needs the final composition length.
  const elements =
    options.elements && options.elements.length > 0
      ? resolvePresentationElements(options.elements, durationMs)
      : [];
  let brandLogoImage: LoadedImage | null = null;
  if (options.brand?.logo?.image) {
    const image = validateBrandLogoImage(options.brand.logo.image);
    if (!image.ok) throw new Error(`Brand logo image is invalid: ${image.error}`);
    try {
      brandLogoImage = await loadImage(Buffer.from(image.image.bytes));
    } catch {
      throw new Error('Brand logo image could not be decoded.');
    }
  }

  const profile = options.profile ?? DEFAULT_MOTION_PROFILE;
  const resolvedTransition = resolveSceneTransition(options.transition);
  const transitionWindows = sceneTransitionWindows(options.timeline.events, options.transition);
  const transitionPreviousImages = new Map<string, LoadedImage>();
  // Per-step keyframes refine the planned motion; without any, both plans are
  // returned unchanged (ADR 0004).
  const planned = applyKeyframeMotion(
    options.timeline.events,
    planCamera(options.timeline.events, viewport, profile),
    planCursor(options.timeline.events, viewport, profile),
    viewport,
    profile,
  );
  const ripples = clickRipples(options.timeline.events);
  const caption = new URL(timelineCaptionUrl(options.timeline)).host;
  const canvas = createCanvas(stage.width, stage.height);
  const context = canvas.getContext('2d');
  const readFrameImage = async (file: string): Promise<LoadedImage> => {
    const framesDir = resolve(options.runDir, 'frames');
    const framePath = resolve(framesDir, assertSafeFrameFileName(file));
    if (framePath === framesDir || !framePath.startsWith(framesDir + sep)) {
      throw new Error(`Unsafe frame file name: ${JSON.stringify(file)}`);
    }
    const realFramesDir = realpathSync(framesDir);
    const realFramePath = realpathSync(framePath);
    if (realFramePath === realFramesDir || !realFramePath.startsWith(realFramesDir + sep)) {
      throw new Error(`Frame file escapes the frames directory: ${JSON.stringify(file)}`);
    }
    return loadImage(readFileSync(framePath));
  };
  const previousImage = async (file: string): Promise<LoadedImage> => {
    const cached = transitionPreviousImages.get(file);
    if (cached) return cached;
    const loaded = await readFrameImage(file);
    transitionPreviousImages.set(file, loaded);
    // Only the handful of scene boundaries near the playhead need a snapshot;
    // keep the cache bounded for long recordings with many scenes.
    if (transitionPreviousImages.size > 8) {
      const oldest = transitionPreviousImages.keys().next().value;
      if (oldest !== undefined) transitionPreviousImages.delete(oldest);
    }
    return loaded;
  };
  let currentImage: LoadedImage | null = null;
  let decodedFile: string | null = null;
  const drawFrame = async (t: number): Promise<RenderedSceneFrame> => {
    const source = sourceFrameAt(orderedFrames, t);
    if (source && source.file !== decodedFile) {
      currentImage = await readFrameImage(source.file);
      decodedFile = source.file;
    }
    let transition: StageTransition | undefined;
    const active = activeSceneTransition(transitionWindows, t);
    if (active && resolvedTransition) {
      let before: LoadedImage | null = null;
      if (resolvedTransition.kind !== 'dip') {
        // The last frame of the previous scene anchors the blend; the new
        // scene's frames are already being drawn underneath as they arrive.
        const previousSource = sourceFrameAt(orderedFrames, active.startMs - 1);
        if (previousSource) {
          before =
            previousSource.file === source?.file && currentImage
              ? currentImage
              : await previousImage(previousSource.file);
        }
      }
      transition = {
        kind: resolvedTransition.kind,
        progress: active.progress,
        previousImage: before,
      };
    }
    drawStage(context, {
      image: source ? currentImage : null,
      layout,
      viewport,
      tMs: t,
      theme,
      caption,
      profile,
      cameraKeyframes: planned.camera,
      cursorPlan: planned.cursor,
      ripples,
      ...(options.appearance ? { appearance: options.appearance } : {}),
      ...(elements.length > 0 ? { elements } : {}),
      ...(options.brand ? { brand: options.brand } : {}),
      brandLogo: brandLogoImage,
      ...(transition ? { transition } : {}),
    });
    return {
      transition:
        active && resolvedTransition
          ? { kind: resolvedTransition.kind, progress: active.progress }
          : null,
    };
  };
  const captionState: ElementDrawState = {
    layout,
    theme,
    ...(options.appearance ? { appearance: options.appearance } : {}),
    ...(options.brand ? { brand: options.brand } : {}),
  };
  const captionChecks = (t: number): CaptionCheck[] => {
    if (elements.length === 0) return [];
    const context = canvas.getContext('2d');
    const safe = layout.titleSafeArea;
    const checks: CaptionCheck[] = [];
    for (const element of elements) {
      if (element.kind !== 'caption') continue;
      if (elementOpacity(element.startMs, element.endMs, t) <= 0) continue;
      const box = captionBox(context, captionState, element);
      const margin = 1;
      const insideTitleSafe =
        box.x >= safe.x - margin &&
        box.y >= safe.y - margin &&
        box.x + box.width <= safe.x + safe.width + margin &&
        box.y + box.height <= safe.y + safe.height + margin;
      checks.push({
        id: element.id,
        text: element.text,
        renderedText: box.text,
        fits: !box.truncated,
        insideTitleSafe,
      });
    }
    return checks;
  };
  return {
    canvas,
    durationMs,
    elements,
    profile,
    planned: { camera: planned.camera, cursor: planned.cursor },
    drawFrame,
    captionChecks,
  };
}

export async function composeVideo(options: ComposeOptions): Promise<ComposeResult> {
  if (options.signal?.aborted) throw new Error('Export cancelled.');
  const rebuildStartedAt = performance.now();
  const { runDir, frames, timeline, outputPath } = options;
  const fps = options.fps ?? 30;
  // The protocol caps presentation fps at 120; an export override must not be
  // able to turn a short clip into an effectively unbounded render loop.
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) {
    throw new Error(`Export fps must be between 1 and 120, got ${fps}.`);
  }
  const frameMs = 1000 / fps;
  const stage = options.stage ?? REFERENCE_STAGE;
  assertSupportedStage(stage);
  const format = options.format ?? videoFormatFromPath(outputPath) ?? 'mp4';
  if (format === 'gif') {
    if (stage.width > GIF_LIMITS.maxWidth || stage.height > GIF_LIMITS.maxHeight) {
      throw new Error(
        `GIF export is limited to ${GIF_LIMITS.maxWidth}x${GIF_LIMITS.maxHeight}; use a smaller --size or export MP4/WebM.`,
      );
    }
    if (fps > GIF_LIMITS.maxFps) {
      throw new Error(
        `GIF export is limited to ${GIF_LIMITS.maxFps} fps; pass --fps ${GIF_LIMITS.maxFps} or lower, or export MP4/WebM.`,
      );
    }
  }
  const renderer = await createCompositionRenderer({
    runDir,
    frames,
    timeline,
    theme: options.theme ?? 'dark',
    stage,
    ...(options.appearance ? { appearance: options.appearance } : {}),
    ...(options.elements ? { elements: options.elements } : {}),
    ...(options.brand ? { brand: options.brand } : {}),
    ...(options.transition ? { transition: options.transition } : {}),
    ...(options.profile ? { profile: options.profile } : {}),
  });
  const durationMs = renderer.durationMs;
  const clip = resolveCompositionClip(options.clip, durationMs);
  const clipStartMs = clip?.startMs ?? 0;
  const clipEndMs = clip?.endMs ?? durationMs;
  const renderDurationMs = clipEndMs - clipStartMs;
  const totalFrames = Math.ceil(renderDurationMs / frameMs);
  if (format === 'gif' && renderDurationMs > GIF_LIMITS.maxDurationMs) {
    throw new Error(
      `GIF export is limited to ${GIF_LIMITS.maxDurationMs / 1_000}s; this run is ${(renderDurationMs / 1_000).toFixed(1)}s. Export MP4 or WebM instead.`,
    );
  }
  // FFmpeg writes a partial file that only replaces the real output after a
  // successful encode: a cancelled or failed export never leaves a truncated
  // video where a valid one used to be. The format suffix keeps FFmpeg's
  // container inference correct for every supported format.
  const partialPath = `${outputPath}.part.${format}`;
  const palettePath = `${outputPath}.palette.png`;

  // GIF palette strategy. The one-pass filter graph asks FFmpeg to buffer every
  // frame until the palette exists, so its memory grows with clip length; the
  // two-pass path derives the palette from a first deterministic render and
  // then encodes, trading one extra compose pass for bounded memory. `auto`
  // switches when the raw frame volume would exceed the documented bound.
  const rawBytes = totalFrames * stage.width * stage.height * 4;
  const gifTwoPass =
    format === 'gif' && gifPaletteStrategy(rawBytes, options.gifPalette ?? 'auto') === 'two-pass';

  const renderFrame = async (t: number): Promise<Buffer> => {
    await renderer.drawFrame(t);
    // The stage starts with an opaque full-frame background, so every pixel
    // is opaque and the canvas's stored (premultiplied) RGBA bytes are
    // exactly what FFmpeg expects. This avoids a per-frame getImageData
    // copy; the buffer is consumed before the next frame is drawn.
    return renderer.canvas.data();
  };

  interface Encoder {
    process: ReturnType<typeof spawn>;
    stdin: NodeJS.WritableStream & { destroy(): void };
    done: Promise<void>;
  }
  const startEncoder = (args: string[]): Encoder => {
    const process = spawn('ffmpeg', args);
    const stdin = process.stdin;
    if (!stdin) throw new Error('FFmpeg stdin is unavailable.');
    const stderr: string[] = [];
    process.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk.toString());
      if (stderr.length > 200) stderr.shift();
    });
    // A dying encoder also errors the stdin stream; the write callback reports
    // it and `done` carries the real FFmpeg message, so this event must not
    // crash the process as an unhandled 'error'.
    stdin.on('error', () => {});
    const done = new Promise<void>((resolve, reject) => {
      process.on('error', (error: NodeJS.ErrnoException) => {
        reject(
          error.code === 'ENOENT' ? new Error('FFmpeg is not installed or not on PATH.') : error,
        );
      });
      process.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`FFmpeg exited with code ${code}: ${stderr.join('').slice(-4_000)}`));
        }
      });
    });
    return { process, stdin, done };
  };
  const rawInput = [
    '-f',
    'rawvideo',
    '-pixel_format',
    'rgba',
    '-video_size',
    `${stage.width}x${stage.height}`,
    '-framerate',
    String(fps),
    '-i',
    '-',
  ];

  const rebuildMs = elapsedMs(rebuildStartedAt);
  let renderMs = 0;
  let encodeMs = 0;
  let encoder: Encoder | null = null;
  try {
    if (gifTwoPass) {
      // Pass 1: a palette from the exact frames pass 2 will encode. The frames
      // are re-rendered, not cached, so the peak memory stays one frame plus
      // the encoder's fixed histogram.
      const palette = startEncoder([
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        ...rawInput,
        '-vf',
        'palettegen=stats_mode=diff',
        '-frames:v',
        '1',
        '-update',
        '1',
        palettePath,
      ]);
      encoder = palette;
      for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
        if (options.signal?.aborted) throw new Error('Export cancelled.');
        const frameStartedAt = performance.now();
        const frame = await renderFrame(clipStartMs + frameIndex * frameMs);
        renderMs += performance.now() - frameStartedAt;
        const writeStartedAt = performance.now();
        await writeToStream(palette.stdin, frame);
        encodeMs += performance.now() - writeStartedAt;
        if (frameIndex % 15 === 0) options.onProgress?.((frameIndex / totalFrames) * 0.5);
      }
      const paletteFlushStartedAt = performance.now();
      palette.stdin.end();
      await palette.done;
      encodeMs += performance.now() - paletteFlushStartedAt;
      // Pass 2: encode with the prepared palette.
      encoder = startEncoder([
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        ...rawInput,
        '-i',
        palettePath,
        '-lavfi',
        '[0:v][1:v]paletteuse=dither=bayer:bayer_scale=3',
        '-loop',
        '0',
        partialPath,
      ]);
      for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
        if (options.signal?.aborted) throw new Error('Export cancelled.');
        const frameStartedAt = performance.now();
        const frame = await renderFrame(clipStartMs + frameIndex * frameMs);
        renderMs += performance.now() - frameStartedAt;
        const writeStartedAt = performance.now();
        await writeToStream(encoder.stdin, frame);
        encodeMs += performance.now() - writeStartedAt;
        if (frameIndex % 15 === 0) options.onProgress?.(0.5 + (frameIndex / totalFrames) * 0.5);
      }
      const palettePassFlushStartedAt = performance.now();
      encoder.stdin.end();
      await encoder.done;
      encodeMs += performance.now() - palettePassFlushStartedAt;
    } else {
      encoder = startEncoder([
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        ...rawInput,
        ...encoderArgs(format, options.quality),
        partialPath,
      ]);
      for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
        if (options.signal?.aborted) throw new Error('Export cancelled.');
        const frameStartedAt = performance.now();
        const frame = await renderFrame(clipStartMs + frameIndex * frameMs);
        renderMs += performance.now() - frameStartedAt;
        const writeStartedAt = performance.now();
        await writeToStream(encoder.stdin, frame);
        encodeMs += performance.now() - writeStartedAt;
        if (frameIndex % 15 === 0) options.onProgress?.(frameIndex / totalFrames);
      }
      const flushStartedAt = performance.now();
      encoder.stdin.end();
      await encoder.done;
      encodeMs += performance.now() - flushStartedAt;
    }
  } catch (error) {
    // FFmpeg can stay blocked on an open stdin pipe after SIGTERM while a
    // frame draw fails, so close the pipe and force termination. Otherwise an
    // invalid frame path rejects the export only after the test times out.
    if (encoder) {
      encoder.stdin.destroy();
      encoder.process.kill('SIGKILL');
    }
    // The close handler rejects; consume it so the original error is the one
    // the caller sees instead of an unhandled rejection.
    const encoderError = await encoder?.done.then(
      () => null,
      (reason: unknown) => reason,
    );
    try {
      if (existsSync(partialPath)) unlinkSync(partialPath);
      if (existsSync(palettePath)) unlinkSync(palettePath);
    } catch {
      // Best effort: a leftover partial file is still never the real output.
    }
    // A broken pipe is a symptom of the encoder dying; its own message
    // ("No such file or directory", codec error) is the useful one. Any other
    // error (a missing frame file, a draw failure) explains itself, and a
    // cancellation is the user's action, so those keep their own message.
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const streamError =
      code === 'EPIPE' ||
      code === 'EOF' ||
      code === 'ERR_STREAM_DESTROYED' ||
      code === 'ERR_STREAM_WRITE_AFTER_END' ||
      code === 'ERR_STREAM_PREMATURE_CLOSE';
    throw options.signal?.aborted || !streamError ? error : (encoderError ?? error);
  } finally {
    // The palette is an intermediate, never an output.
    try {
      if (existsSync(palettePath)) unlinkSync(palettePath);
    } catch {
      // Best effort.
    }
  }

  // The encoder can exit 0 without a usable file; the output is only real if
  // it exists, is non-empty, and can replace the previous export atomically.
  let partialBytes: number;
  try {
    partialBytes = statSync(partialPath).size;
  } catch {
    throw new Error('FFmpeg reported success but wrote no video file.');
  }
  if (partialBytes === 0) {
    unlinkSync(partialPath);
    throw new Error('FFmpeg produced an empty video file.');
  }
  try {
    renameSync(partialPath, outputPath);
  } catch (error) {
    // The encode itself succeeded: keep it and point at it rather than
    // deleting valid work because the destination is locked.
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not replace "${outputPath}": ${reason}. The encoded video was kept at "${partialPath}".`,
      { cause: error },
    );
  }

  options.onProgress?.(1);
  return {
    // The actual encoded length is the rendered frame count at the output
    // rate, not the planned duration (which the frame count can exceed by
    // up to one frame).
    durationMs: (totalFrames * 1_000) / fps,
    renderedFrames: totalFrames,
    width: stage.width,
    height: stage.height,
    fps,
    timings: {
      rebuildMs,
      renderMs: Math.max(0, Math.round(renderMs)),
      encodeMs: Math.max(0, Math.round(encodeMs)),
    },
  };
}

export interface RenderComposedFrameOptions extends CompositionSceneOptions {
  /** Run-clock time to draw, in milliseconds; clamped to the composition. */
  tMs: number;
  /** Longest side of the encoded preview image; defaults to 960 px. */
  previewMaxSide?: number | undefined;
  /** JPEG quality from 1 to 100; defaults to 85. */
  quality?: number | undefined;
}

export interface RenderComposedFramesOptions extends CompositionSceneOptions {
  /** Run-clock times to draw, in milliseconds; each is clamped to the composition. */
  timesMs: number[];
  /** Longest side of each encoded preview image; defaults to 960 px. */
  previewMaxSide?: number | undefined;
  /** JPEG quality from 1 to 100; defaults to 85. */
  quality?: number | undefined;
}

/** Fit and placement checks for one caption visible in a preview frame. */
export interface CaptionCheck {
  id: string;
  /** Full caption text from the presentation. */
  text: string;
  /** Text actually drawn; ends with an ellipsis when it does not fit. */
  renderedText: string;
  /** True when the full text fits without truncation. */
  fits: boolean;
  /** True when the drawn caption box stays inside the 80% title-safe area. */
  insideTitleSafe: boolean;
}

export interface RenderedCompositionFrame {
  image: Buffer;
  contentType: 'image/jpeg';
  /** Encoded preview size, after optional downscaling. */
  width: number;
  height: number;
  /** Full output stage size the preview represents. */
  stage: StageSize;
  /** Complete composition length on the run clock. */
  durationMs: number;
  /** The clamped run-clock time that was drawn. */
  tMs: number;
  /** Active scene transition at this time, with linear blend progress. */
  transition: { kind: VisualSceneTransitionKind; progress: number } | null;
  /** Presentation elements visible at this time. */
  elements: Array<{
    id: string;
    kind: ResolvedPresentationElement['kind'];
    text: string | null;
  }>;
  /** Planned camera at this time, after camera pacing is applied. */
  camera: { zoom: number };
  /** Planned cursor at this time, after cursor pacing is applied. */
  cursor: { x: number; y: number; opacity: number };
  /** Active captions with their measured fit and safe-area checks. */
  captions: CaptionCheck[];
}

const DEFAULT_PREVIEW_MAX_SIDE = 960;
const DEFAULT_PREVIEW_QUALITY = 85;
/** Bound one batch request so a preview loop cannot hold unbounded memory. */
export const MAX_PREVIEW_FRAMES_PER_REQUEST = 24;

/** Draw, downscale and encode one frame from an existing composition renderer. */
async function encodePreviewFrame(
  renderer: CompositionRenderer,
  options: { previewMaxSide?: number | undefined; quality?: number | undefined },
  requestedMs: number,
): Promise<RenderedCompositionFrame> {
  const t = clamp(
    Number.isFinite(requestedMs) ? requestedMs : 0,
    0,
    Math.max(0, renderer.durationMs - 1),
  );
  const { transition } = await renderer.drawFrame(t);
  const stage = { width: renderer.canvas.width, height: renderer.canvas.height };
  const longest = Math.max(stage.width, stage.height);
  const maxSide = Math.round(
    clamp(options.previewMaxSide ?? DEFAULT_PREVIEW_MAX_SIDE, 64, longest),
  );
  let output = renderer.canvas;
  let width = stage.width;
  let height = stage.height;
  if (longest > maxSide) {
    const scale = maxSide / longest;
    width = Math.max(1, Math.round(stage.width * scale));
    height = Math.max(1, Math.round(stage.height * scale));
    const scaled = createCanvas(width, height);
    const scaledContext = scaled.getContext('2d');
    scaledContext.imageSmoothingEnabled = true;
    scaledContext.imageSmoothingQuality = 'high';
    scaledContext.drawImage(renderer.canvas, 0, 0, width, height);
    output = scaled;
  }
  const image = output.toBuffer(
    'image/jpeg',
    Math.round(clamp(options.quality ?? DEFAULT_PREVIEW_QUALITY, 1, 100)),
  );
  const camera = cameraAt(renderer.planned.camera, t);
  const cursor = cursorAt(renderer.planned.cursor, t, renderer.profile);
  const activeElements = renderer.elements
    .filter((element) => elementOpacity(element.startMs, element.endMs, t) > 0)
    .map((element) => ({
      id: element.id,
      kind: element.kind,
      text: 'text' in element && typeof element.text === 'string' ? element.text : null,
    }));
  return {
    image,
    contentType: 'image/jpeg',
    width,
    height,
    stage,
    durationMs: renderer.durationMs,
    tMs: t,
    transition,
    elements: activeElements,
    camera: { zoom: camera.zoom },
    cursor: { x: cursor.x, y: cursor.y, opacity: cursor.opacity },
    captions: renderer.captionChecks(t),
  };
}

/**
 * Render composed frames with the same layout, motion plan, transition,
 * overlay and brand drawing as `composeVideo`. One renderer serves every
 * time in the batch, so decoding, layout and motion planning happen once.
 * The stage is drawn at full size and scaled down for transport, keeping
 * overlay positions proportional to the export.
 */
export async function renderComposedFrames(
  options: RenderComposedFramesOptions,
): Promise<RenderedCompositionFrame[]> {
  if (!Array.isArray(options.timesMs) || options.timesMs.length === 0) {
    throw new Error('At least one preview time is required.');
  }
  if (options.timesMs.length > MAX_PREVIEW_FRAMES_PER_REQUEST) {
    throw new Error(
      `At most ${MAX_PREVIEW_FRAMES_PER_REQUEST} preview frames can be rendered per request.`,
    );
  }
  for (const t of options.timesMs) {
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new Error('Preview times must be finite numbers.');
    }
  }
  const renderer = await createCompositionRenderer(options);
  const frames: RenderedCompositionFrame[] = [];
  for (const time of options.timesMs) {
    frames.push(await encodePreviewFrame(renderer, options, time));
  }
  return frames;
}

/**
 * Render one composed frame with the same layout, motion plan, transition,
 * overlay and brand drawing as `composeVideo`. Studio uses this for its
 * in-editor preview, so transitions, captions and pacing can be reviewed
 * before a re-export.
 */
export async function renderComposedFrame(
  options: RenderComposedFrameOptions,
): Promise<RenderedCompositionFrame> {
  const [frame] = await renderComposedFrames({ ...options, timesMs: [options.tMs] });
  return frame!;
}

export interface StageTransition {
  kind: VisualSceneTransitionKind;
  /** Linear blend progress in [0, 1). */
  progress: number;
  /** Snapshot of the previous scene; unused by `dip`. */
  previousImage: LoadedImage | null;
}

export interface DrawState {
  /** Null before the first captured frame: nothing is invented. */
  image: LoadedImage | null;
  layout: StageLayout;
  viewport: ViewportSize;
  tMs: number;
  theme: Theme;
  caption: string;
  profile: MotionProfile;
  cameraKeyframes: CameraKeyframe[];
  cursorPlan: CursorPlan;
  ripples: ClickRipple[];
  /** Optional stage and cursor appearance; absent fields keep the default look. */
  appearance?: StageAppearance | undefined;
  /** Elements already resolved against the composition clock. */
  elements?: ResolvedPresentationElement[] | undefined;
  brand?: Brand | undefined;
  /** Decoded brand logo image for this composition, when the brand has one. */
  brandLogo?: LoadedImage | null | undefined;
  /** Active scene transition for this frame, when a boundary is blending. */
  transition?: StageTransition | undefined;
}

export interface StageTransform {
  scale: number;
  cx: number;
  cy: number;
}

/**
 * Map the camera (viewport coordinates) onto the stage. One transform for the
 * page, the cursor, the ripples and the highlights, so an overlay can never
 * drift from the pixels it annotates.
 */
export function stageTransform(
  viewport: ViewportSize,
  camera: CameraState,
  page: Box,
): StageTransform {
  const scale = (page.width / viewport.width) * camera.zoom;
  const halfWidth = viewport.width / (2 * camera.zoom);
  const halfHeight = viewport.height / (2 * camera.zoom);
  return {
    scale,
    cx: clamp(camera.cx, halfWidth, viewport.width - halfWidth),
    cy: clamp(camera.cy, halfHeight, viewport.height - halfHeight),
  };
}

/** A viewport point in stage coordinates for a given transform. */
export function stagePoint(transform: StageTransform, page: Box, x: number, y: number): Point {
  return {
    x: page.x + page.width / 2 + (x - transform.cx) * transform.scale,
    y: page.y + page.height / 2 + (y - transform.cy) * transform.scale,
  };
}

export function drawStage(ctx: SKRSContext2D, state: DrawState): void {
  const { image, layout, viewport, tMs, theme } = state;
  const { stage, page, scale: designScale } = layout;

  drawStageBackground(ctx, stage, theme, state.appearance?.background ?? 'theme', designScale);

  const camera = cameraAt(state.cameraKeyframes, tMs);
  const transform = stageTransform(viewport, camera, page);
  const { scale, cx, cy } = transform;

  // Window shadow and backdrop.
  ctx.save();
  ctx.shadowColor = theme.shadow;
  ctx.shadowBlur = 70 * designScale;
  ctx.shadowOffsetY = 26 * designScale;
  roundedRect(ctx, page.x, page.y, page.width, page.height, layout.cornerRadius);
  ctx.fillStyle = theme.pageBackdrop;
  ctx.fill();
  ctx.restore();

  const toScreen = (x: number, y: number): Point => stagePoint(transform, page, x, y);

  ctx.save();
  roundedRect(ctx, page.x, page.y, page.width, page.height, layout.cornerRadius);
  ctx.clip();

  const drawFrame = (frameImage: LoadedImage): void => {
    ctx.save();
    ctx.translate(page.x + page.width / 2, page.y + page.height / 2);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);
    ctx.drawImage(frameImage, 0, 0, viewport.width, viewport.height);
    ctx.restore();
  };
  if (image) drawFrame(image);
  if (state.transition) {
    drawSceneTransition(ctx, state.transition, page, theme, drawFrame);
  }

  drawTargetHighlights(ctx, state, toScreen);
  drawRipples(ctx, state, toScreen);
  drawCursor(ctx, state, toScreen);

  ctx.restore();

  roundedRect(ctx, page.x, page.y, page.width, page.height, layout.cornerRadius);
  ctx.strokeStyle = theme.windowBorder;
  ctx.lineWidth = Math.max(1, designScale);
  ctx.stroke();

  drawPresentationElements(ctx, state, transform);
  drawBrandMark(ctx, state);

  ctx.fillStyle = theme.caption;
  ctx.font = `500 ${layout.captionFontPx}px "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(state.caption, layout.captionLeft, layout.captionY);
  ctx.textAlign = 'right';
  ctx.fillText('Made with Journey', layout.captionRight, layout.captionY);
  ctx.textAlign = 'left';
}

/**
 * Blend the previous scene into the current one. `fade` and `wipe` draw the
 * previous-scene snapshot over the incoming frames; `dip` passes through the
 * page backdrop so both scenes stay legible. Everything stays inside the
 * page clip, while cursor and annotations remain on top.
 */
function drawSceneTransition(
  ctx: SKRSContext2D,
  transition: StageTransition,
  page: Box,
  theme: Theme,
  drawFrame: (frameImage: LoadedImage) => void,
): void {
  const progress = clamp(transition.progress, 0, 1);
  if (transition.kind === 'dip') {
    const alpha = Math.sin(Math.PI * progress);
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = theme.pageBackdrop;
    ctx.fillRect(page.x, page.y, page.width, page.height);
    ctx.restore();
    return;
  }
  const previous = transition.previousImage;
  if (!previous) return;
  const eased = progress * progress * (3 - 2 * progress);
  ctx.save();
  if (transition.kind === 'fade') {
    ctx.globalAlpha = 1 - eased;
  } else {
    // Wipe: the old scene shrinks to the left while the new scene is revealed
    // from the right.
    ctx.beginPath();
    ctx.rect(page.x, page.y, page.width * (1 - eased), page.height);
    ctx.clip();
  }
  drawFrame(previous);
  ctx.restore();
}

/**
 * The stage behind the application window. `theme` is the original gradient
 * plus glow; `dark` and `light` pin that palette regardless of the theme;
 * `grid` adds a faint engineering grid on top of the theme background.
 */
function drawStageBackground(
  ctx: SKRSContext2D,
  stage: { width: number; height: number },
  theme: Theme,
  style: 'theme' | 'dark' | 'light' | 'grid',
  designScale: number,
): void {
  const palette = style === 'dark' ? THEMES.dark : style === 'light' ? THEMES.light : theme;
  const background = ctx.createLinearGradient(0, 0, 0, stage.height);
  background.addColorStop(0, palette.bgTop);
  background.addColorStop(1, palette.bgBottom);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, stage.width, stage.height);

  const glow = ctx.createRadialGradient(
    stage.width / 2,
    -240 * designScale,
    80 * designScale,
    stage.width / 2,
    -240 * designScale,
    1_400 * designScale,
  );
  glow.addColorStop(0, palette.glow);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, stage.width, stage.height);

  if (style !== 'grid') return;
  const spacing = Math.max(12, Math.round(32 * designScale));
  ctx.strokeStyle =
    palette === THEMES.light ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.045)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= stage.width; x += spacing) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, stage.height);
  }
  for (let y = 0; y <= stage.height; y += spacing) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(stage.width, y + 0.5);
  }
  ctx.stroke();
}

function drawTargetHighlights(
  ctx: SKRSContext2D,
  state: DrawState,
  toScreen: (x: number, y: number) => { x: number; y: number },
): void {
  for (const ripple of state.ripples) {
    const elapsed = state.tMs - ripple.tMs;
    if (!ripple.box || elapsed < 0 || elapsed > state.profile.clickHighlightMs) continue;
    const progress = elapsed / state.profile.clickHighlightMs;
    const topLeft = toScreen(ripple.box.x, ripple.box.y);
    const bottomRight = toScreen(ripple.box.x + ripple.box.width, ripple.box.y + ripple.box.height);
    const scale = state.layout.scale;
    ctx.globalAlpha = (1 - progress) * 0.9;
    ctx.strokeStyle = state.theme.accent;
    ctx.lineWidth = 2 * scale;
    roundedRect(
      ctx,
      topLeft.x - 4 * scale,
      topLeft.y - 4 * scale,
      bottomRight.x - topLeft.x + 8 * scale,
      bottomRight.y - topLeft.y + 8 * scale,
      8 * scale,
    );
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function drawRipples(
  ctx: SKRSContext2D,
  state: DrawState,
  toScreen: (x: number, y: number) => { x: number; y: number },
): void {
  for (const ripple of state.ripples) {
    const elapsed = state.tMs - ripple.tMs;
    if (elapsed < 0 || elapsed > state.profile.clickHighlightMs) continue;
    const progress = elapsed / state.profile.clickHighlightMs;
    const point = toScreen(ripple.x, ripple.y);
    const scale = state.layout.scale;
    ctx.beginPath();
    ctx.arc(point.x, point.y, (10 + 30 * progress) * scale, 0, Math.PI * 2);
    ctx.strokeStyle = state.theme.accent;
    ctx.globalAlpha = (1 - progress) * 0.65;
    ctx.lineWidth = (3 * (1 - progress) + 1) * scale;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function drawCursor(
  ctx: SKRSContext2D,
  state: DrawState,
  toScreen: (x: number, y: number) => Point,
): void {
  const cursor = cursorAt(state.cursorPlan, state.tMs, state.profile);
  if (cursor.opacity <= 0) return;
  const point = toScreen(cursor.x, cursor.y);

  // A short dotted trail behind the moving cursor: the brand's eased path,
  // only while the cursor actually travels, fading with distance. Each dot is
  // projected with the camera of its own moment so a panning camera cannot
  // smear the trail.
  const trail = !state.profile.cursorAnimated
    ? []
    : [70, 140, 210].map((backMs, index) => {
        const pastAt = state.tMs - backMs;
        const past = cursorAt(state.cursorPlan, pastAt, state.profile);
        const travelled = Math.hypot(past.x - cursor.x, past.y - cursor.y);
        if (past.opacity <= 0 || travelled < 1.5) return null;
        const pastCamera = cameraAt(state.cameraKeyframes, pastAt);
        const pastPoint = stagePoint(
          stageTransform(state.viewport, pastCamera, state.layout.page),
          state.layout.page,
          past.x,
          past.y,
        );
        return {
          point: pastPoint,
          radius: (4.6 - index * 1.1) * state.layout.scale,
          alpha: cursor.opacity * (0.5 - index * 0.14),
        };
      });
  for (const dot of trail) {
    if (!dot) continue;
    ctx.beginPath();
    ctx.arc(dot.point.x, dot.point.y, dot.radius, 0, Math.PI * 2);
    ctx.fillStyle = state.theme.accent;
    ctx.globalAlpha = dot.alpha;
    ctx.fill();
    // A faint ink edge keeps the dots readable over light application pages
    // as well as the dark stage.
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // A dot marks the exact input point without the arrow's reach: useful for
  // calm, diagram-like demonstrations.
  if (state.appearance?.cursor === 'dot') {
    const radius = 5 * state.layout.scale;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = state.theme.accent;
    ctx.globalAlpha = cursor.opacity;
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.lineWidth = Math.max(1, state.layout.scale);
    ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }

  ctx.save();
  ctx.translate(point.x, point.y);
  ctx.scale(1.15 * state.layout.scale, 1.15 * state.layout.scale);
  ctx.globalAlpha = cursor.opacity;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 17);
  ctx.lineTo(4.5, 13.5);
  ctx.lineTo(7.5, 20);
  ctx.lineTo(10.5, 18.6);
  ctx.lineTo(7.6, 12.3);
  ctx.lineTo(12.8, 12.3);
  ctx.closePath();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Structured presentation elements and branding
// ---------------------------------------------------------------------------

interface ElementDrawState {
  layout: StageLayout;
  theme: Theme;
  appearance?: StageAppearance | undefined;
  brand?: Brand | undefined;
}

function elementFont(state: ElementDrawState, sizePx: number, weight = 600): string {
  const family =
    state.brand?.font === 'serif'
      ? 'Georgia, "Times New Roman", serif'
      : state.brand?.font === 'mono'
        ? 'Consolas, "Courier New", monospace'
        : '"Segoe UI", system-ui, sans-serif';
  return `${weight} ${Math.max(8, Math.round(sizePx * state.layout.scale))}px ${family}`;
}

function accentOf(state: ElementDrawState): string {
  return state.brand?.accent ?? state.theme.accent;
}

/**
 * Whether the stage actually behind the elements is dark. The appearance can
 * pin the background independently of the theme, and overlay contrast must
 * follow what is drawn, not what the theme is called.
 */
function isDarkStage(state: ElementDrawState): boolean {
  const background = state.appearance?.background;
  if (background === 'light') return false;
  if (background === 'dark') return true;
  return state.theme.dark;
}

function inkOf(state: ElementDrawState): string {
  return isDarkStage(state) ? '#f8fafc' : '#0f172a';
}

function mutedInkOf(state: ElementDrawState): string {
  return isDarkStage(state) ? 'rgba(248, 250, 252, 0.72)' : 'rgba(15, 23, 42, 0.7)';
}

/** Shorten text with an ellipsis until it fits, so nothing runs off stage. */
function truncateText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) end -= 1;
  return `${text.slice(0, end)}…`;
}

/**
 * Split text into at most `maxLines` lines that fit `maxWidth`, measured by
 * the caller's own font. Overflow on the last line is ellipsized rather than
 * dropped, so a long title loses as little as possible on narrow portrait
 * stages instead of being cut after one line.
 */
export function wrapText(
  measure: (text: string) => number,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0 || maxLines <= 0) return [];
  const lines: string[] = [];
  let current = '';
  let consumed = 0;
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && measure(candidate) > maxWidth) {
      lines.push(current);
      consumed += current.split(/\s+/).length;
      current = word;
      if (lines.length === maxLines - 1) break;
    } else {
      current = candidate;
    }
  }
  if (lines.length < maxLines && current) {
    lines.push(current);
    consumed += current.split(/\s+/).length;
  }
  const remainder = words.slice(consumed);
  if (remainder.length > 0 && lines.length > 0) {
    let last = `${lines.at(-1)} ${remainder.join(' ')}`;
    while (last.length > 1 && measure(last) > maxWidth) last = `${last.slice(0, -2)}…`;
    lines[lines.length - 1] = last;
  }
  // One unbreakable word (a URL, a long product name) must still fit.
  return lines.map((line) => {
    if (measure(line) <= maxWidth) return line;
    let end = line.length;
    while (end > 1 && measure(`${line.slice(0, end)}…`) > maxWidth) end -= 1;
    return `${line.slice(0, end)}…`;
  });
}

/**
 * The drawn caption box: the same truncation, sizing and placement used by
 * `drawPresentationElement` and by the preview caption checks, so the stated
 * fit of a caption always matches the pixels. The caller sets the font.
 */
function captionBox(
  ctx: SKRSContext2D,
  state: ElementDrawState,
  element: ResolvedPresentationElement,
): {
  text: string;
  width: number;
  x: number;
  y: number;
  height: number;
  truncated: boolean;
} {
  const { stage, scale, orientation } = state.layout;
  const bounds = overlayBounds(state);
  ctx.font = elementFont(state, 18, 500);
  const maxWidth = Math.min(stage.width * 0.86, bounds.width);
  const sourceText = 'text' in element && typeof element.text === 'string' ? element.text : '';
  const text = truncateText(ctx, sourceText, maxWidth - 30 * scale);
  const width = Math.min(maxWidth, ctx.measureText(text).width + 30 * scale);
  const cx = clamp(
    stage.width * (element.x ?? 0.5),
    bounds.x + width / 2,
    bounds.x + bounds.width - width / 2,
  );
  const y = clamp(
    stage.height * (element.y ?? (orientation === 'portrait' ? 0.82 : 0.87)),
    bounds.y + 17 * scale,
    bounds.y + bounds.height - 17 * scale,
  );
  return {
    text,
    width,
    x: cx - width / 2,
    y: y - 17 * scale,
    height: 34 * scale,
    truncated: text !== sourceText,
  };
}

/** A translucent plate behind text, readable on both themes. */
function scrim(
  ctx: SKRSContext2D,
  state: DrawState,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  alpha: number,
): void {
  ctx.fillStyle = isDarkStage(state)
    ? `rgba(3, 7, 12, ${alpha})`
    : `rgba(248, 250, 252, ${Math.min(0.95, alpha + 0.1)})`;
  roundedRect(ctx, x, y, width, height, radius);
  ctx.fill();
}

/**
 * Safe placement rectangle for overlay elements. Vertical stages (portrait and
 * square) keep text and controls inside the 80% title-safe area; landscape
 * keeps the original full-stage placement for backward-compatible output.
 */
function overlayBounds(state: ElementDrawState): Box {
  const { stage, orientation, titleSafeArea } = state.layout;
  return orientation === 'landscape'
    ? { x: 0, y: 0, width: stage.width, height: stage.height }
    : titleSafeArea;
}

function drawPresentationElements(
  ctx: SKRSContext2D,
  state: DrawState,
  transform: StageTransform,
): void {
  const elements = state.elements ?? [];
  if (elements.length === 0) return;
  const ordered = elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => (a.element.layer ?? 0) - (b.element.layer ?? 0) || a.index - b.index);
  for (const { element } of ordered) {
    const opacity = elementOpacity(element.startMs, element.endMs, state.tMs);
    if (opacity <= 0) continue;
    ctx.save();
    ctx.globalAlpha = opacity;
    drawPresentationElement(ctx, state, element, transform);
    ctx.restore();
  }
}

function drawPresentationElement(
  ctx: SKRSContext2D,
  state: DrawState,
  element: ResolvedPresentationElement,
  transform: StageTransform,
): void {
  const { stage, scale, orientation } = state.layout;
  const bounds = overlayBounds(state);
  switch (element.kind) {
    case 'title':
    case 'end': {
      ctx.fillStyle = isDarkStage(state) ? 'rgba(3, 7, 12, 0.82)' : 'rgba(248, 250, 252, 0.92)';
      ctx.fillRect(0, 0, stage.width, stage.height);
      const maxWidth = orientation === 'landscape' ? stage.width * 0.86 : bounds.width;
      ctx.font = elementFont(state, 46, 700);
      // Two lines instead of one truncation: a portrait stage is narrow, and a
      // title that loses half its words is worse than a slightly taller card.
      const headingLines = wrapText(
        (text) => ctx.measureText(text).width,
        element.text,
        maxWidth,
        2,
      );
      const lineHeight = 52 * scale;
      ctx.font = elementFont(state, 20, 500);
      const subtitle = element.subtitle ? truncateText(ctx, element.subtitle, maxWidth) : undefined;
      ctx.font = elementFont(state, 46, 700);
      const widest = Math.max(
        ...headingLines.map((line) => ctx.measureText(line).width),
        subtitle ? ctx.measureText(subtitle).width : 0,
      );
      const fitPadding = Math.min(widest / 2 + 24 * scale, bounds.width / 2);
      const cx = clamp(
        stage.width * (element.x ?? 0.5),
        bounds.x + fitPadding,
        bounds.x + bounds.width - fitPadding,
      );
      const blockHeight = headingLines.length * lineHeight + (subtitle ? 34 * scale : 0);
      const preferredTop = stage.height * (element.y ?? 0.5) - blockHeight / 2;
      const top =
        orientation === 'landscape'
          ? preferredTop
          : clamp(
              preferredTop,
              bounds.y,
              Math.max(bounds.y, bounds.y + bounds.height - blockHeight),
            );
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = accentOf(state);
      const ruleWidth = Math.min(stage.width * 0.12, 160 * scale);
      ctx.fillRect(cx - ruleWidth / 2, top - 26 * scale, ruleWidth, 3 * scale);
      let y = top + lineHeight / 2;
      ctx.fillStyle = inkOf(state);
      for (const line of headingLines) {
        ctx.fillText(line, cx, y);
        y += lineHeight;
      }
      if (subtitle) {
        ctx.fillStyle = mutedInkOf(state);
        ctx.font = elementFont(state, 20, 500);
        ctx.fillText(subtitle, cx, y + 8 * scale);
      }
      break;
    }
    case 'chapter': {
      ctx.font = elementFont(state, 15, 600);
      const maxTextWidth =
        orientation === 'landscape' ? stage.width * 0.5 : bounds.width - 34 * scale;
      const text = truncateText(ctx, element.text, maxTextWidth);
      const height = 30 * scale;
      const width = ctx.measureText(text).width + 34 * scale;
      const x = clamp(
        stage.width * (element.x ?? (orientation === 'landscape' ? 0.04 : bounds.x / stage.width)),
        bounds.x,
        Math.max(bounds.x, bounds.x + bounds.width - width),
      );
      const y = clamp(
        stage.height *
          (element.y ?? (orientation === 'landscape' ? 0.06 : bounds.y / stage.height)),
        bounds.y,
        Math.max(bounds.y, bounds.y + bounds.height - height),
      );
      scrim(ctx, state, x, y, width, height, 6 * scale, 0.68);
      ctx.fillStyle = accentOf(state);
      ctx.fillRect(x, y, 3 * scale, height);
      ctx.fillStyle = inkOf(state);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + 14 * scale, y + height / 2);
      break;
    }
    case 'caption': {
      const box = captionBox(ctx, state, element);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      scrim(ctx, state, box.x, box.y, box.width, box.height, 8 * scale, 0.66);
      ctx.fillStyle = inkOf(state);
      ctx.fillText(box.text, box.x + box.width / 2, box.y + box.height / 2);
      break;
    }
    case 'lower-third': {
      const maxTextWidth =
        (orientation === 'landscape' ? stage.width * 0.5 : bounds.width * 0.7) - 34 * scale;
      ctx.font = elementFont(state, 20, 700);
      const title = truncateText(ctx, element.text, maxTextWidth);
      const titleWidth = ctx.measureText(title).width;
      ctx.font = elementFont(state, 14, 500);
      const subtitle = element.subtitle
        ? truncateText(ctx, element.subtitle, maxTextWidth)
        : undefined;
      const subtitleWidth = subtitle ? ctx.measureText(subtitle).width : 0;
      const width = Math.max(titleWidth, subtitleWidth) + 34 * scale;
      const height = (subtitle ? 58 : 42) * scale;
      const x = clamp(
        stage.width * (element.x ?? (orientation === 'landscape' ? 0.05 : bounds.x / stage.width)),
        bounds.x,
        Math.max(bounds.x, bounds.x + bounds.width - width),
      );
      const y = clamp(
        stage.height * (element.y ?? (orientation === 'landscape' ? 0.78 : 0.72)),
        bounds.y,
        Math.max(bounds.y, bounds.y + bounds.height - height),
      );
      scrim(ctx, state, x, y, width, height, 5 * scale, 0.72);
      ctx.fillStyle = accentOf(state);
      ctx.fillRect(x, y, 4 * scale, height);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = inkOf(state);
      ctx.font = elementFont(state, 20, 700);
      ctx.fillText(title, x + 16 * scale, y + (subtitle ? 21 : height / 2) * scale);
      if (subtitle) {
        ctx.fillStyle = mutedInkOf(state);
        ctx.font = elementFont(state, 14, 500);
        ctx.fillText(subtitle, x + 16 * scale, y + 41 * scale);
      }
      break;
    }
    case 'callout': {
      ctx.font = elementFont(state, 15, 500);
      const text = truncateText(
        ctx,
        element.text,
        orientation === 'landscape' ? stage.width * 0.4 : bounds.width * 0.6,
      );
      const width = ctx.measureText(text).width + 26 * scale;
      const height = 30 * scale;
      const x = clamp(
        stage.width * (element.x ?? 0.5),
        bounds.x,
        Math.max(bounds.x, bounds.x + bounds.width - width),
      );
      const y = clamp(
        stage.height * (element.y ?? 0.3),
        bounds.y,
        Math.max(bounds.y, bounds.y + bounds.height - height),
      );
      scrim(ctx, state, x, y, width, height, 6 * scale, 0.85);
      ctx.strokeStyle = accentOf(state);
      ctx.lineWidth = Math.max(1, scale);
      roundedRect(ctx, x, y, width, height, 6 * scale);
      ctx.stroke();
      ctx.fillStyle = inkOf(state);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + 13 * scale, y + height / 2);
      const center = stagePoint(
        transform,
        state.layout.page,
        element.region.x + element.region.width / 2,
        element.region.y + element.region.height / 2,
      );
      ctx.strokeStyle = accentOf(state);
      ctx.setLineDash([4 * scale, 3 * scale]);
      ctx.beginPath();
      ctx.moveTo(x + width / 2, y + height);
      ctx.lineTo(center.x, center.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(center.x, center.y, 4 * scale, 0, Math.PI * 2);
      ctx.fillStyle = accentOf(state);
      ctx.fill();
      break;
    }
    case 'highlight': {
      const topLeft = stagePoint(transform, state.layout.page, element.region.x, element.region.y);
      const bottomRight = stagePoint(
        transform,
        state.layout.page,
        element.region.x + element.region.width,
        element.region.y + element.region.height,
      );
      const width = Math.max(1, bottomRight.x - topLeft.x);
      const height = Math.max(1, bottomRight.y - topLeft.y);
      const baseAlpha = ctx.globalAlpha;
      ctx.globalAlpha = baseAlpha * 0.16;
      ctx.fillStyle = accentOf(state);
      roundedRect(ctx, topLeft.x, topLeft.y, width, height, 6 * scale);
      ctx.fill();
      ctx.globalAlpha = baseAlpha;
      ctx.strokeStyle = accentOf(state);
      ctx.lineWidth = 2 * scale;
      roundedRect(ctx, topLeft.x, topLeft.y, width, height, 6 * scale);
      ctx.stroke();
      break;
    }
    case 'step': {
      const radius = 16 * scale;
      const x = clamp(
        stage.width * (element.x ?? 0.5),
        bounds.x + radius,
        Math.max(bounds.x + radius, bounds.x + bounds.width - radius),
      );
      const y = clamp(
        stage.height * (element.y ?? 0.5),
        bounds.y + radius,
        Math.max(bounds.y + radius, bounds.y + bounds.height - radius),
      );
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = accentOf(state);
      ctx.fill();
      ctx.fillStyle = isDarkStage(state) ? '#0b1220' : '#ffffff';
      ctx.font = elementFont(state, 16, 700);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(element.index), x, y);
      if (element.text) {
        ctx.font = elementFont(state, 15, 500);
        const text = truncateText(ctx, element.text, stage.width * 0.4);
        const width = ctx.measureText(text).width + 24 * scale;
        scrim(
          ctx,
          state,
          x + radius + 8 * scale,
          y - 14 * scale,
          width,
          28 * scale,
          6 * scale,
          0.8,
        );
        ctx.fillStyle = inkOf(state);
        ctx.textAlign = 'left';
        ctx.fillText(text, x + radius + 20 * scale, y);
      }
      break;
    }
  }
}

/** A subtle, persistent brand mark in one corner. */
function drawBrandMark(ctx: SKRSContext2D, state: DrawState): void {
  const brand: Brand | undefined = state.brand;
  if (brand?.logo?.image && !state.brandLogo) {
    throw new Error('Brand logo image was not prepared for drawing.');
  }
  const image = brand?.logo?.image ? state.brandLogo : null;
  // A logo image is the mark; only fall back to the brand name when there is
  // neither logo text nor an image.
  const text = brand?.logo?.text ?? (image ? undefined : brand?.name);
  if (!text && !image) return;
  const position = brand?.logo?.position ?? 'top-right';
  const { stage, scale, orientation, safeArea } = state.layout;
  const padX = orientation === 'landscape' ? 22 * scale : safeArea.x;
  const padY = orientation === 'landscape' ? 22 * scale : safeArea.y;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const y = position.startsWith('top')
    ? orientation === 'landscape'
      ? padY + 6 * scale
      : padY + 20 * scale
    : orientation === 'landscape'
      ? stage.height - padY
      : stage.height - padY - 20 * scale;

  let imageWidth = 0;
  let imageHeight = 0;
  if (image) {
    const fit = Math.min((140 * scale) / image.width, (36 * scale) / image.height);
    imageWidth = Math.max(1, image.width * fit);
    imageHeight = Math.max(1, image.height * fit);
  }
  let textWidth = 0;
  if (text) {
    ctx.font = elementFont(state, 13, 600);
    textWidth = ctx.measureText(text).width;
  }
  const gap = image && text ? 8 * scale : 0;
  const totalWidth = imageWidth + gap + textWidth;
  // A text-only mark draws its accent dot just left of the text; keep that
  // dot inside the left safe edge too.
  const dotPad = !image && text ? 9 * scale : 0;
  const x = position.endsWith('left')
    ? padX + dotPad
    : Math.max(padX, stage.width - totalWidth - padX);
  if (image) {
    ctx.drawImage(image, x, y - imageHeight / 2, imageWidth, imageHeight);
  }
  if (text) {
    const textX = x + imageWidth + gap;
    if (!image) {
      ctx.fillStyle = accentOf(state);
      ctx.fillRect(textX - 9 * scale, y - 2.5 * scale, 5 * scale, 5 * scale);
    }
    ctx.fillStyle = state.theme.caption;
    ctx.fillText(text, textX, y);
  }
}

function roundedRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function writeToStream(stream: NodeJS.WritableStream, buffer: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(buffer, (error?: Error | null) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function timelineCaptionUrl(timeline: Timeline): string {
  const navigate = timeline.events.find((event) => event.type === 'navigate');
  // Timeline events are untrusted input on re-export: a malformed url must
  // not crash the render with a raw URL error.
  if (navigate && navigate.type === 'navigate' && typeof navigate.url === 'string') {
    try {
      new URL(navigate.url);
      return navigate.url;
    } catch {
      // Fall through to the neutral caption.
    }
  }
  return 'http://localhost';
}
