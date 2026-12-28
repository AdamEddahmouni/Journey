/**
 * Compositor - turns captured frames plus the interaction timeline into the
 * final cinematic video.
 *
 * Every output frame is rendered on a canvas: the captured page frame is
 * drawn with the planned camera transform, then the eased cursor, click
 * ripples and target highlights are overlaid. Raw RGBA frames stream into
 * FFmpeg, which encodes the H.264 MP4.
 */

import { spawn, spawnSync } from 'node:child_process';
import type { Writable } from 'node:stream';
import { existsSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { availableParallelism, freemem, totalmem } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { createCanvas, loadImage, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import {
  elementOpacity,
  resolvePresentationElements,
  type Brand,
  type PresentationElement,
  type ResolvedPresentationElement,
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
import type { CapturedFrame } from './index.js';
import {
  applicationFrames,
  compositionFrameAt,
  framePresentationMs,
  MAX_FRAME_TIME_MS,
  orderFramesForComposition,
} from './frames.js';
import {
  assertSupportedStage,
  REFERENCE_STAGE,
  stageLayout,
  type StageLayout,
  type StageSize,
} from './layout.js';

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

/** Video encoder choice. `software` stays the default and qualified path. */
export type ExportEncoder = 'software' | 'qsv' | 'nvenc' | 'auto';
export const EXPORT_ENCODERS: readonly ExportEncoder[] = ['software', 'qsv', 'nvenc', 'auto'];
/** Encoder actually used for an encode. */
export type ResolvedExportEncoder = 'software' | 'qsv' | 'nvenc';

export interface EncoderProbeResult {
  available: boolean;
  reason?: string | undefined;
}

/** Probes whether one hardware encoder can initialize on this host. */
export type EncoderProbe = (encoder: 'qsv' | 'nvenc') => EncoderProbeResult;

export type EncoderProbeRunner = (
  command: string,
  args: string[],
  options: { encoding: 'utf8'; timeout: number },
) => { status: number | null; stderr?: string | Buffer | null; error?: Error | undefined };

export interface ExportEncoderSelection {
  encoder: ResolvedExportEncoder;
  /** Why `auto` fell back to software, when it did. */
  fallbackReason?: string | undefined;
}

/** Reject an unknown encoder or hardware with a non-MP4 container before any work. */
export function validateExportEncoder(requested: unknown, format: VideoFormat): void {
  if (requested === undefined) return;
  if (
    typeof requested !== 'string' ||
    !(EXPORT_ENCODERS as readonly string[]).includes(requested)
  ) {
    throw new Error(
      `Unknown export encoder "${String(requested)}". Use software, qsv, nvenc or auto.`,
    );
  }
  if (format !== 'mp4' && (requested === 'qsv' || requested === 'nvenc')) {
    throw new Error(
      `Encoder "${requested}" is only available for MP4 exports; use software for ${format}.`,
    );
  }
}

/** FFmpeg codec name for a format and resolved encoder. */
export function encoderCodecName(format: VideoFormat, encoder: ResolvedExportEncoder): string {
  if (format === 'webm') return 'libvpx-vp9';
  if (format === 'gif') return 'gif';
  if (encoder === 'qsv') return 'h264_qsv';
  if (encoder === 'nvenc') return 'h264_nvenc';
  return 'libx264';
}

/**
 * Quality numbers for hardware encoders. These are not x264 CRF values: the
 * encoder qualification measured the balanced QSV setting against the x264
 * default on real captured frames and must be re-measured for any change.
 * NVENC numbers follow the same intent but remain unqualified on this host
 * (no NVIDIA device).
 */
export function hardwareQuality(encoder: 'qsv' | 'nvenc', quality: ExportQuality): number {
  if (encoder === 'qsv') return quality === 'draft' ? 26 : quality === 'high' ? 16 : 18;
  return quality === 'draft' ? 27 : quality === 'high' ? 18 : 21;
}

const hardwareArgumentBuilders = {
  qsv: (quality: ExportQuality): string[] => [
    '-an',
    '-c:v',
    'h264_qsv',
    '-global_quality',
    String(hardwareQuality('qsv', quality)),
    '-pix_fmt',
    'nv12',
    '-movflags',
    '+faststart',
  ],
  nvenc: (quality: ExportQuality): string[] => [
    '-an',
    '-c:v',
    'h264_nvenc',
    '-preset',
    'p5',
    '-rc',
    'vbr',
    '-cq',
    String(hardwareQuality('nvenc', quality)),
    '-b:v',
    '0',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
  ],
} as const;

/** FFmpeg output arguments for a format, quality and resolved encoder. */
export function encoderArgs(
  format: VideoFormat,
  quality: ExportQuality = 'balanced',
  encoder: ResolvedExportEncoder = 'software',
): string[] {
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
      if (encoder === 'qsv') return hardwareArgumentBuilders.qsv(quality);
      if (encoder === 'nvenc') return hardwareArgumentBuilders.nvenc(quality);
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

/**
 * Probe one hardware encoder with a tiny throwaway encode. Presence in
 * `ffmpeg -encoders` is not enough: the device or driver can fail to
 * initialize, and that is what this detects before any frame is composed.
 */
export function probeHardwareEncoder(
  encoder: 'qsv' | 'nvenc',
  options: { run?: EncoderProbeRunner; timeoutMs?: number } = {},
): EncoderProbeResult {
  const run: EncoderProbeRunner =
    options.run ?? ((command, args, spawnOptions) => spawnSync(command, args, spawnOptions));
  const codec = encoder === 'qsv' ? 'h264_qsv' : 'h264_nvenc';
  const encoderArgsForProbe =
    encoder === 'qsv'
      ? ['-c:v', codec, '-global_quality', '18', '-pix_fmt', 'nv12']
      : [
          '-c:v',
          codec,
          '-preset',
          'p5',
          '-rc',
          'vbr',
          '-cq',
          '21',
          '-b:v',
          '0',
          '-pix_fmt',
          'yuv420p',
        ];
  const timeout = options.timeoutMs ?? 15_000;
  try {
    const result = run(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=256x144:r=30:d=0.2',
        '-an',
        ...encoderArgsForProbe,
        '-f',
        'null',
        '-',
      ],
      { encoding: 'utf8', timeout },
    );
    if (result.error) {
      return { available: false, reason: result.error.message.slice(0, 200) };
    }
    if (result.status !== 0) {
      const detail =
        String(result.stderr ?? '')
          .trim()
          .split(/\r?\n/)
          .slice(-1)[0] ?? '';
      return {
        available: false,
        reason:
          detail.length > 0 ? detail.slice(0, 200) : `ffmpeg exited with code ${result.status}.`,
      };
    }
    return { available: true };
  } catch (error) {
    return {
      available: false,
      reason: error instanceof Error ? error.message.slice(0, 200) : String(error),
    };
  }
}

const hardwareProbeCache = new Map<'qsv' | 'nvenc', EncoderProbeResult>();

/** Per-process memoized preflight probe for `auto` selection. */
function cachedHardwareProbe(encoder: 'qsv' | 'nvenc'): EncoderProbeResult {
  const cached = hardwareProbeCache.get(encoder);
  if (cached) return cached;
  const result = probeHardwareEncoder(encoder);
  hardwareProbeCache.set(encoder, result);
  return result;
}

/**
 * Fast compiled-encoder check for explicit hardware requests: a tiny `ffmpeg
 * -encoders` listing, not a device preflight encode. Device initialization is
 * tested by the real encode, whose failure is reported transparently. The
 * memo avoids spawning the listing twice in one process.
 */
function compiledHardwareEncoder(encoder: 'qsv' | 'nvenc'): EncoderProbeResult {
  const codec = encoder === 'qsv' ? 'h264_qsv' : 'h264_nvenc';
  try {
    const result = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (result.error) return { available: false, reason: result.error.message.slice(0, 200) };
    if (result.status !== 0) {
      return { available: false, reason: `ffmpeg -encoders exited with code ${result.status}.` };
    }
    const listed = String(result.stdout ?? '')
      .split(/\r?\n/)
      .some((line) => new RegExp(`\\s${codec}\\s`).test(line));
    return listed
      ? { available: true }
      : { available: false, reason: `${codec} is not compiled into this FFmpeg build.` };
  } catch (error) {
    return {
      available: false,
      reason: error instanceof Error ? error.message.slice(0, 200) : String(error),
    };
  }
}

/** Clear memoized hardware probes (tests and qualification harnesses). */
export function resetHardwareEncoderProbeCache(): void {
  hardwareProbeCache.clear();
}

/**
 * Resolve the requested encoder to the codec actually used. `software` is the
 * default; explicit `qsv`/`nvenc` fail with a clear error when the preflight
 * probe fails; `auto` is opt-in and falls back to software with a recorded
 * reason. Default exports never probe or select hardware.
 */
export function selectExportEncoder(
  requested: ExportEncoder | undefined,
  format: VideoFormat,
  options: { probe?: EncoderProbe } = {},
): ExportEncoderSelection {
  const value = requested ?? 'software';
  validateExportEncoder(value, format);
  if (value === 'software' || format !== 'mp4') return { encoder: 'software' };
  const probe = options.probe ?? cachedHardwareProbe;
  const unavailable = (encoder: 'qsv' | 'nvenc', reason: string | undefined): string => {
    const label = encoder === 'qsv' ? 'Intel Quick Sync' : 'NVIDIA NVENC';
    return `${label} (${encoder === 'qsv' ? 'h264_qsv' : 'h264_nvenc'}) is not available${reason ? `: ${reason}` : '.'}`;
  };
  if (value === 'qsv' || value === 'nvenc') {
    // An injected probe (tests, qualification) decides availability; otherwise
    // only check that the encoder exists in FFmpeg. A short preflight encode
    // costs about 650 ms on QSV and is reserved for `auto`, where it decides
    // the selection before composition. A real device-init failure on an
    // explicit encoder surfaces from FFmpeg and is wrapped with guidance.
    const result = options.probe ? options.probe(value) : compiledHardwareEncoder(value);
    if (result.available) return { encoder: value };
    throw new Error(
      `${unavailable(value, result.reason)} Use --encoder software or --encoder auto.`,
    );
  }
  // auto: prefer the qualified Intel path, then NVENC when present, else software.
  const reasons: string[] = [];
  for (const candidate of ['qsv', 'nvenc'] as const) {
    const result = probe(candidate);
    if (result.available) return { encoder: candidate };
    reasons.push(unavailable(candidate, result.reason));
  }
  return { encoder: 'software', fallbackReason: reasons.join('; ') };
}

/** Stage appearance options, mirroring the protocol's optional presentation fields. */
export interface StageAppearance {
  background?: 'theme' | 'dark' | 'light' | 'grid' | undefined;
  radius?: number | undefined;
  cursor?: 'arrow' | 'dot' | undefined;
}

/** Worker threads for composition: an explicit count or the `auto` policy. */
export type ComposeWorkers = number | 'auto';

/** Upper bound for explicit worker counts. */
export const MAX_COMPOSE_WORKERS = 8;
/** The `auto` policy never uses more workers than this. */
export const AUTO_COMPOSE_WORKERS_CAP = 2;
/**
 * Shorter exports stay on the calling thread: worker startup costs more than
 * it saves on a clip under about four seconds. Measured interleaved CLI runs
 * at 263 frames (8.8 s) gained 31% wall time from two workers after frame
 * buffers are transferred instead of cloned, at about 120 MB more peak tree
 * memory, so `auto` considers a second thread from this length on.
 */
export const AUTO_PARALLEL_MIN_FRAMES = 120;
/** `auto` only parallelizes the 1080p-class stage that was measured. */
export const AUTO_MAX_PARALLEL_PIXELS = 1_920 * 1_080;
/** `auto` needs a machine with comfortable memory headroom. */
export const AUTO_MIN_TOTAL_MEMORY_BYTES = 8 * 1024 * 1024 * 1024;
/** Free memory that must stay untouched after starting the estimated workers. */
export const AUTO_RESERVED_MEMORY_BYTES = 1024 * 1024 * 1024;
/** Fixed per-worker cost (thread, canvas and image state), measured ~100 MB. */
export const AUTO_WORKER_BASE_BYTES = 96 * 1024 * 1024;
/** In-flight RGBA buffers per worker (two queued frames plus working state). */
export const AUTO_WORKER_FRAME_BUFFERS = 3;

/** Estimated extra memory for one composition worker on a stage of this size. */
export function estimatedComposeWorkerBytes(stage: { width: number; height: number }): number {
  return AUTO_WORKER_BASE_BYTES + stage.width * stage.height * 4 * AUTO_WORKER_FRAME_BUFFERS;
}

export interface ComposeWorkerEnvironment {
  parallelism?: number | undefined;
  workerAvailable?: boolean | undefined;
  totalMemoryBytes?: number | undefined;
  freeMemoryBytes?: number | undefined;
  stage?: { width: number; height: number } | undefined;
  format?: VideoFormat | undefined;
  quality?: ExportQuality | undefined;
}

/**
 * Composition timing and frame-reuse counts for one export, reported through
 * `onStats`. Frame reuse never changes pixels: a reused frame is byte-for-byte
 * the previous frame because every input that could change a pixel is equal.
 */
export interface ComposeStats {
  /** Output frames per render pass. */
  outputFrames: number;
  /** Render passes: 2 for a two-pass GIF, otherwise 1. */
  passes: number;
  /** Frames drawn and copied to raw RGBA across all passes. */
  framesRendered: number;
  /** Output frames sent again because their pixels are unchanged. */
  framesReused: number;
  /** Time spent decoding source frames. */
  decodeMs: number;
  /** Time spent drawing a frame and copying its raw RGBA pixels. */
  drawMs: number;
  /** Wall time spent waiting for frames to be produced (workers included). */
  renderMs: number;
  /** Time spent waiting for FFmpeg to accept raw frames (backpressure). */
  writeMs: number;
  /** Worker threads that produced frames; 1 means the calling thread only. */
  workers: number;
  /** FFmpeg video codec actually used (`libx264`, `h264_qsv`, `h264_nvenc`, ...). */
  encoder: string;
  /** Why `auto` fell back to software, when it did. */
  encoderFallback?: string | undefined;
}

/** Whether the compiled worker module exists beside this module. */
function composeWorkerAvailable(): boolean {
  try {
    return existsSync(new URL('./compose-worker.js', import.meta.url));
  } catch {
    return false;
  }
}

/** Validate a worker setting without resolving it; used before any cache lookup. */
export function validateComposeWorkers(requested: ComposeWorkers | undefined): void {
  if (typeof requested === 'number') {
    if (!Number.isInteger(requested) || requested < 1 || requested > MAX_COMPOSE_WORKERS) {
      throw new Error(
        `Composition workers must be a whole number between 1 and ${MAX_COMPOSE_WORKERS}, got ${requested}.`,
      );
    }
    return;
  }
  if (requested !== undefined && requested !== 'auto') {
    throw new Error(
      `Unknown composition worker setting "${String(requested)}". Use auto or a number.`,
    );
  }
}

/**
 * Decide how many threads compose frames. Explicit counts are validated and
 * honored (a missing compiled worker fails loudly instead of silently using
 * one thread). `auto` is deliberately conservative: one thread unless the
 * export is long, the stage is at most 1080p, the format is MP4 with a
 * non-slow encoder, at least four logical CPUs are available and free memory
 * covers the estimated worker buffers plus a 1 GiB reserve. Pixels and order
 * do not depend on this value; `--workers` remains the explicit override.
 */
export function resolveComposeWorkers(
  requested: ComposeWorkers | undefined,
  totalFrames: number,
  environment: ComposeWorkerEnvironment = {},
): number {
  validateComposeWorkers(requested);
  const workerAvailable = environment.workerAvailable ?? composeWorkerAvailable();
  if (typeof requested === 'number') {
    if (requested > 1 && !workerAvailable) {
      throw new Error(
        `Composition workers ${requested} need the compiled compose-worker.js module. Build the package or use --workers 1.`,
      );
    }
    return Math.max(1, Math.min(requested, Math.max(1, totalFrames)));
  }
  if (!workerAvailable || totalFrames < AUTO_PARALLEL_MIN_FRAMES) return 1;
  const parallelism = environment.parallelism ?? availableParallelism();
  if (parallelism < 4) return 1;
  const stage = environment.stage ?? REFERENCE_STAGE;
  if (stage.width * stage.height > AUTO_MAX_PARALLEL_PIXELS) return 1;
  // Only the measured path (MP4, draft or balanced x264) is eligible. WebM,
  // GIF and high-quality slow x264 stay single-threaded by default; an
  // explicit worker count still works for them.
  if ((environment.format ?? 'mp4') !== 'mp4') return 1;
  if ((environment.quality ?? 'balanced') === 'high') return 1;
  const workers = Math.min(AUTO_COMPOSE_WORKERS_CAP, Math.floor(parallelism / 2));
  if (workers < 2) return 1;
  const totalMemory = environment.totalMemoryBytes ?? totalmem();
  if (totalMemory < AUTO_MIN_TOTAL_MEMORY_BYTES) return 1;
  const freeMemory = environment.freeMemoryBytes ?? freemem();
  const required = AUTO_RESERVED_MEMORY_BYTES + estimatedComposeWorkerBytes(stage) * workers;
  return freeMemory >= required ? workers : 1;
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
  profile?: MotionProfile | undefined;
  /**
   * Worker threads for composition. `auto` (default) uses a bounded pool for
   * long exports; `1` keeps composition on the calling thread. Output pixels,
   * order, timing and format are identical for every value.
   */
  workers?: ComposeWorkers | undefined;
  /** Video encoder: software (default), qsv, nvenc or opt-in auto with fallback. */
  encoder?: ExportEncoder | undefined;
  /** Test and qualification seam: override the hardware encoder probe. */
  encoderProbe?: EncoderProbe | undefined;
  /** Pre-resolved encoder choice from exportRun, so a probe runs only once. */
  resolvedEncoder?: ExportEncoderSelection | undefined;
  /** Called once on success with timing and frame-reuse counts. */
  onStats?: ((stats: ComposeStats) => void) | undefined;
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

export interface ComposeResult {
  /** Encoded media duration: rendered frames at the output rate. */
  durationMs: number;
  renderedFrames: number;
  width: number;
  height: number;
  fps: number;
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

const TAIL_MS = 1_200;

/**
 * Everything one output frame can depend on that is fixed for a composition.
 * It is plain data: the same object drives the calling thread and the worker
 * threads, so every worker draws with exactly the same code and inputs.
 */
export interface PreparedCompose {
  runDir: string;
  /** Application frames in presentation order, as composition uses them. */
  frames: CapturedFrame[];
  viewport: ViewportSize;
  layout: StageLayout;
  theme: Theme;
  caption: string;
  profile: MotionProfile;
  cameraKeyframes: CameraKeyframe[];
  cursorPlan: CursorPlan;
  ripples: ClickRipple[];
  appearance?: StageAppearance | undefined;
  elements: ResolvedPresentationElement[];
  brand?: Brand | undefined;
}

export interface RenderedFrame {
  /** Raw premultiplied RGBA pixels, ready for FFmpeg's rawvideo input. */
  buffer: Uint8Array;
  /** Source frame file drawn, or null before the first captured frame. */
  sourceFile: string | null;
  /** Time spent decoding the source image, when a new one was needed. */
  decodeMs: number;
  /** Time spent drawing and copying the frame's pixels. */
  drawMs: number;
}

/**
 * A stateful frame renderer: one canvas, and the last decoded source image.
 * Output frames move forward in time, so only the current source image has to
 * stay decoded. Used directly for single-thread composition and inside each
 * worker thread, never duplicated.
 */
export function createFrameRenderer(prepared: PreparedCompose): {
  render: (tMs: number) => Promise<RenderedFrame>;
} {
  const canvas = createCanvas(prepared.layout.stage.width, prepared.layout.stage.height);
  const context = canvas.getContext('2d');
  const layers = createStageLayers(prepared.layout, prepared.theme, prepared.appearance);
  let currentImage: Awaited<ReturnType<typeof loadImage>> | null = null;
  let decodedFile: string | null = null;
  return {
    async render(tMs: number): Promise<RenderedFrame> {
      const source = compositionFrameAt(prepared.frames, tMs);
      let decodeMs = 0;
      if (source && source.file !== decodedFile) {
        const decodeStarted = performance.now();
        currentImage = await loadImage(readFileSync(join(prepared.runDir, 'frames', source.file)));
        decodedFile = source.file;
        decodeMs = performance.now() - decodeStarted;
      }
      const drawStarted = performance.now();
      drawStage(context, {
        image: source ? currentImage : null,
        layout: prepared.layout,
        viewport: prepared.viewport,
        tMs,
        theme: prepared.theme,
        caption: prepared.caption,
        profile: prepared.profile,
        cameraKeyframes: prepared.cameraKeyframes,
        cursorPlan: prepared.cursorPlan,
        ripples: prepared.ripples,
        layers,
        ...(prepared.appearance ? { appearance: prepared.appearance } : {}),
        ...(prepared.elements.length > 0 ? { elements: prepared.elements } : {}),
        ...(prepared.brand ? { brand: prepared.brand } : {}),
      });
      // The stage starts with an opaque full-frame background, so every pixel
      // is opaque and the canvas's stored (premultiplied) RGBA bytes are
      // exactly what FFmpeg expects. The returned copy is consumed before the
      // next frame is drawn.
      const buffer = canvas.data();
      return {
        buffer,
        sourceFile: source?.file ?? null,
        decodeMs,
        drawMs: performance.now() - drawStarted,
      };
    },
  };
}

/** The cursor trail samples the cursor and camera this far back in time. */
const CURSOR_TRAIL_BACK_MS = [70, 140, 210] as const;

/**
 * The exact inputs that can change the pixels of one output frame: source
 * frame, camera pose, cursor pose, the cursor trail's own sampled moments,
 * active click ripple progress and every presentation element's opacity.
 * Everything else is fixed for a composition. Two consecutive frames with
 * the same signature are pixel-identical, so the previous raw RGBA buffer can
 * be sent to the encoder again instead of drawing and copying it.
 */
export function frameStateSignature(prepared: PreparedCompose, tMs: number): string {
  const { profile, cameraKeyframes, cursorPlan, ripples, elements } = prepared;
  const source = compositionFrameAt(prepared.frames, tMs);
  const camera = cameraAt(cameraKeyframes, tMs);
  const cursor = cursorAt(cursorPlan, tMs, profile);
  const parts: Array<string | number | null> = [
    source?.file ?? null,
    camera.zoom,
    camera.cx,
    camera.cy,
    cursor.x,
    cursor.y,
    cursor.opacity,
  ];
  if (profile.cursorAnimated) {
    for (const backMs of CURSOR_TRAIL_BACK_MS) {
      const pastAt = tMs - backMs;
      const past = cursorAt(cursorPlan, pastAt, profile);
      const pastCamera = cameraAt(cameraKeyframes, pastAt);
      parts.push(past.x, past.y, past.opacity, pastCamera.zoom, pastCamera.cx, pastCamera.cy);
    }
  }
  for (const element of elements) {
    parts.push(elementOpacity(element.startMs, element.endMs, tMs));
  }
  for (const ripple of ripples) {
    const elapsed = tMs - ripple.tMs;
    parts.push(elapsed >= 0 && elapsed <= profile.clickHighlightMs ? elapsed : null);
  }
  return JSON.stringify(parts);
}

/** Request a worker thread sends back; kept small and structured-cloneable. */
export interface ComposeWorkerRequest {
  id: number;
  tMs: number;
}

/** One rendered frame from a worker thread, or the error that stopped it. */
export interface ComposeWorkerResponse {
  id: number;
  buffer?: Uint8Array;
  error?: string;
  decodeMs?: number;
  drawMs?: number;
}

interface FrameResult {
  buffer: Uint8Array;
  decodeMs: number;
  drawMs: number;
}

interface PendingFrame {
  promise: Promise<FrameResult>;
  resolve: (frame: FrameResult) => void;
  reject: (error: Error) => void;
}

/** Bound for one worker frame: a stalled worker cannot hang an export forever. */
export const COMPOSE_FRAME_TIMEOUT_MS = 60_000;

interface FrameProducer {
  next: (frameIndex: number, signal?: AbortSignal | undefined) => Promise<Uint8Array>;
  close: () => Promise<void>;
}

/**
 * Wait for a frame promise, but stop waiting when the export is cancelled or
 * the frame exceeds its time bound. The producer's `close()` still terminates
 * the workers; this race is what gets control back to that cleanup.
 */
function awaitFrame<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(new Error('Export cancelled.'));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      finish(() => reject(new Error('Export cancelled.')));
    };
    const timer = setTimeout(() => {
      finish(() =>
        reject(new Error(`Composition frame timed out after ${Math.round(timeoutMs / 1_000)} s.`)),
      );
    }, timeoutMs);
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

/** Compose frames in order on the calling thread, reusing identical frames. */
function createSingleFrameProducer(
  prepared: PreparedCompose,
  frameMs: number,
  stats: ComposeStats,
): FrameProducer {
  const renderer = createFrameRenderer(prepared);
  let lastKey: string | null = null;
  let lastBuffer: Uint8Array | null = null;
  return {
    async next(frameIndex: number, signal?: AbortSignal): Promise<Uint8Array> {
      if (signal?.aborted) throw new Error('Export cancelled.');
      const tMs = frameIndex * frameMs;
      const key = frameStateSignature(prepared, tMs);
      if (lastBuffer && key === lastKey) {
        stats.framesReused += 1;
        return lastBuffer;
      }
      const started = performance.now();
      const frame = await renderer.render(tMs);
      if (signal?.aborted) throw new Error('Export cancelled.');
      stats.renderMs += performance.now() - started;
      stats.decodeMs += frame.decodeMs;
      stats.drawMs += frame.drawMs;
      stats.framesRendered += 1;
      lastKey = key;
      lastBuffer = frame.buffer;
      return frame.buffer;
    },
    close: async () => {},
  };
}

/**
 * Compose frames with a bounded worker pool. Frames are dispatched in order
 * to idle workers and consumed strictly in order, so output ordering and
 * pixels are identical to the single-thread path. The in-flight window is
 * bounded (two frames per worker) so raw RGBA memory stays predictable.
 */
function createParallelFrameProducer(
  prepared: PreparedCompose,
  totalFrames: number,
  frameMs: number,
  workerCount: number,
  stats: ComposeStats,
): FrameProducer {
  const workerUrl = new URL('./compose-worker.js', import.meta.url);
  type Slot = {
    worker: Worker;
    requestId: number | null;
    index: number | null;
  };
  const slots: Slot[] = [];
  try {
    for (let index = 0; index < workerCount; index += 1) {
      slots.push({
        worker: new Worker(workerUrl, { workerData: prepared }),
        requestId: null,
        index: null,
      });
    }
  } catch (error) {
    // A partial construction must not leak already-started workers.
    for (const slot of slots) void slot.worker.terminate();
    throw error;
  }
  const pending = new Map<number, PendingFrame>();
  const reuse = new Uint8Array(totalFrames);
  const maxAhead = workerCount * 2;
  let planIndex = 0;
  let nextRequestId = 1;
  let lastPlannedKey: string | null = null;
  let lastBuffer: Uint8Array | null = null;
  let failure: Error | null = null;
  let closed = false;

  const fail = (error: Error): void => {
    failure ??= error;
    for (const entry of pending.values()) entry.reject(failure);
    pending.clear();
  };

  const pump = (): void => {
    // Bound each planning burst: a long static hold can mark many frames as
    // reused without pending growth, so cap the steps per call and let
    // `next()` call pump again as it consumes frames.
    let planned = 0;
    while (
      !failure &&
      !closed &&
      planIndex < totalFrames &&
      pending.size < maxAhead &&
      planned < maxAhead
    ) {
      const slot = slots.find((candidate) => candidate.requestId === null);
      if (!slot) return;
      const index = planIndex;
      const key = frameStateSignature(prepared, index * frameMs);
      const identical = index > 0 && key === lastPlannedKey;
      lastPlannedKey = key;
      reuse[index] = identical ? 1 : 0;
      planIndex += 1;
      planned += 1;
      if (identical) continue;
      const requestId = nextRequestId;
      nextRequestId += 1;
      let resolveFrame: (frame: FrameResult) => void = () => {};
      let rejectFrame: (error: Error) => void = () => {};
      const promise = new Promise<FrameResult>((resolve, reject) => {
        resolveFrame = resolve;
        rejectFrame = reject;
      });
      // A later frame's promise may never be awaited after an earlier failure.
      promise.catch(() => {});
      pending.set(index, { promise, resolve: resolveFrame, reject: rejectFrame });
      slot.requestId = requestId;
      slot.index = index;
      const request: ComposeWorkerRequest = { id: requestId, tMs: index * frameMs };
      try {
        slot.worker.postMessage(request);
      } catch (error) {
        fail(
          new Error(
            `Could not send a frame to a composition worker: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
        return;
      }
    }
  };

  const settleRequest = (slot: Slot, response: ComposeWorkerResponse): void => {
    if (closed || slot.requestId !== response.id) return;
    const index = slot.index;
    slot.requestId = null;
    slot.index = null;
    if (response.error !== undefined) {
      fail(new Error(`Composition worker failed: ${response.error}`));
      return;
    }
    const entry = index === null ? undefined : pending.get(index);
    if (!entry || !response.buffer) {
      fail(new Error('Composition worker returned an incomplete frame.'));
      return;
    }
    const received = response.buffer;
    // The worker usually transfers its buffer, so this view owns its memory
    // and costs no copy; a fallback clone is also accepted here.
    const buffer = Buffer.from(received.buffer, received.byteOffset, received.byteLength);
    entry.resolve({ buffer, decodeMs: response.decodeMs ?? 0, drawMs: response.drawMs ?? 0 });
    pump();
  };

  for (const slot of slots) {
    slot.worker.on('message', (message: unknown) => {
      try {
        settleRequest(slot, message as ComposeWorkerResponse);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
    slot.worker.on('error', (error: Error) => {
      if (!closed) fail(error instanceof Error ? error : new Error(String(error)));
    });
    slot.worker.on('exit', (code: number) => {
      if (closed) return;
      // An exit while we own the worker is always unexpected, even when idle
      // with code 0: the slot would otherwise stay marked idle forever.
      fail(new Error(`Composition worker exited unexpectedly (code ${code}).`));
    });
  }

  return {
    async next(frameIndex: number, signal?: AbortSignal): Promise<Uint8Array> {
      while (!failure && planIndex <= frameIndex) {
        pump();
        if (planIndex > frameIndex || failure) break;
        const waiting = pending.values().next().value;
        if (!waiting) {
          fail(new Error('Composition scheduler made no progress.'));
          break;
        }
        try {
          await awaitFrame(waiting.promise, signal, COMPOSE_FRAME_TIMEOUT_MS);
        } catch (error) {
          // A recorded worker failure is rethrown below; cancellation and a
          // frame timeout abort immediately and let `close()` clean up.
          if (!failure) throw error;
        }
        if (signal?.aborted) throw new Error('Export cancelled.');
      }
      if (failure) throw failure;
      if (reuse[frameIndex] === 1) {
        if (!lastBuffer) throw new Error('Composition reused a frame without a previous buffer.');
        stats.framesReused += 1;
        return lastBuffer;
      }
      const entry = pending.get(frameIndex);
      if (!entry) throw new Error(`Composition scheduler lost frame ${frameIndex}.`);
      const started = performance.now();
      let frame: FrameResult;
      try {
        frame = await awaitFrame(entry.promise, signal, COMPOSE_FRAME_TIMEOUT_MS);
      } catch (error) {
        if (failure) throw failure;
        throw error;
      }
      stats.renderMs += performance.now() - started;
      pending.delete(frameIndex);
      stats.framesRendered += 1;
      stats.decodeMs += frame.decodeMs;
      stats.drawMs += frame.drawMs;
      lastBuffer = frame.buffer;
      pump();
      return frame.buffer;
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      for (const entry of pending.values()) entry.reject(new Error('Composition closed.'));
      pending.clear();
      await Promise.all(slots.map((slot) => slot.worker.terminate()));
    },
  };
}

function createFrameProducer(
  prepared: PreparedCompose,
  totalFrames: number,
  frameMs: number,
  workerCount: number,
  stats: ComposeStats,
): FrameProducer {
  return workerCount > 1
    ? createParallelFrameProducer(prepared, totalFrames, frameMs, workerCount, stats)
    : createSingleFrameProducer(prepared, frameMs, stats);
}

export async function composeVideo(options: ComposeOptions): Promise<ComposeResult> {
  if (options.signal?.aborted) throw new Error('Export cancelled.');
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
  // Encoder selection happens before frame work: an explicit unavailable
  // hardware encoder fails here instead of after minutes of composition.
  const encoderSelection =
    options.resolvedEncoder ??
    selectExportEncoder(options.encoder, format, {
      ...(options.encoderProbe ? { probe: options.encoderProbe } : {}),
    });
  const layout = stageLayout(stage, timeline.viewport, { radius: options.appearance?.radius });
  const orderedFrames = applicationFrames(orderFramesForComposition(frames), timeline);
  const firstFrame = orderedFrames[0];
  if (!firstFrame) {
    throw new Error(
      frames.length === 0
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
  const durationMs = Math.max(
    1_000,
    Math.round(timeline.endedAtMs + TAIL_MS),
    Math.round(lastFrameMs + TAIL_MS),
  );
  const totalFrames = Math.ceil(durationMs / frameMs);
  if (format === 'gif' && durationMs > GIF_LIMITS.maxDurationMs) {
    throw new Error(
      `GIF export is limited to ${GIF_LIMITS.maxDurationMs / 1_000}s; this run is ${(durationMs / 1_000).toFixed(1)}s. Export MP4 or WebM instead.`,
    );
  }
  const theme = THEMES[options.theme ?? 'dark'];
  const viewport = timeline.viewport;
  // Resolve once: an end-anchored card needs the final composition length.
  const elements =
    options.elements && options.elements.length > 0
      ? resolvePresentationElements(options.elements, durationMs)
      : [];

  const profile = options.profile ?? DEFAULT_MOTION_PROFILE;
  // Per-step keyframes refine the planned motion; without any, both plans are
  // returned unchanged (ADR 0004).
  const planned = applyKeyframeMotion(
    timeline.events,
    planCamera(timeline.events, viewport, profile),
    planCursor(timeline.events, viewport, profile),
    viewport,
    profile,
  );
  const cameraKeyframes = planned.camera;
  const cursorPlan = planned.cursor;
  const ripples = clickRipples(timeline.events);
  const caption = new URL(timelineCaptionUrl(timeline)).host;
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

  const prepared: PreparedCompose = {
    runDir,
    frames: orderedFrames,
    viewport,
    layout,
    theme,
    caption,
    profile,
    cameraKeyframes,
    cursorPlan,
    ripples,
    ...(options.appearance ? { appearance: options.appearance } : {}),
    elements,
    ...(options.brand ? { brand: options.brand } : {}),
  };
  const stats: ComposeStats = {
    outputFrames: totalFrames,
    passes: gifTwoPass ? 2 : 1,
    framesRendered: 0,
    framesReused: 0,
    decodeMs: 0,
    drawMs: 0,
    renderMs: 0,
    writeMs: 0,
    workers: 1,
    encoder: encoderCodecName(format, encoderSelection.encoder),
    ...(encoderSelection.fallbackReason
      ? { encoderFallback: encoderSelection.fallbackReason }
      : {}),
  };
  const workerCount = resolveComposeWorkers(options.workers, totalFrames, {
    stage,
    format,
    quality: options.quality ?? 'balanced',
  });
  stats.workers = workerCount;

  /** Render one ordered pass of output frames into an encoder. */
  const renderPass = async (
    target: Encoder,
    reportProgress: (frameIndex: number, frames: number) => void,
  ): Promise<void> => {
    const producer = createFrameProducer(prepared, totalFrames, frameMs, workerCount, stats);
    try {
      for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
        if (options.signal?.aborted) throw new Error('Export cancelled.');
        const buffer = await producer.next(frameIndex, options.signal);
        const writeStarted = performance.now();
        await writeToStream(target.stdin, buffer);
        stats.writeMs += performance.now() - writeStarted;
        reportProgress(frameIndex, totalFrames);
      }
      target.stdin.end();
      await target.done;
    } finally {
      await producer.close();
    }
  };

  interface Encoder {
    process: ReturnType<typeof spawn>;
    stdin: Writable;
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
      await renderPass(palette, (frameIndex, frames) => {
        if (frameIndex % 15 === 0) options.onProgress?.((frameIndex / frames) * 0.5);
      });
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
      await renderPass(encoder, (frameIndex, frames) => {
        if (frameIndex % 15 === 0) options.onProgress?.(0.5 + (frameIndex / frames) * 0.5);
      });
    } else {
      encoder = startEncoder([
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        ...rawInput,
        ...encoderArgs(format, options.quality, encoderSelection.encoder),
        partialPath,
      ]);
      await renderPass(encoder, (frameIndex, frames) => {
        if (frameIndex % 15 === 0) options.onProgress?.(frameIndex / frames);
      });
    }
  } catch (error) {
    // Close FFmpeg's stdin before signalling it. On Linux FFmpeg can keep
    // waiting on an open stdin pipe after SIGTERM, so killing only the process
    // made cancellation hang until the pipe was destroyed. Destroying stdin
    // also makes the encoder exit promptly when it is blocked reading frames.
    encoder?.stdin.destroy();
    encoder?.process.kill();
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
    const failure = options.signal?.aborted || !streamError ? error : (encoderError ?? error);
    if (
      encoderSelection.encoder !== 'software' &&
      streamError &&
      options.signal?.aborted !== true
    ) {
      const reason = failure instanceof Error ? failure.message : String(failure);
      throw new Error(
        `Hardware encoder ${encoderCodecName(format, encoderSelection.encoder)} failed: ${reason}. Use --encoder software or --encoder auto.`,
        { cause: error },
      );
    }
    throw failure;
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
  options.onStats?.(stats);
  return {
    // The actual encoded length is the rendered frame count at the output
    // rate, not the planned duration (which the frame count can exceed by
    // up to one frame).
    durationMs: (totalFrames * 1_000) / fps,
    renderedFrames: totalFrames,
    width: stage.width,
    height: stage.height,
    fps,
  };
}

export interface DrawState {
  /** Null before the first captured frame: nothing is invented. */
  image: Awaited<ReturnType<typeof loadImage>> | null;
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
  /** Pre-rendered static stage layers; absent draws them directly. */
  layers?: StageLayers | undefined;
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
  const { page, scale: designScale } = layout;

  if (state.layers) {
    // The cached layer already contains the background, shadow and backdrop.
    ctx.drawImage(state.layers.chrome, 0, 0);
  } else {
    drawStageChrome(ctx, layout, theme, state.appearance);
  }

  const camera = cameraAt(state.cameraKeyframes, tMs);
  const transform = stageTransform(viewport, camera, page);
  const { scale, cx, cy } = transform;

  const toScreen = (x: number, y: number): Point => stagePoint(transform, page, x, y);

  ctx.save();
  roundedRect(ctx, page.x, page.y, page.width, page.height, layout.cornerRadius);
  ctx.clip();

  if (image) {
    ctx.save();
    ctx.translate(page.x + page.width / 2, page.y + page.height / 2);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);
    ctx.drawImage(image, 0, 0, viewport.width, viewport.height);
    ctx.restore();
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
  ctx.fillText(state.caption, page.x, layout.captionY);
  ctx.textAlign = 'right';
  ctx.fillText('Made with Journey', page.x + page.width, layout.captionY);
  ctx.textAlign = 'left';
}

export interface StageLayers {
  /**
   * The stage background and the window chrome (shadow and page backdrop),
   * pre-rendered once because they do not change between frames. Blitting the
   * bitmap is pixel-identical to drawing the gradients and shadow each frame
   * and removes their per-frame rasterization cost.
   */
  readonly chrome: Canvas;
}

/** Pre-render the static stage layers for one composition. */
export function createStageLayers(
  layout: StageLayout,
  theme: Theme,
  appearance?: StageAppearance | undefined,
): StageLayers {
  const canvas = createCanvas(layout.stage.width, layout.stage.height);
  const context = canvas.getContext('2d');
  drawStageChrome(context, layout, theme, appearance);
  return { chrome: canvas };
}

/** Draw the stage background followed by the window shadow and backdrop. */
function drawStageChrome(
  ctx: SKRSContext2D,
  layout: StageLayout,
  theme: Theme,
  appearance?: StageAppearance | undefined,
): void {
  const { stage, page, scale: designScale } = layout;
  drawStageBackground(ctx, stage, theme, appearance?.background ?? 'theme', designScale);
  ctx.save();
  ctx.shadowColor = theme.shadow;
  ctx.shadowBlur = 70 * designScale;
  ctx.shadowOffsetY = 26 * designScale;
  roundedRect(ctx, page.x, page.y, page.width, page.height, layout.cornerRadius);
  ctx.fillStyle = theme.pageBackdrop;
  ctx.fill();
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
    const scale = state.layout.overlayScale;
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
    const scale = state.layout.overlayScale;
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
          radius: (4.6 - index * 1.1) * state.layout.overlayScale,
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
    const radius = 5 * state.layout.overlayScale;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = state.theme.accent;
    ctx.globalAlpha = cursor.opacity;
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.lineWidth = Math.max(1, state.layout.overlayScale);
    ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }

  ctx.save();
  ctx.translate(point.x, point.y);
  ctx.scale(1.15 * state.layout.overlayScale, 1.15 * state.layout.overlayScale);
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

function elementFont(state: DrawState, sizePx: number, weight = 600): string {
  const family =
    state.brand?.font === 'serif'
      ? 'Georgia, "Times New Roman", serif'
      : state.brand?.font === 'mono'
        ? 'Consolas, "Courier New", monospace'
        : '"Segoe UI", system-ui, sans-serif';
  return `${weight} ${Math.max(8, Math.round(sizePx * state.layout.overlayScale))}px ${family}`;
}

function accentOf(state: DrawState): string {
  return state.brand?.accent ?? state.theme.accent;
}

/**
 * Whether the stage actually behind the elements is dark. The appearance can
 * pin the background independently of the theme, and overlay contrast must
 * follow what is drawn, not what the theme is called.
 */
function isDarkStage(state: DrawState): boolean {
  const background = state.appearance?.background;
  if (background === 'light') return false;
  if (background === 'dark') return true;
  return state.theme.dark;
}

function inkOf(state: DrawState): string {
  return isDarkStage(state) ? '#f8fafc' : '#0f172a';
}

function mutedInkOf(state: DrawState): string {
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
  const { stage, overlayScale: scale } = state.layout;
  switch (element.kind) {
    case 'title':
    case 'end': {
      ctx.fillStyle = isDarkStage(state) ? 'rgba(3, 7, 12, 0.82)' : 'rgba(248, 250, 252, 0.92)';
      ctx.fillRect(0, 0, stage.width, stage.height);
      const maxWidth = stage.width * 0.86;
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
      const cx = clamp(
        stage.width * (element.x ?? 0.5),
        widest / 2 + 24 * scale,
        stage.width - widest / 2 - 24 * scale,
      );
      const blockHeight = headingLines.length * lineHeight + (subtitle ? 34 * scale : 0);
      const top = stage.height * (element.y ?? 0.5) - blockHeight / 2;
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
      const text = truncateText(ctx, element.text, stage.width * 0.5);
      const height = 30 * scale;
      const width = ctx.measureText(text).width + 34 * scale;
      const x = clamp(stage.width * (element.x ?? 0.04), 0, stage.width - width);
      const y = clamp(stage.height * (element.y ?? 0.06), 0, stage.height - height);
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
      ctx.font = elementFont(state, 18, 500);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const text = truncateText(ctx, element.text, stage.width * 0.86 - 30 * scale);
      const width = Math.min(stage.width * 0.86, ctx.measureText(text).width + 30 * scale);
      const cx = clamp(stage.width * (element.x ?? 0.5), width / 2, stage.width - width / 2);
      const y = clamp(stage.height * (element.y ?? 0.87), 17 * scale, stage.height - 17 * scale);
      scrim(ctx, state, cx - width / 2, y - 17 * scale, width, 34 * scale, 8 * scale, 0.66);
      ctx.fillStyle = inkOf(state);
      ctx.fillText(text, cx, y);
      break;
    }
    case 'lower-third': {
      const maxTextWidth = stage.width * 0.5 - 34 * scale;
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
      const x = clamp(stage.width * (element.x ?? 0.05), 0, stage.width - width);
      const y = clamp(stage.height * (element.y ?? 0.78), 0, stage.height - height);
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
      const text = truncateText(ctx, element.text, stage.width * 0.4);
      const width = ctx.measureText(text).width + 26 * scale;
      const height = 30 * scale;
      // Keep the bubble, its rounded border and its text padding fully inside
      // the frame. A callout placed at x: 0 / y: 1 (lower-left) previously put
      // the stroke on the canvas edge, clipping the left and bottom borders.
      const inset = Math.max(4 * scale, 4);
      const maxX = Math.max(inset, stage.width - width - inset);
      const maxY = Math.max(inset, stage.height - height - inset);
      const x = clamp(stage.width * (element.x ?? 0.5), inset, maxX);
      const y = clamp(stage.height * (element.y ?? 0.3), inset, maxY);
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
      const x = clamp(stage.width * (element.x ?? 0.5), radius, stage.width - radius);
      const y = clamp(stage.height * (element.y ?? 0.5), radius, stage.height - radius);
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
  const text = brand?.logo?.text ?? brand?.name;
  if (!text) return;
  const position = brand?.logo?.position ?? 'top-right';
  const { stage, overlayScale: scale } = state.layout;
  const pad = 22 * scale;
  ctx.font = elementFont(state, 13, 600);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const width = ctx.measureText(text).width;
  const x = position.endsWith('left') ? pad : stage.width - width - pad;
  const y = position.startsWith('top') ? pad + 6 * scale : stage.height - pad;
  ctx.fillStyle = accentOf(state);
  ctx.fillRect(x - 9 * scale, y - 2.5 * scale, 5 * scale, 5 * scale);
  ctx.fillStyle = state.theme.caption;
  ctx.fillText(text, x, y);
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

function writeToStream(stream: NodeJS.WritableStream, buffer: Uint8Array): Promise<void> {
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
