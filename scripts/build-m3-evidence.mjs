#!/usr/bin/env node
/**
 * Build the M3 session-to-demo evidence bundle with the fake desktop and
 * synthetic PNG frames. Nothing here drives the real operating system:
 * `FakeDesktop` provides windows and capture frames, the scripted planner
 * provides actions, and the Studio server is exercised through `inject`.
 *
 * Output: artifacts/m3/ (gitignored). Only this script's synthetic outputs are
 * replaced; live evidence folders in the same directory are left untouched.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import {
  DesktopRecorder,
  exportRun,
  FakeDesktop,
  runAgentSession,
  writeDesktopProjection,
} from '../packages/core/dist/index.js';
import { createStudioServer } from '../apps/studio/dist-server/server/app.js';
import { clearSyntheticM3Outputs } from './lib/m3-evidence.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const outRoot = join(root, 'artifacts', 'm3');
const runsDir = join(outRoot, 'runs');
const projectsDir = join(outRoot, 'projects');
clearSyntheticM3Outputs(outRoot);
mkdirSync(runsDir, { recursive: true });
mkdirSync(projectsDir, { recursive: true });

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data) {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

/** A deterministic, visibly patterned 1280x720 PNG (never identical blank frames). */
function framePng(index) {
  const width = 1280;
  const height = 720;
  const palette = [
    [15, 23, 42],
    [29, 78, 216],
    [13, 148, 136],
    [124, 58, 237],
  ];
  const [r, g, b] = palette[index % palette.length];
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      const panel = x > 80 + index * 40 && x < 620 + index * 40 && y > 120 && y < 520;
      raw[offset] = panel ? 235 : r;
      raw[offset + 1] = panel ? 238 : g;
      raw[offset + 2] = panel ? 245 : b;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

class FrameDesktop extends FakeDesktop {
  frames = 0;
  async captureFrame() {
    this.frames += 1;
    return {
      png: framePng(this.frames - 1),
      geometry: {
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        frame: { width: 1280, height: 720 },
        scale: 1,
      },
    };
  }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function ffprobe(path) {
  const result = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration,format_name,size:stream=codec_name,width,height,r_frame_rate,pix_fmt',
      '-of',
      'json',
      path,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`ffprobe failed for ${path}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

const surface = new FrameDesktop([{ app: 'notepad.exe', title: 'Untitled - Notepad' }]);
const recorder = new DesktopRecorder(surface, {
  outputDir: runsDir,
  sessionId: 'session-m3-evidence',
});
const actions = [
  {
    kind: 'pointer',
    id: 'x',
    gesture: { type: 'click', point: { x: 320, y: 240 }, button: 'left' },
  },
  { kind: 'keys', id: 'x', input: { type: 'text', text: 'hello' } },
];
const session = await runAgentSession({
  sessionId: 'session-m3-evidence',
  instruction: 'Open the note and record synthetic evidence',
  surface,
  planner: { propose: async () => actions.shift() },
  model: { provider: 'script', name: 'scripted' },
  recorder,
});
if (session.outcome !== 'completed') throw new Error(`session outcome: ${session.outcome}`);
if (recorder.error() !== null) throw new Error(`recorder error: ${recorder.error()?.message}`);
const rawRunDir = recorder.runDir;
if (rawRunDir === null) throw new Error('recorder created no run directory');
const rawRunId = rawRunDir.split(/[\\/]/).pop();
writeFileSync(join(outRoot, 'session.json'), `${JSON.stringify(session, null, 2)}\n`);

// Studio: list the raw recording, project it on open, and save the v2 project.
const studio = await createStudioServer({
  port: 4317,
  runsDir,
  projectsDir,
  uiDir: join(root, 'apps', 'studio', 'dist'),
});
const studioEvidence = {};
try {
  const hostHeaders = { host: '127.0.0.1:4317' };
  const sessionResponse = await studio.inject({
    method: 'GET',
    url: '/api/session',
    headers: hostHeaders,
  });
  const token = sessionResponse.json().token;
  const auth = { ...hostHeaders, 'x-journey-token': token };
  const listed = await studio.inject({ method: 'GET', url: '/api/sessions', headers: hostHeaders });
  studioEvidence.sessionsBefore = listed.json().sessions;
  const opened = await studio.inject({
    method: 'POST',
    url: `/api/sessions/${rawRunId}/open`,
    headers: auth,
    payload: {},
  });
  if (opened.statusCode !== 200) throw new Error(`Studio open failed: ${opened.body}`);
  const openBody = opened.json();
  studioEvidence.open = {
    status: opened.statusCode,
    runId: openBody.runId,
    project: {
      schemaVersion: openBody.project.schemaVersion,
      kind: openBody.project.kind,
      name: openBody.project.name,
      steps: openBody.project.steps.length,
      redaction: openBody.project.source?.redaction ?? null,
    },
  };
  const saved = await studio.inject({
    method: 'POST',
    url: '/api/projects',
    headers: auth,
    payload: { project: openBody.project },
  });
  studioEvidence.projectSave = { status: saved.statusCode, body: saved.json() };
  const listedAfter = await studio.inject({
    method: 'GET',
    url: '/api/sessions',
    headers: hostHeaders,
  });
  studioEvidence.sessionsAfter = listedAfter.json().sessions;
} finally {
  await studio.close();
}
writeFileSync(
  join(outRoot, 'studio-evidence.json'),
  `${JSON.stringify(studioEvidence, null, 2)}\n`,
);

// Projection with a GIF-compatible stage so all three formats export from one run.
const sessionRaw = JSON.parse(readFileSync(join(rawRunDir, 'session.json'), 'utf8'));
const projectOut = join(outRoot, 'demo.journey.json');
const projected = writeDesktopProjection(sessionRaw, rawRunDir, {
  outputDir: runsDir,
  projectOut,
  name: 'M3 synthetic desktop flow',
  maxIdleGapMs: 1_200,
  presentation: { width: 1280, height: 720, fps: 20, theme: 'dark', motion: 'smooth' },
});
const runDir = projected.runDir;
const runId = runDir.split(/[\\/]/).pop();

const mp4 = join(runDir, 'demo.mp4');
await exportRun(runDir, { outputPath: mp4, format: 'mp4' });
const webm = join(runDir, 'demo.webm');
await exportRun(runDir, { outputPath: webm, format: 'webm' });
const gif = join(runDir, 'demo.gif');
await exportRun(runDir, { outputPath: gif, format: 'gif', fps: 20 });
let cacheHit = false;
const repeat = join(runDir, 'repeat.mp4');
await exportRun(runDir, {
  outputPath: repeat,
  format: 'mp4',
  onCache: (hit) => {
    cacheHit = hit;
  },
});
// One more verified cache hit places the same bytes at demo.mp4, so the run
// manifest's video points at the canonical file.
await exportRun(runDir, { outputPath: mp4, format: 'mp4' });
const mp4Sha = sha256(mp4);
const repeatSha = sha256(repeat);
const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
const evidence = {
  generatedAt: new Date().toISOString(),
  evidenceKind: 'fake-desktop + synthetic frames; no real OS actions or live desktop recording',
  session: {
    id: session.id,
    kind: session.kind,
    outcome: session.outcome,
    entries: session.entries.length,
    actions: session.entries.map((entry) => ('action' in entry ? entry.action.kind : 'refused')),
  },
  rawRecording: {
    runId: rawRunId,
    frames: recorder.frames.length,
    files: readdirSync(join(rawRunDir, 'frames')).length,
    hasRecording: existsSync(join(rawRunDir, 'recording.json')),
    hasTimeline: existsSync(join(rawRunDir, 'timeline.json')),
  },
  studio: {
    openRunId: studioEvidence.open.runId,
    projectSaveStatus: studioEvidence.projectSave.status,
  },
  projection: {
    runId,
    runDir: 'artifacts/m3/runs/' + runId,
    project: 'artifacts/m3/demo.journey.json',
    schemaVersion: projected.project.schemaVersion,
    kind: projected.project.kind,
    steps: projected.project.steps.length,
    frames: projected.frames.length,
    warnings: projected.warnings,
    presentation: projected.project.presentation,
    redaction: projected.project.source?.redaction ?? null,
  },
  exports: {
    mp4: {
      file: 'demo.mp4',
      bytes: readFileSync(mp4).length,
      sha256: mp4Sha,
      ffprobe: ffprobe(mp4),
    },
    webm: {
      file: 'demo.webm',
      bytes: readFileSync(webm).length,
      sha256: sha256(webm),
      ffprobe: ffprobe(webm),
    },
    gif: {
      file: 'demo.gif',
      bytes: readFileSync(gif).length,
      sha256: sha256(gif),
      ffprobe: ffprobe(gif),
    },
  },
  cache: {
    hit: cacheHit,
    repeatSha256: repeatSha,
    byteIdentical: mp4Sha === repeatSha,
  },
  manifest: {
    status: manifest.status,
    video: manifest.video,
    source: manifest.source,
    output: manifest.output,
  },
};
writeFileSync(join(outRoot, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
if (!cacheHit || mp4Sha !== repeatSha)
  throw new Error('cache-hit re-export was not byte-identical');
