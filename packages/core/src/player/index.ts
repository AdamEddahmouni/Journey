/**
 * Static demo share bundles.
 *
 * A share bundle is a self-contained folder with a plain HTML player, the
 * recorded video (and poster/captions when present) and an embed snippet. It
 * makes no network requests and carries no analytics or tracking: the video
 * and every asset are local files copied from one validated Journey run. The
 * bundle can be hosted anywhere as plain static files.
 *
 * Run directories and their manifests are untrusted input. Every file read
 * from a run is validated against the run's canonical directory before it is
 * copied, so a crafted `run.json` or frame entry cannot exfiltrate a file
 * outside the run.
 */

import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { projectSchema } from '@journey/protocol';
import { formatVtt, readRunCaptionCues } from '../captions/index.js';
import { isSafeFrameFileName } from '../capture/frames.js';

export interface ExportShareBundleOptions {
  /** Directory that receives the static player files. */
  outputDir: string;
  /** Optional title shown in the player and embed snippet; defaults to the project name. */
  title?: string | undefined;
  /** Fixed timestamp for reproducible share manifests; omitted by default. */
  generatedAt?: string | undefined;
}

export interface ShareBundleFile {
  /** Path relative to the bundle directory, with POSIX separators. */
  path: string;
  bytes: number;
  sha256: string;
}

export interface ShareBundleManifest {
  schemaVersion: 1;
  runId: string;
  title: string;
  player: string;
  video: string;
  poster?: string | undefined;
  captions?: string | undefined;
  embedSnippet: string;
  files: ShareBundleFile[];
  generatedAt?: string | undefined;
}

export interface ShareBundleResult {
  outputDir: string;
  playerPath: string;
  snippetPath: string;
  manifestPath: string;
  runId: string;
  title: string;
  videoFile: string;
  posterFile?: string | undefined;
  captionsFile?: string | undefined;
  embedSnippet: string;
  files: ShareBundleFile[];
  manifest: ShareBundleManifest;
}

class ShareValidationError extends Error {
  override name = 'ShareValidationError';
}

interface RunManifestShape {
  schemaVersion: 1;
  id: string;
  status: 'completed' | 'failed' | 'cancelled' | 'captured';
  video: string;
  source?: 'browser' | 'desktop' | undefined;
  locale?: string | undefined;
}

interface ProjectPresentation {
  width: number;
  height: number;
}

const MAX_TITLE_LENGTH = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInside(parentReal: string, candidateReal: string): boolean {
  const offset = relative(parentReal, candidateReal);
  return offset !== '' && !offset.startsWith('..') && !isAbsolute(offset);
}

function assertInside(parentReal: string, candidateReal: string, label: string): void {
  if (!isInside(parentReal, candidateReal)) {
    throw new ShareValidationError(`${label} points outside the run directory.`);
  }
}

function readManifest(raw: unknown): RunManifestShape {
  if (!isRecord(raw)) throw new ShareValidationError('run.json must contain an object.');
  if (raw.schemaVersion !== 1) {
    throw new ShareValidationError('run.json has an unsupported schemaVersion.');
  }
  if (raw.status !== 'completed') {
    throw new ShareValidationError(
      `Run status is "${String(raw.status)}"; only a completed run with a video can be shared.`,
    );
  }
  if (raw.source === 'desktop') {
    throw new ShareValidationError(
      'Desktop projects are not supported by the browser share player.',
    );
  }
  if (raw.source !== undefined && raw.source !== 'browser') {
    throw new ShareValidationError('run.json has an unsupported source.');
  }
  if (typeof raw.id !== 'string' || raw.id.length === 0) {
    throw new ShareValidationError('run.json is missing its run id.');
  }
  if (typeof raw.video !== 'string' || raw.video.trim().length === 0) {
    throw new ShareValidationError('run.json does not name an exported video.');
  }
  const locale =
    typeof raw.locale === 'string' &&
    /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,4}$/.test(raw.locale.trim())
      ? raw.locale.trim()
      : undefined;
  return {
    schemaVersion: 1,
    id: raw.id,
    status: 'completed',
    video: raw.video,
    ...(raw.source === undefined ? {} : { source: raw.source }),
    ...(locale === undefined ? {} : { locale }),
  };
}

function gcd(left: number, right: number): number {
  let a = Math.abs(Math.trunc(left));
  let b = Math.abs(Math.trunc(right));
  while (b !== 0) {
    [a, b] = [b, a % b];
  }
  return a;
}

function aspectRatio(presentation: ProjectPresentation): string {
  const divisor = gcd(presentation.width, presentation.height);
  if (divisor === 0) return '16/9';
  return `${presentation.width / divisor}/${presentation.height / divisor}`;
}

function normalizeTitle(title: string | undefined, fallback: string): string {
  const chosen = (title ?? fallback).trim();
  if (chosen.length === 0) return 'Journey demo';
  if (chosen.length > MAX_TITLE_LENGTH) {
    throw new ShareValidationError(`Title must be ${MAX_TITLE_LENGTH} characters or fewer.`);
  }
  return chosen;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk: Buffer | string) => hash.update(chunk));
    stream.on('error', rejectHash);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

async function validationRealpath(path: string, label: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    throw new ShareValidationError(`${label} does not exist.`);
  }
}

function videoExtension(path: string): string {
  const extension = extname(path).toLowerCase();
  if (extension !== '.mp4' && extension !== '.webm' && extension !== '.gif') {
    throw new ShareValidationError(
      `Unsupported video type "${extension || '(none)'}"; expected .mp4, .webm or .gif.`,
    );
  }
  return extension;
}

async function copyValidatedFile(
  sourcePath: string,
  runReal: string,
  destinationPath: string,
  label: string,
): Promise<void> {
  const sourceReal = await validationRealpath(sourcePath, label);
  assertInside(runReal, sourceReal, label);
  const info = await stat(sourceReal);
  if (!info.isFile()) throw new ShareValidationError(`${label} is not a regular file.`);
  await copyFile(sourceReal, destinationPath);
}

/** Refuse to overwrite a symlink or directory inside the chosen output folder. */
async function assertSafeOutputTarget(outputDir: string, name: string): Promise<string> {
  const target = join(outputDir, name);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new ShareValidationError(`Output file "${name}" exists and is not a regular file.`);
    }
  } catch (error) {
    if (error instanceof ShareValidationError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ShareValidationError(`Cannot inspect output file "${name}".`);
    }
  }
  return target;
}

interface PosterCandidate {
  path: string;
  extension: string;
}

async function findPoster(runDir: string, runReal: string): Promise<PosterCandidate | null> {
  const framesPath = join(runDir, 'frames.json');
  if (!existsSync(framesPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(framesPath, 'utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const framesDir = join(runDir, 'frames');
  if (!existsSync(framesDir)) return null;
  let framesReal: string;
  try {
    framesReal = await realpath(framesDir);
    assertInside(runReal, framesReal, 'frames directory');
    if (!(await stat(framesReal)).isDirectory()) return null;
  } catch {
    return null;
  }
  for (const entry of parsed) {
    if (!isRecord(entry) || !isSafeFrameFileName(entry.file)) continue;
    const extension = extname(entry.file).toLowerCase();
    if (
      extension !== '.jpg' &&
      extension !== '.jpeg' &&
      extension !== '.png' &&
      extension !== '.webp'
    ) {
      continue;
    }
    const candidate = join(framesReal, entry.file);
    try {
      if (!existsSync(candidate)) continue;
      const realCandidate = await realpath(candidate);
      if (!isInside(framesReal, realCandidate) || !(await stat(realCandidate)).isFile()) continue;
      return { path: realCandidate, extension: extension === '.jpeg' ? '.jpg' : extension };
    } catch {
      continue;
    }
  }
  return null;
}

async function copySidecarIfPresent(
  runDir: string,
  runReal: string,
  name: string,
  outputDir: string,
): Promise<string | null> {
  const candidate = join(runDir, name);
  if (!existsSync(candidate)) return null;
  try {
    const realCandidate = await realpath(candidate);
    if (!isInside(runReal, realCandidate)) return null;
    if (!(await stat(realCandidate)).isFile()) return null;
    await copyFile(realCandidate, await assertSafeOutputTarget(outputDir, name));
    return name;
  } catch {
    return null;
  }
}

async function generateCaptionVtt(
  runDir: string,
  outputDir: string,
  existingVtt: string | null,
): Promise<string | null> {
  if (existingVtt !== null) return existingVtt;
  try {
    const cues = readRunCaptionCues(runDir);
    if (cues.length === 0) return null;
    const content = formatVtt(cues);
    await writeFile(await assertSafeOutputTarget(outputDir, 'captions.vtt'), content, 'utf8');
    return 'captions.vtt';
  } catch {
    return null;
  }
}

function buildPlayerHtml(options: {
  title: string;
  videoFile: string;
  posterFile: string | null;
  captionsFile: string | null;
  language: string;
}): string {
  const title = escapeHtml(options.title);
  const videoFile = escapeHtml(options.videoFile);
  const language = escapeHtml(options.language);
  const posterAttribute =
    options.posterFile === null ? '' : ` poster="${escapeHtml(options.posterFile)}"`;
  const track =
    options.captionsFile === null
      ? ''
      : `\n        <track kind="captions" src="${escapeHtml(options.captionsFile)}" srclang="${language}" label="Captions" default />`;
  const isGif = options.videoFile.toLowerCase().endsWith('.gif');
  const gifCaptions =
    isGif && options.captionsFile !== null
      ? `\n      <p><a href="${escapeHtml(options.captionsFile)}">Captions (WebVTT)</a></p>`
      : '';
  const media = isGif
    ? `<img class="media" src="${videoFile}" alt="${title}" />${gifCaptions}`
    : `<video class="media" controls playsinline preload="metadata"${posterAttribute}>${track}
        <p>Your browser cannot play this video. <a href="${videoFile}" download>Download the video</a>.</p>
      </video>`;
  return `<!doctype html>
<html lang="${language}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'self'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'"
    />
    <meta name="referrer" content="no-referrer" />
    <title>${title} — Journey demo</title>
    <style>
      :root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; display: grid; grid-template-rows: auto 1fr auto; background: #0b0f14; color: #e5edf5; }
      header, footer { padding: 1rem 1.25rem; }
      header { border-bottom: 1px solid #26303b; }
      main { display: grid; place-items: center; padding: 1rem; min-width: 0; }
      h1 { margin: 0; font-size: clamp(1.1rem, 2.5vw, 1.6rem); line-height: 1.25; overflow-wrap: anywhere; }
      .media { display: block; width: 100%; max-width: 1280px; height: auto; max-height: 80vh; border-radius: 0.75rem; background: #000; box-shadow: 0 12px 40px rgb(0 0 0 / 45%); }
      footer { border-top: 1px solid #26303b; font-size: 0.875rem; color: #a9b8c8; }
      a { color: #65d6e8; }
      @media (prefers-color-scheme: light) {
        body { background: #f4f7fa; color: #14202c; }
        header, footer { border-color: #d3dde7; }
        footer { color: #4c5d6e; }
        a { color: #0e7490; }
      }
    </style>
  </head>
  <body>
    <header>
      <h1>${title}</h1>
    </header>
    <main>
      ${media}
    </main>
    <footer>
      <a href="${videoFile}" download>Download video</a>
      <span aria-hidden="true"> · </span>
      <span>Static Journey player · no tracking</span>
    </footer>
  </body>
</html>
`;
}

function buildEmbedSnippet(title: string, aspect: string): string {
  return `<iframe src="index.html" title="${escapeHtml(title)}" loading="lazy" allowfullscreen style="width:100%;aspect-ratio:${aspect};border:0"></iframe>`;
}

/**
 * Export a validated browser run as a self-contained static player folder.
 *
 * The output folder contains `index.html`, the video, an optional poster and
 * WebVTT/SRT caption sidecar, `snippet.txt` and `share.json`. No file is
 * uploaded and the player has no external requests, scripts or analytics.
 */
export async function exportShareBundle(
  runDirInput: string,
  options: ExportShareBundleOptions,
): Promise<ShareBundleResult> {
  const runDir = resolve(runDirInput);
  const outputDir = resolve(options.outputDir);
  if (!existsSync(runDir)) throw new ShareValidationError(`Run directory not found: ${runDir}.`);
  const runInfo = await stat(runDir);
  if (!runInfo.isDirectory()) throw new ShareValidationError(`"${runDir}" is not a directory.`);
  const runReal = await validationRealpath(runDir, 'Run directory');

  let rawManifest: unknown;
  const manifestPath = join(runDir, 'run.json');
  if (!existsSync(manifestPath)) {
    throw new ShareValidationError(`"${runDir}" is not a Journey run (missing run.json).`);
  }
  try {
    rawManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch {
    throw new ShareValidationError('run.json is not valid JSON.');
  }
  const manifest = readManifest(rawManifest);

  if (isAbsolute(manifest.video)) {
    throw new ShareValidationError('run.json video path must be relative to the run directory.');
  }
  const videoCandidate = resolve(runDir, manifest.video);
  const videoLexical = relative(runDir, videoCandidate);
  if (
    videoLexical === '' ||
    videoLexical.startsWith(`..${sep}`) ||
    videoLexical === '..' ||
    isAbsolute(videoLexical)
  ) {
    throw new ShareValidationError('run.json video path points outside the run directory.');
  }
  const videoReal = await validationRealpath(videoCandidate, 'Run video');
  assertInside(runReal, videoReal, 'Run video');
  if (!(await stat(videoReal)).isFile()) {
    throw new ShareValidationError('Run video is not a regular file.');
  }
  const videoExt = videoExtension(videoReal);

  const projectPath = join(runDir, 'demo.journey.json');
  if (!existsSync(projectPath)) {
    throw new ShareValidationError(`"${runDir}" is not a Journey run (missing demo.journey.json).`);
  }
  let projectName: string;
  let presentation: ProjectPresentation;
  try {
    const projectReal = await realpath(projectPath);
    if (!isInside(runReal, projectReal)) {
      throw new ShareValidationError('Project file points outside the run directory.');
    }
    const parsedProject = projectSchema.safeParse(JSON.parse(await readFile(projectReal, 'utf8')));
    if (!parsedProject.success) {
      throw new ShareValidationError(
        'demo.journey.json is not a valid browser v1 Journey project; desktop projects are not shareable.',
      );
    }
    projectName = parsedProject.data.name;
    presentation = {
      width: parsedProject.data.presentation.width,
      height: parsedProject.data.presentation.height,
    };
  } catch (error) {
    if (error instanceof ShareValidationError) throw error;
    throw new ShareValidationError('demo.journey.json is not valid JSON.');
  }
  const title = normalizeTitle(options.title, projectName);
  const language = manifest.locale ?? 'en';
  const aspect = aspectRatio(presentation);

  if (existsSync(outputDir) && !(await stat(outputDir)).isDirectory()) {
    throw new ShareValidationError(`Output path "${outputDir}" exists and is not a directory.`);
  }
  await mkdir(outputDir, { recursive: true });
  const outputReal = await realpath(outputDir);
  if (outputReal === runReal || isInside(runReal, outputReal)) {
    throw new ShareValidationError('Output directory must not be the run directory or inside it.');
  }

  const videoFile = `video${videoExt}`;
  const videoOut = await assertSafeOutputTarget(outputDir, videoFile);
  await copyValidatedFile(videoReal, runReal, videoOut, 'Run video');

  const poster = videoExt === '.gif' ? null : await findPoster(runDir, runReal);
  let posterFile: string | null = null;
  if (poster !== null) {
    posterFile = `poster${poster.extension}`;
    await copyFile(poster.path, await assertSafeOutputTarget(outputDir, posterFile));
  }

  const existingVtt = await copySidecarIfPresent(runDir, runReal, 'captions.vtt', outputDir);
  const existingSrt = await copySidecarIfPresent(runDir, runReal, 'captions.srt', outputDir);
  const captionsFile = await generateCaptionVtt(runDir, outputDir, existingVtt);

  const playerHtml = buildPlayerHtml({
    title,
    videoFile,
    posterFile,
    captionsFile,
    language,
  });
  const playerPath = await assertSafeOutputTarget(outputDir, 'index.html');
  await writeFile(playerPath, playerHtml, 'utf8');

  const embedSnippet = buildEmbedSnippet(title, aspect);
  const snippetPath = await assertSafeOutputTarget(outputDir, 'snippet.txt');
  await writeFile(snippetPath, `${embedSnippet}\n`, 'utf8');

  const entries: string[] = [videoFile];
  if (posterFile !== null) entries.push(posterFile);
  if (existingSrt !== null) entries.push(existingSrt);
  if (captionsFile !== null) entries.push(captionsFile);
  entries.push('index.html', 'snippet.txt');
  const uniqueEntries = [...new Set(entries)].sort();
  const files: ShareBundleFile[] = [];
  for (const entry of uniqueEntries) {
    const filePath = join(outputDir, entry);
    const info = await stat(filePath);
    files.push({ path: entry, bytes: info.size, sha256: await sha256File(filePath) });
  }

  const bundleManifest: ShareBundleManifest = {
    schemaVersion: 1,
    runId: manifest.id,
    title,
    player: 'index.html',
    video: videoFile,
    ...(posterFile === null ? {} : { poster: posterFile }),
    ...(captionsFile === null ? {} : { captions: captionsFile }),
    embedSnippet,
    files,
    ...(options.generatedAt === undefined ? {} : { generatedAt: options.generatedAt }),
  };
  const manifestOutPath = await assertSafeOutputTarget(outputDir, 'share.json');
  await writeFile(manifestOutPath, `${JSON.stringify(bundleManifest, null, 2)}\n`, 'utf8');

  return {
    outputDir,
    playerPath,
    snippetPath,
    manifestPath: manifestOutPath,
    runId: manifest.id,
    title,
    videoFile,
    ...(posterFile === null ? {} : { posterFile }),
    ...(captionsFile === null ? {} : { captionsFile }),
    embedSnippet,
    files,
    manifest: bundleManifest,
  };
}
