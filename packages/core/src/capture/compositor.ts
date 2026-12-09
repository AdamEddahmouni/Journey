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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import {
  cameraAt,
  clamp,
  clickRipples,
  cursorAt,
  DEFAULT_MOTION_PROFILE,
  planCamera,
  planCursor,
  type CameraKeyframe,
  type ClickRipple,
  type CursorKeyframe,
  type MotionProfile,
} from '../motion/index.js';
import type { Timeline, ViewportSize } from '../timeline.js';
import type { CapturedFrame } from './index.js';

export type ThemeName = 'light' | 'dark';

export interface ComposeOptions {
  runDir: string;
  frames: CapturedFrame[];
  timeline: Timeline;
  outputPath: string;
  theme?: ThemeName;
  fps?: number;
  profile?: MotionProfile | undefined;
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

export interface ComposeResult {
  durationMs: number;
  renderedFrames: number;
}

interface Theme {
  bgTop: string;
  bgBottom: string;
  glow: string;
  pageBackdrop: string;
  windowBorder: string;
  shadow: string;
  caption: string;
  accent: string;
}

const THEMES: Record<ThemeName, Theme> = {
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

const STAGE = { width: 1920, height: 1080 } as const;
/** 16:9 page area with an even margin on the stage. */
const PAGE = { x: 64, y: 36, width: 1792, height: 1008 } as const;
const TAIL_MS = 1_200;

export async function composeVideo(options: ComposeOptions): Promise<ComposeResult> {
  const { runDir, frames, timeline, outputPath } = options;
  const fps = options.fps ?? 30;
  const frameMs = 1000 / fps;
  const durationMs = Math.max(1_000, Math.round(timeline.endedAtMs + TAIL_MS));
  const totalFrames = Math.ceil(durationMs / frameMs);
  const theme = THEMES[options.theme ?? 'dark'];
  const viewport = timeline.viewport;

  const firstFrame = frames[0];
  if (!firstFrame) {
    throw new Error('No captured frames to compose.');
  }

  const canvas = createCanvas(STAGE.width, STAGE.height);
  const context = canvas.getContext('2d');
  const profile = options.profile ?? DEFAULT_MOTION_PROFILE;
  const cameraKeyframes = planCamera(timeline.events, viewport, profile);
  const cursorKeyframes = planCursor(timeline.events, viewport);
  const ripples = clickRipples(timeline.events);
  const caption = new URL(timelineCaptionUrl(timeline)).host;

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
    `${STAGE.width}x${STAGE.height}`,
    '-framerate',
    String(fps),
    '-i',
    '-',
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
    outputPath,
  ]);

  const stderr: string[] = [];
  ffmpeg.stderr.on('data', (chunk: Buffer) => {
    stderr.push(chunk.toString());
    if (stderr.length > 200) stderr.shift();
  });

  const finished = new Promise<void>((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg exited with code ${code}: ${stderr.join('').slice(-4_000)}`));
      }
    });
  });

  let nextFrameIndex = 0;
  let currentImage: Awaited<ReturnType<typeof loadImage>> | null = null;
  let decodedFile: string | null = null;

  try {
    for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
      if (options.signal?.aborted) throw new Error('Export cancelled.');

      const t = frameIndex * frameMs;
      while (nextFrameIndex < frames.length && frames[nextFrameIndex]!.tMs <= t) {
        nextFrameIndex += 1;
      }
      const source = frames[Math.max(0, nextFrameIndex - 1)] ?? firstFrame;
      if (source.file !== decodedFile) {
        currentImage = await loadImage(readFileSync(join(runDir, 'frames', source.file)));
        decodedFile = source.file;
      }

      drawStage(context, {
        image: currentImage!,
        viewport,
        tMs: t,
        theme,
        caption,
        profile,
        cameraKeyframes,
        cursorKeyframes,
        ripples,
      });

      const pixels = context.getImageData(0, 0, STAGE.width, STAGE.height).data;
      await writeToStream(
        ffmpeg.stdin,
        Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength),
      );

      if (frameIndex % 15 === 0) options.onProgress?.(frameIndex / totalFrames);
    }

    ffmpeg.stdin.end();
    await finished;
  } catch (error) {
    ffmpeg.kill();
    throw error;
  }

  options.onProgress?.(1);
  return { durationMs, renderedFrames: totalFrames };
}

interface DrawState {
  image: Awaited<ReturnType<typeof loadImage>>;
  viewport: ViewportSize;
  tMs: number;
  theme: Theme;
  caption: string;
  profile: MotionProfile;
  cameraKeyframes: CameraKeyframe[];
  cursorKeyframes: CursorKeyframe[];
  ripples: ClickRipple[];
}

function drawStage(ctx: SKRSContext2D, state: DrawState): void {
  const { image, viewport, tMs, theme } = state;

  const background = ctx.createLinearGradient(0, 0, 0, STAGE.height);
  background.addColorStop(0, theme.bgTop);
  background.addColorStop(1, theme.bgBottom);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, STAGE.width, STAGE.height);

  const glow = ctx.createRadialGradient(STAGE.width / 2, -240, 80, STAGE.width / 2, -240, 1_400);
  glow.addColorStop(0, theme.glow);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, STAGE.width, STAGE.height);

  const camera = cameraAt(state.cameraKeyframes, tMs);
  const scale = (PAGE.width / viewport.width) * camera.zoom;
  const halfWidth = viewport.width / (2 * camera.zoom);
  const halfHeight = viewport.height / (2 * camera.zoom);
  const cx = clamp(camera.cx, halfWidth, viewport.width - halfWidth);
  const cy = clamp(camera.cy, halfHeight, viewport.height - halfHeight);

  // Window shadow and backdrop.
  ctx.save();
  ctx.shadowColor = theme.shadow;
  ctx.shadowBlur = 70;
  ctx.shadowOffsetY = 26;
  roundedRect(ctx, PAGE.x, PAGE.y, PAGE.width, PAGE.height, 16);
  ctx.fillStyle = theme.pageBackdrop;
  ctx.fill();
  ctx.restore();

  const toScreen = (x: number, y: number): { x: number; y: number } => ({
    x: PAGE.x + PAGE.width / 2 + (x - cx) * scale,
    y: PAGE.y + PAGE.height / 2 + (y - cy) * scale,
  });

  ctx.save();
  roundedRect(ctx, PAGE.x, PAGE.y, PAGE.width, PAGE.height, 16);
  ctx.clip();

  ctx.save();
  ctx.translate(PAGE.x + PAGE.width / 2, PAGE.y + PAGE.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-cx, -cy);
  ctx.drawImage(image, 0, 0, viewport.width, viewport.height);
  ctx.restore();

  drawTargetHighlights(ctx, state, toScreen);
  drawRipples(ctx, state, toScreen);
  drawCursor(ctx, state, toScreen);

  ctx.restore();

  roundedRect(ctx, PAGE.x, PAGE.y, PAGE.width, PAGE.height, 16);
  ctx.strokeStyle = theme.windowBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = theme.caption;
  ctx.font = '500 16px "Segoe UI", system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(state.caption, PAGE.x, 1_062);
  ctx.textAlign = 'right';
  ctx.fillText('Made with Journey', PAGE.x + PAGE.width, 1_062);
  ctx.textAlign = 'left';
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
    ctx.globalAlpha = (1 - progress) * 0.9;
    ctx.strokeStyle = state.theme.accent;
    ctx.lineWidth = 2;
    roundedRect(
      ctx,
      topLeft.x - 4,
      topLeft.y - 4,
      bottomRight.x - topLeft.x + 8,
      bottomRight.y - topLeft.y + 8,
      8,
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
    ctx.beginPath();
    ctx.arc(point.x, point.y, 10 + 30 * progress, 0, Math.PI * 2);
    ctx.strokeStyle = state.theme.accent;
    ctx.globalAlpha = (1 - progress) * 0.65;
    ctx.lineWidth = 3 * (1 - progress) + 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function drawCursor(
  ctx: SKRSContext2D,
  state: DrawState,
  toScreen: (x: number, y: number) => { x: number; y: number },
): void {
  const cursor = cursorAt(state.cursorKeyframes, state.tMs, state.profile);
  const point = toScreen(cursor.x, cursor.y);

  ctx.save();
  ctx.translate(point.x, point.y);
  ctx.scale(1.15, 1.15);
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
  return navigate && navigate.type === 'navigate' ? navigate.url : 'http://localhost';
}
