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
import { existsSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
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

function encoderArgs(format: VideoFormat): string[] {
  switch (format) {
    case 'webm':
      return [
        '-an',
        '-c:v',
        'libvpx-vp9',
        '-b:v',
        '0',
        '-crf',
        '32',
        '-row-mt',
        '1',
        '-cpu-used',
        '2',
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
        'medium',
        '-crf',
        '18',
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

export interface ComposeOptions {
  runDir: string;
  frames: CapturedFrame[];
  timeline: Timeline;
  outputPath: string;
  /** Container to encode. Defaults to the output path's extension, then MP4. */
  format?: VideoFormat;
  theme?: ThemeName;
  fps?: number;
  /** Output canvas size; the application viewport is independent of it. */
  stage?: StageSize;
  /** Optional stage and cursor appearance; absent fields keep the default look. */
  appearance?: StageAppearance | undefined;
  profile?: MotionProfile | undefined;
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

  const canvas = createCanvas(stage.width, stage.height);
  const context = canvas.getContext('2d');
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
    `${stage.width}x${stage.height}`,
    '-framerate',
    String(fps),
    '-i',
    '-',
    ...encoderArgs(format),
    partialPath,
  ]);

  const stderr: string[] = [];
  ffmpeg.stderr.on('data', (chunk: Buffer) => {
    stderr.push(chunk.toString());
    if (stderr.length > 200) stderr.shift();
  });
  // A dying encoder also errors the stdin stream; the write callback reports
  // it and `finished` carries the real FFmpeg message, so this event must not
  // crash the process as an unhandled 'error'.
  ffmpeg.stdin.on('error', () => {});

  const finished = new Promise<void>((resolve, reject) => {
    ffmpeg.on('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'ENOENT' ? new Error('FFmpeg is not installed or not on PATH.') : error,
      );
    });
    ffmpeg.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg exited with code ${code}: ${stderr.join('').slice(-4_000)}`));
      }
    });
  });

  let currentImage: Awaited<ReturnType<typeof loadImage>> | null = null;
  let decodedFile: string | null = null;

  try {
    for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
      if (options.signal?.aborted) throw new Error('Export cancelled.');

      const t = frameIndex * frameMs;
      const source = sourceFrameAt(orderedFrames, t);
      if (source && source.file !== decodedFile) {
        currentImage = await loadImage(readFileSync(join(runDir, 'frames', source.file)));
        decodedFile = source.file;
      }

      drawStage(context, {
        image: source ? currentImage : null,
        layout,
        viewport,
        tMs: t,
        theme,
        caption,
        profile,
        cameraKeyframes,
        cursorPlan,
        ripples,
        ...(options.appearance ? { appearance: options.appearance } : {}),
      });

      // The stage starts with an opaque full-frame background, so every pixel
      // is opaque and the canvas's stored (premultiplied) RGBA bytes are
      // exactly what FFmpeg expects. This avoids a per-frame getImageData
      // copy; the buffer is consumed before the next frame is drawn.
      await writeToStream(ffmpeg.stdin, canvas.data());

      if (frameIndex % 15 === 0) options.onProgress?.(frameIndex / totalFrames);
    }

    ffmpeg.stdin.end();
    await finished;
  } catch (error) {
    ffmpeg.kill();
    // The close handler rejects; consume it so the original error is the one
    // the caller sees instead of an unhandled rejection.
    const encoderError = await finished.then(
      () => null,
      (reason: unknown) => reason,
    );
    try {
      if (existsSync(partialPath)) unlinkSync(partialPath);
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

  ctx.fillStyle = theme.caption;
  ctx.font = `500 ${layout.captionFontPx}px "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(state.caption, page.x, layout.captionY);
  ctx.textAlign = 'right';
  ctx.fillText('Made with Journey', page.x + page.width, layout.captionY);
  ctx.textAlign = 'left';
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
