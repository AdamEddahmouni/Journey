import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { exportShareBundle } from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-player-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface RunFixtureOptions {
  video?: string;
  status?: string;
  source?: 'browser' | 'desktop';
  elements?: unknown[];
  withFrame?: boolean;
  projectName?: string;
  schemaVersion?: number;
  omitProject?: boolean;
  locale?: string;
  presentation?: { width: number; height: number };
}

function makeRun(root: string, options: RunFixtureOptions = {}): string {
  const runDir = join(root, 'run');
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  const video = options.video ?? 'demo.mp4';
  writeFileSync(join(runDir, video), `fake video bytes for ${video}`);
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'run-1',
      createdAt: '2027-01-01T00:00:00.000Z',
      status: options.status ?? 'completed',
      project: 'demo.journey.json',
      video,
      durationMs: 1_500,
      frames: options.withFrame ? 1 : 0,
      viewport: { width: 1280, height: 720 },
      ...(options.source === undefined ? {} : { source: options.source }),
      ...(options.locale === undefined ? {} : { locale: options.locale }),
    }),
  );
  if (options.omitProject !== true) {
    writeFileSync(
      join(runDir, 'demo.journey.json'),
      JSON.stringify({
        schemaVersion: options.schemaVersion ?? 1,
        name: options.projectName ?? 'Demo project',
        target: { url: 'https://example.test/' },
        presentation: {
          width: options.presentation?.width ?? 1280,
          height: options.presentation?.height ?? 720,
          fps: 30,
          theme: 'dark',
          motion: 'smooth',
          elements: options.elements ?? [],
        },
        steps: [{ id: 's1', action: 'navigate', url: 'https://example.test/' }],
      }),
    );
  }
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      startedAtMs: 0,
      endedAtMs: 3_000,
      viewport: { width: 1280, height: 720 },
      events: [],
    }),
  );
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify(options.withFrame ? [{ file: 'f1.jpg', tMs: 0 }] : []),
  );
  if (options.withFrame) writeFileSync(join(runDir, 'frames', 'f1.jpg'), 'fake frame bytes');
  return runDir;
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe('exportShareBundle', () => {
  it('writes a static player, snippet and checksum manifest with no external requests', async () => {
    const root = tempDir();
    const runDir = makeRun(root, {
      withFrame: true,
      elements: [
        { id: 'cap', kind: 'caption', text: 'Hello captions', fromMs: 0, durationMs: 1_000 },
      ],
    });
    const outputDir = join(root, 'shared');
    const result = await exportShareBundle(runDir, { outputDir, title: 'My <great> demo' });

    expect(result.title).toBe('My <great> demo');
    expect(result.videoFile).toBe('video.mp4');
    expect(result.posterFile).toBe('poster.jpg');
    expect(result.captionsFile).toBe('captions.vtt');
    expect(existsSync(result.playerPath)).toBe(true);
    expect(existsSync(result.snippetPath)).toBe(true);
    expect(existsSync(result.manifestPath)).toBe(true);
    expect(existsSync(join(outputDir, 'captions.vtt'))).toBe(true);
    expect(existsSync(join(outputDir, 'poster.jpg'))).toBe(true);

    const html = readFileSync(result.playerPath, 'utf8');
    expect(html).toContain('<video');
    expect(html).toContain('controls playsinline preload="metadata"');
    expect(html).toContain('poster="poster.jpg"');
    expect(html).toContain('<track kind="captions" src="captions.vtt"');
    expect(html).toContain('My &lt;great&gt; demo');
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/@import|url\s*\(/);
    expect(html).toContain('Content-Security-Policy');

    const snippet = readFileSync(result.snippetPath, 'utf8');
    expect(snippet).toBe(
      '<iframe src="index.html" title="My &lt;great&gt; demo" loading="lazy" allowfullscreen style="width:100%;aspect-ratio:16/9;border:0"></iframe>\n',
    );
    expect(snippet).not.toMatch(/https?:\/\//);

    const manifest = JSON.parse(readFileSync(result.manifestPath, 'utf8')) as {
      schemaVersion: number;
      runId: string;
      embedSnippet: string;
      generatedAt?: string;
      files: Array<{ path: string; bytes: number; sha256: string }>;
    };
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.runId).toBe('run-1');
    expect(manifest.embedSnippet).toBe(result.embedSnippet);
    expect(manifest.generatedAt).toBeUndefined();
    expect(manifest.files.map((file) => file.path)).toEqual([
      'captions.vtt',
      'index.html',
      'poster.jpg',
      'snippet.txt',
      'video.mp4',
    ]);
    for (const file of manifest.files) {
      const path = join(outputDir, file.path);
      expect(file.bytes).toBe(readFileSync(path).length);
      expect(file.sha256).toBe(sha256(path));
    }
  });

  it('labels a localized portrait run with its language and aspect ratio', async () => {
    const root = tempDir();
    const runDir = makeRun(root, {
      locale: 'fr-FR',
      presentation: { width: 1080, height: 1920 },
      elements: [{ id: 'cap', kind: 'caption', text: 'Bonjour', fromMs: 0, durationMs: 1_000 }],
    });
    const outputDir = join(root, 'shared');
    const result = await exportShareBundle(runDir, { outputDir });
    const html = readFileSync(result.playerPath, 'utf8');
    expect(html).toContain('<html lang="fr-FR">');
    expect(html).toContain('srclang="fr-FR"');
    expect(readFileSync(result.snippetPath, 'utf8')).toContain('aspect-ratio:9/16;');
  });

  it('escapes an untrusted title and cannot inject script into the player or snippet', async () => {
    const root = tempDir();
    const runDir = makeRun(root);
    const outputDir = join(root, 'shared');
    const title = '<script>alert("x")</script> & "demo"';
    const result = await exportShareBundle(runDir, { outputDir, title });
    const html = readFileSync(result.playerPath, 'utf8');
    expect(html).not.toContain('<script>');
    expect(html).toContain(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &quot;demo&quot;',
    );
    expect(readFileSync(result.snippetPath, 'utf8')).not.toContain('"x"');
  });

  it('is deterministic when given a fixed generatedAt', async () => {
    const root = tempDir();
    const runDir = makeRun(root, { withFrame: true });
    const first = await exportShareBundle(runDir, {
      outputDir: join(root, 'one'),
      generatedAt: '2027-01-01T00:00:00.000Z',
    });
    const second = await exportShareBundle(runDir, {
      outputDir: join(root, 'two'),
      generatedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(readFileSync(first.manifestPath, 'utf8')).toBe(
      readFileSync(second.manifestPath, 'utf8'),
    );
    expect(readFileSync(first.playerPath, 'utf8')).toBe(readFileSync(second.playerPath, 'utf8'));
  });

  it('copies an existing WebVTT sidecar and supports GIF runs as images', async () => {
    const root = tempDir();
    const runDir = makeRun(root, { video: 'demo.gif' });
    writeFileSync(join(runDir, 'captions.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHi\n');
    const outputDir = join(root, 'shared');
    const result = await exportShareBundle(runDir, { outputDir });
    expect(result.videoFile).toBe('video.gif');
    expect(result.captionsFile).toBe('captions.vtt');
    const html = readFileSync(result.playerPath, 'utf8');
    expect(html).toContain('<img class="media" src="video.gif" alt="Demo project" />');
    expect(html).toContain('<a href="captions.vtt">Captions (WebVTT)</a>');
    expect(readFileSync(join(outputDir, 'captions.vtt'), 'utf8')).toContain('Hi');
  });

  it('rejects a manifest video path that escapes through traversal or an absolute path', async () => {
    const root = tempDir();
    writeFileSync(join(root, 'secret.mp4'), 'secret');
    const traversalRun = makeRun(join(root, 'a'), { video: '../secret.mp4' });
    await expect(
      exportShareBundle(traversalRun, { outputDir: join(root, 'out-a') }),
    ).rejects.toThrow(/outside the run directory/i);

    const absoluteRun = makeRun(join(root, 'b'));
    const manifestPath = join(absoluteRun, 'run.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    manifest.video = join(root, 'secret.mp4');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await expect(
      exportShareBundle(absoluteRun, { outputDir: join(root, 'out-b') }),
    ).rejects.toThrow(/relative to the run directory/i);
  });

  it.skipIf(process.platform === 'win32')(
    'rejects a symlinked video that points outside the run',
    async () => {
      const root = tempDir();
      const runDir = makeRun(root);
      const outside = join(root, 'outside.mp4');
      writeFileSync(outside, 'outside bytes');
      rmSync(join(runDir, 'demo.mp4'));
      symlinkSync(outside, join(runDir, 'demo.mp4'));
      await expect(exportShareBundle(runDir, { outputDir: join(root, 'out') })).rejects.toThrow(
        /outside the run directory/i,
      );
    },
  );

  it('rejects failed runs, desktop runs, invalid projects and missing projects', async () => {
    const root = tempDir();
    const failed = makeRun(join(root, 'failed'), { status: 'failed' });
    await expect(
      exportShareBundle(failed, { outputDir: join(root, 'out-failed') }),
    ).rejects.toThrow(/only a completed run/i);

    const desktopManifest = makeRun(join(root, 'desktop-manifest'), { source: 'desktop' });
    await expect(
      exportShareBundle(desktopManifest, { outputDir: join(root, 'out-desktop') }),
    ).rejects.toThrow(/Desktop projects are not supported/i);

    const desktopProject = makeRun(join(root, 'desktop-project'), { schemaVersion: 2 });
    await expect(
      exportShareBundle(desktopProject, { outputDir: join(root, 'out-desktop-project') }),
    ).rejects.toThrow(/not a valid browser v1/i);

    const missingProject = makeRun(join(root, 'missing-project'), { omitProject: true });
    await expect(
      exportShareBundle(missingProject, { outputDir: join(root, 'out-missing') }),
    ).rejects.toThrow(/missing demo\.journey\.json/i);
  });

  it('refuses an output directory inside the run and refuses to overwrite symlinked output files', async () => {
    const root = tempDir();
    const runDir = makeRun(root);
    await expect(exportShareBundle(runDir, { outputDir: join(runDir, 'shared') })).rejects.toThrow(
      /must not be the run directory or inside it/i,
    );

    const outputDir = join(root, 'shared');
    mkdirSync(outputDir, { recursive: true });
    if (process.platform !== 'win32') {
      const outside = join(root, 'outside.txt');
      writeFileSync(outside, 'do not overwrite');
      symlinkSync(outside, join(outputDir, 'index.html'));
      await expect(exportShareBundle(runDir, { outputDir })).rejects.toThrow(/not a regular file/i);
      expect(readFileSync(outside, 'utf8')).toBe('do not overwrite');
    }
  });
});
