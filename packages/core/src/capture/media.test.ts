import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExportTimings, RunTimings } from '../timings.js';
import { exportRun } from '../replay/index.js';

/**
 * Media integration: a real FFmpeg encode of a synthetic run, checked with
 * ffprobe and a full decode. FFmpeg is an operational requirement of export,
 * not of `pnpm verify`, so the suite skips where it is not installed.
 */
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const directory = mkdtempSync(join(tmpdir(), 'journey-media-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

let runCounter = 0;

interface RunOptions {
  frameTimes: number[];
  endedAtMs: number;
  presentation?: { width: number; height: number; fps: number };
  /** Paint the first frame as the browser's blank white document. */
  blankOpeningFrame?: boolean;
  /** Timeline events, so composition can tell application frames from blanks. */
  events?: Array<Record<string, unknown>>;
}

/** A run directory as the recorder leaves it: real JPEG frames and manifests. */
async function makeRun(options: RunOptions): Promise<string> {
  runCounter += 1;
  const id = `run-${runCounter}`;
  const runDir = join(directory, id);
  const framesDir = join(runDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const frames = options.frameTimes.map((tMs, index) => {
    const canvas = createCanvas(1_920, 1_080);
    const context = canvas.getContext('2d');
    if (options.blankOpeningFrame && index === 0) {
      // The browser's default document: uniform white.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, 1_920, 1_080);
    } else {
      context.fillStyle = '#101820';
      context.fillRect(0, 0, 1_920, 1_080);
      context.fillStyle = ['#e4572e', '#17bebb', '#ffc914'][index % 3]!;
      context.fillRect(200 + index * 300, 300, 400, 300);
    }
    const file = `${String(index + 1).padStart(5, '0')}.jpg`;
    writeFileSync(join(framesDir, file), canvas.toBuffer('image/jpeg', 90));
    // Arrival is slightly later than presentation, as in a real capture.
    return { file, tMs: tMs + 5, presentedAtMs: tMs, width: 1_920, height: 1_080 };
  });
  writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames));
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      viewport: { width: 1_920, height: 1_080 },
      endedAtMs: options.endedAtMs,
      events: options.events ?? [],
    }),
  );
  const presentation = options.presentation ?? { width: 1_280, height: 720, fps: 30 };
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'Media test',
      target: { url: 'http://localhost:3000' },
      presentation: { ...presentation, theme: 'dark', motion: 'smooth' },
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
    }),
  );
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: frames.length,
      viewport: { width: 1_920, height: 1_080 },
    }),
  );
  return runDir;
}

interface Probe {
  streams?: Array<{
    codec_name?: string;
    codec_type?: string;
    width?: number;
    height?: number;
    r_frame_rate?: string;
    nb_frames?: string;
    duration?: string;
  }>;
  format?: { duration?: string; format_name?: string };
}

function probe(file: string): Probe {
  const result = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_name,codec_type,width,height,r_frame_rate,nb_frames,duration:format=format_name,duration',
      '-of',
      'json',
      file,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as Probe;
}

let extractedFrame = 0;

/** Decode one frame of the encoded video and read a pixel from it. */
async function framePixel(
  video: string,
  atSeconds: number,
  x: number,
  y: number,
): Promise<[number, number, number]> {
  extractedFrame += 1;
  const png = join(directory, `extracted-${extractedFrame}.png`);
  const extract = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-ss',
    String(atSeconds),
    '-i',
    video,
    '-frames:v',
    '1',
    '-y',
    png,
  ]);
  expect(extract.status).toBe(0);
  const image = await loadImage(readFileSync(png));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const data = context.getImageData(x, y, 1, 1).data;
  return [data[0]!, data[1]!, data[2]!];
}

describe.skipIf(!hasFfmpeg)('media export', () => {
  it('encodes the configured presentation size with matching metadata', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200, 400], endedAtMs: 600 });
    const output = await exportRun(runDir, { outputPath: join(runDir, 'demo.mp4') });

    const media = probe(output);
    const video = media.streams?.find((stream) => stream.codec_type === 'video');
    expect(video?.codec_name).toBe('h264');
    expect(video?.width).toBe(1_280);
    expect(video?.height).toBe(720);
    expect(video?.r_frame_rate).toBe('30/1');
    // 600 ms timeline + 1200 ms tail = 1800 ms = 54 frames at 30 fps.
    expect(Number(video?.nb_frames)).toBe(54);
    expect(Number(video?.duration)).toBeCloseTo(1.8, 2);
    expect(Number(media.format?.duration)).toBeCloseTo(1.8, 2);
    expect(media.streams?.some((stream) => stream.codec_type === 'audio')).toBe(false);

    // Complete decode, not just "the file exists".
    const decode = spawnSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'null', '-'], {
      encoding: 'utf8',
    });
    expect(decode.status).toBe(0);
    expect(decode.stderr.trim()).toBe('');

    const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as {
      status: string;
      video: string | null;
      durationMs: number | null;
      output?: { width: number; height: number; fps: number; frames: number };
      timings?: RunTimings;
    };
    // A capture-only run becomes completed once its video exists.
    expect(manifest.status).toBe('completed');
    expect(manifest.video).toBe('demo.mp4');
    expect(manifest.durationMs).toBeCloseTo(1_800, 5);
    expect(manifest.output).toEqual({ width: 1_280, height: 720, fps: 30, frames: 54 });
    expect(manifest.timings).toMatchObject({ cacheHit: false });
    expect(manifest.timings?.cacheMs).toBeGreaterThanOrEqual(0);
    expect(manifest.timings?.rebuildMs).toBeGreaterThanOrEqual(0);
    expect(manifest.timings?.renderMs).toBeGreaterThanOrEqual(0);
    expect(manifest.timings?.encodeMs).toBeGreaterThanOrEqual(0);
    expect(manifest.timings?.exportMs).toBeGreaterThanOrEqual(0);
  }, 60_000);

  it('draws an embedded brand logo image from the stored project', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const logoCanvas = createCanvas(48, 24);
    const logoContext = logoCanvas.getContext('2d');
    logoContext.fillStyle = '#ff00ff';
    logoContext.fillRect(0, 0, 48, 24);
    const image = `data:image/png;base64,${logoCanvas.toBuffer('image/png').toString('base64')}`;
    const projectPath = join(runDir, 'demo.journey.json');
    const project = JSON.parse(readFileSync(projectPath, 'utf8')) as {
      presentation: Record<string, unknown>;
    };
    project.presentation.brand = {
      name: 'Atlas',
      logo: { image, position: 'top-left' },
    };
    writeFileSync(projectPath, JSON.stringify(project));

    const output = await exportRun(runDir, {
      outputPath: join(runDir, 'logo.mp4'),
      cache: false,
    });
    expect(probe(output).streams?.[0]).toMatchObject({ width: 1_280, height: 720 });
    // At 1280x720 the top-left logo is 48x24 px at about (15, 19).
    const [red, green, blue] = await framePixel(output, 0.2, 30, 18);
    expect(red).toBeGreaterThan(200);
    expect(green).toBeLessThan(80);
    expect(blue).toBeGreaterThan(200);
  }, 60_000);

  it('never shows a blank frame captured before the first navigation', async () => {
    const runDir = await makeRun({
      frameTimes: [60, 450, 950],
      endedAtMs: 1_200,
      blankOpeningFrame: true,
      events: [{ type: 'navigate', tMs: 400, url: 'http://localhost:3000' }],
    });
    const output = await exportRun(runDir, { outputPath: join(runDir, 'demo.mp4') });
    // At 100 ms the stored blank frame would still be on screen if kept.
    const [red, green, blue] = await framePixel(output, 0.1, 640, 360);
    // The composed opening is the stage backdrop, never the white document.
    expect(red).toBeLessThan(40);
    expect(green).toBeLessThan(40);
    expect(blue).toBeLessThan(40);
  }, 60_000);

  it('encodes square and portrait presentation outputs at the requested stage', async () => {
    for (const stage of [
      { width: 1_080, height: 1_080 },
      { width: 1_080, height: 1_920 },
    ]) {
      const runDir = await makeRun({
        frameTimes: [0, 100],
        endedAtMs: 200,
        presentation: { ...stage, fps: 10 },
      });
      const output = await exportRun(runDir, { outputPath: join(runDir, 'demo.mp4') });
      const video = probe(output).streams?.find((stream) => stream.codec_type === 'video');
      // The stage is exactly what was requested: the 16:9 capture is fitted
      // inside it, never stretched to it.
      expect({ width: video?.width, height: video?.height }).toEqual(stage);
      const decode = spawnSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'null', '-'], {
        encoding: 'utf8',
      });
      expect(decode.status).toBe(0);
      expect(decode.stderr.trim()).toBe('');
    }
  }, 120_000);

  it('encodes WebM (VP9) with the configured size and a full decode', async () => {
    const runDir = await makeRun({ frameTimes: [0, 100], endedAtMs: 200 });
    const output = await exportRun(runDir, { format: 'webm' });
    expect(output.endsWith('.webm')).toBe(true);
    const media = probe(output);
    const video = media.streams?.find((stream) => stream.codec_type === 'video');
    expect(video?.codec_name).toBe('vp9');
    expect(video?.width).toBe(1_280);
    expect(video?.height).toBe(720);
    expect(media.format?.format_name).toContain('webm');
    const decode = spawnSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'null', '-'], {
      encoding: 'utf8',
    });
    expect(decode.status).toBe(0);
    expect(decode.stderr.trim()).toBe('');
  }, 60_000);

  it('encodes a limited GIF within its technical bounds', async () => {
    const runDir = await makeRun({
      frameTimes: [0, 100],
      endedAtMs: 200,
      presentation: { width: 640, height: 360, fps: 10 },
    });
    const output = await exportRun(runDir, { format: 'gif' });
    expect(output.endsWith('.gif')).toBe(true);
    const media = probe(output);
    expect(media.format?.format_name).toBe('gif');
    const video = media.streams?.find((stream) => stream.codec_type === 'video');
    expect(video?.codec_name).toBe('gif');
    expect(video?.width).toBe(640);
    expect(video?.height).toBe(360);
    const decode = spawnSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'null', '-'], {
      encoding: 'utf8',
    });
    expect(decode.status).toBe(0);
    expect(decode.stderr.trim()).toBe('');
  }, 60_000);

  it('rejects a GIF beyond its bounds and a conflicting output extension', async () => {
    const runDir = await makeRun({ frameTimes: [0], endedAtMs: 100 });
    await expect(exportRun(runDir, { format: 'gif' })).rejects.toThrow(/GIF export is limited/);
    await expect(
      exportRun(runDir, { format: 'gif', outputPath: join(runDir, 'conflict.webm') }),
    ).rejects.toThrow(/extension/);
  }, 60_000);

  it('refuses a GIF longer than its memory bound', async () => {
    // The one-pass palette holds every frame in memory: a long GIF is refused
    // instead of exhausting the machine.
    const runDir = await makeRun({
      frameTimes: [0, 40_000],
      endedAtMs: 40_000,
      presentation: { width: 640, height: 360, fps: 10 },
    });
    await expect(exportRun(runDir, { format: 'gif', fps: 10 })).rejects.toThrow(/limited to 30s/);
  }, 60_000);

  it('reports an encoder failure and leaves no output behind', async () => {
    const runDir = await makeRun({ frameTimes: [0], endedAtMs: 100 });
    const output = join(runDir, 'missing-directory', 'demo.mp4');
    await expect(exportRun(runDir, { outputPath: output })).rejects.toThrow(/FFmpeg/);
    expect(existsSync(output)).toBe(false);
    expect(existsSync(`${output}.part.mp4`)).toBe(false);
  }, 60_000);

  it('cancels without leaving a partial file', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const output = join(runDir, 'cancelled.mp4');
    const controller = new AbortController();
    controller.abort();
    await expect(
      exportRun(runDir, { outputPath: output, signal: controller.signal }),
    ).rejects.toThrow(/cancelled/i);
    expect(existsSync(output)).toBe(false);
    expect(existsSync(`${output}.part.mp4`)).toBe(false);
  }, 60_000);

  it('never replaces an existing export with a failed one', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const output = join(runDir, 'keep.mp4');
    await exportRun(runDir, { outputPath: output });
    const previous = readFileSync(output);

    const controller = new AbortController();
    controller.abort();
    await expect(
      exportRun(runDir, { outputPath: output, signal: controller.signal }),
    ).rejects.toThrow();
    expect(readFileSync(output)).toEqual(previous);
    expect(existsSync(`${output}.part.mp4`)).toBe(false);
  }, 120_000);

  it('reports the real cause when a frame file is missing', async () => {
    const runDir = await makeRun({ frameTimes: [0], endedAtMs: 100 });
    rmSync(join(runDir, 'frames', '00001.jpg'));
    // The decoder error explains the problem; the encoder error caused by
    // killing FFmpeg afterwards must not replace it.
    await expect(exportRun(runDir, { outputPath: join(runDir, 'demo.mp4') })).rejects.toThrow(
      /ENOENT|no such file/i,
    );
    expect(existsSync(join(runDir, 'demo.mp4'))).toBe(false);
  }, 60_000);

  it('refuses to compose a run without frames', async () => {
    const runDir = await makeRun({ frameTimes: [], endedAtMs: 500 });
    await expect(exportRun(runDir)).rejects.toThrow(/No captured frames/);
  }, 60_000);

  it('extends the media to cover a frame stamped after the timeline end', async () => {
    const runDir = await makeRun({ frameTimes: [0, 2_500], endedAtMs: 300 });
    const output = await exportRun(runDir, { outputPath: join(runDir, 'demo.mp4') });
    const media = probe(output);
    // max(timeline end, last frame) + 1200 ms tail = 3700 ms.
    expect(Number(media.format?.duration)).toBeCloseTo(3.7, 1);
  }, 60_000);

  it('encodes GIF identically through the one-pass and two-pass palettes', async () => {
    const runDir = await makeRun({
      frameTimes: [0, 200, 400],
      endedAtMs: 600,
      presentation: { width: 640, height: 360, fps: 10 },
    });
    const single = join(runDir, 'single.gif');
    const two = join(runDir, 'two.gif');
    const singleTimings: ExportTimings[] = [];
    const twoPassTimings: ExportTimings[] = [];
    await exportRun(runDir, {
      outputPath: single,
      format: 'gif',
      fps: 10,
      gifPalette: 'single-pass',
      cache: false,
      onTimings: (value) => singleTimings.push(value),
    });
    await exportRun(runDir, {
      outputPath: two,
      format: 'gif',
      fps: 10,
      gifPalette: 'two-pass',
      cache: false,
      onTimings: (value) => twoPassTimings.push(value),
    });
    // Both passes report canvas render work and FFmpeg write work separately.
    for (const timings of [singleTimings[0], twoPassTimings[0]]) {
      expect(timings).toBeDefined();
      expect(timings?.rebuildMs).toBeGreaterThanOrEqual(0);
      expect(timings?.renderMs).toBeGreaterThan(0);
      expect(timings?.encodeMs).toBeGreaterThan(0);
      expect(timings?.exportMs).toBeGreaterThanOrEqual(timings?.renderMs ?? 0);
      expect(timings?.exportMs).toBeGreaterThanOrEqual(timings?.encodeMs ?? 0);
    }
    // The two-pass path is a memory optimization: same palette, same bytes.
    expect(readFileSync(two)).toEqual(readFileSync(single));
    expect(existsSync(`${two}.palette.png`)).toBe(false);
    expect(probe(two).streams?.[0]?.codec_name).toBe('gif');
  }, 120_000);

  it('reconciles a failed export when a re-export succeeds', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const manifestPath = join(runDir, 'run.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      manifestPath,
      JSON.stringify({
        ...manifest,
        status: 'failed',
        failureStage: 'export',
        error: 'FFmpeg is not installed',
      }),
    );

    await exportRun(runDir, { outputPath: join(runDir, 'demo.mp4') });

    const updated = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    expect(updated.status).toBe('completed');
    expect(updated.failureStage).toBeUndefined();
    expect(updated.error).toBeUndefined();
    expect(updated.video).toBe('demo.mp4');
  }, 60_000);

  it('keeps a capture failure when re-exporting its partial footage', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const manifestPath = join(runDir, 'run.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      manifestPath,
      JSON.stringify({
        ...manifest,
        status: 'failed',
        failureStage: 'capture',
        error: 'The browser crashed',
      }),
    );

    await exportRun(runDir, { outputPath: join(runDir, 'demo.mp4') });

    const updated = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    // A video exists, but the recording itself failed and that stays visible.
    expect(updated.status).toBe('failed');
    expect(updated.error).toBe('The browser crashed');
    expect(updated.video).toBe('demo.mp4');
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)('export cache integration', () => {
  it('reuses an identical export and reports the hit', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const first = join(runDir, 'first.mp4');
    const second = join(runDir, 'second.mp4');
    const hits: boolean[] = [];
    const timings: ExportTimings[] = [];
    await exportRun(runDir, {
      outputPath: first,
      onCache: (hit) => hits.push(hit),
      onTimings: (value) => timings.push(value),
    });
    const started = Date.now();
    await exportRun(runDir, {
      outputPath: second,
      onCache: (hit) => hits.push(hit),
      onTimings: (value) => timings.push(value),
    });
    const elapsed = Date.now() - started;
    expect(hits).toEqual([false, true]);
    expect(readFileSync(second)).toEqual(readFileSync(first));
    // A hit copies bytes instead of composing frames.
    expect(elapsed).toBeLessThan(5_000);
    expect(timings).toHaveLength(2);
    expect(timings[0]).toMatchObject({ cacheHit: false });
    expect(timings[0]?.rebuildMs).toBeGreaterThanOrEqual(0);
    expect(timings[0]?.renderMs).toBeGreaterThan(0);
    expect(timings[0]?.encodeMs).toBeGreaterThan(0);
    expect(timings[0]?.exportMs).toBeGreaterThanOrEqual(timings[0]?.cacheMs ?? 0);
    // A cache hit does no rebuild, render or encode work.
    expect(timings[1]).toMatchObject({ cacheHit: true, rebuildMs: 0, renderMs: 0, encodeMs: 0 });
    const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as {
      timings?: RunTimings;
    };
    expect(manifest.timings).toMatchObject({ cacheHit: true, renderMs: 0, encodeMs: 0 });
  }, 120_000);

  it('re-encodes when the settings, the project or the source frames change', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const hits: boolean[] = [];
    const cache = (hit: boolean): void => void hits.push(hit);
    await exportRun(runDir, { outputPath: join(runDir, 'a.mp4'), onCache: cache });
    await exportRun(runDir, {
      outputPath: join(runDir, 'b.mp4'),
      quality: 'draft',
      onCache: cache,
    });

    // The project's presentation is part of the key.
    const projectPath = join(runDir, 'demo.journey.json');
    const project = JSON.parse(readFileSync(projectPath, 'utf8')) as Record<string, unknown>;
    const presentation = project.presentation as Record<string, unknown>;
    writeFileSync(
      projectPath,
      JSON.stringify({ ...project, presentation: { ...presentation, theme: 'light' } }),
    );
    await exportRun(runDir, { outputPath: join(runDir, 'c.mp4'), onCache: cache });

    // Frame content, not just its name, is part of the key.
    const framePath = join(runDir, 'frames', '00001.jpg');
    writeFileSync(framePath, Buffer.concat([readFileSync(framePath), Buffer.from([0])]));
    await exportRun(runDir, { outputPath: join(runDir, 'd.mp4'), onCache: cache });

    expect(hits).toEqual([false, false, false, false]);
  }, 180_000);

  it('recovers from a corrupted or missing cached artifact', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const hits: boolean[] = [];
    const cache = (hit: boolean): void => void hits.push(hit);
    await exportRun(runDir, { outputPath: join(runDir, 'a.mp4'), onCache: cache });
    const cacheDir = join(runDir, '.journey-cache', 'exports');
    const artifact = readdirSync(cacheDir).find((file) => file.endsWith('.mp4'))!;
    writeFileSync(join(cacheDir, artifact), 'corrupted');
    await exportRun(runDir, { outputPath: join(runDir, 'b.mp4'), onCache: cache });
    rmSync(join(cacheDir, artifact));
    await exportRun(runDir, { outputPath: join(runDir, 'c.mp4'), onCache: cache });
    expect(hits).toEqual([false, false, false]);
    expect(existsSync(join(runDir, 'c.mp4'))).toBe(true);
  }, 180_000);

  it('keeps concurrent identical exports correct', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const outputs = [join(runDir, 'one.mp4'), join(runDir, 'two.mp4')];
    await Promise.all(outputs.map((outputPath) => exportRun(runDir, { outputPath })));
    expect(readFileSync(outputs[0]!)).toEqual(readFileSync(outputs[1]!));
  }, 120_000);

  it('leaves no cache entry for an interrupted export', async () => {
    const runDir = await makeRun({ frameTimes: [0, 200], endedAtMs: 300 });
    const controller = new AbortController();
    controller.abort();
    await expect(
      exportRun(runDir, {
        outputPath: join(runDir, 'cancelled.mp4'),
        signal: controller.signal,
      }),
    ).rejects.toThrow(/cancelled/i);
    const cacheDir = join(runDir, '.journey-cache', 'exports');
    expect(existsSync(cacheDir) ? readdirSync(cacheDir) : []).toEqual([]);
  }, 60_000);
});
