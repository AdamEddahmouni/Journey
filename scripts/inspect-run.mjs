/**
 * Programmatic inspection of one recorded Journey run.
 *
 * Usage: node scripts/inspect-run.mjs <runDir>
 *
 * Checks the manifest, the interaction timeline and the actual encoded video:
 * codec, size, duration, and whether the sampled frames are actually distinct
 * (a "video" whose frames never change is a failed demonstration, not a demo).
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runDir = process.argv[2];
if (!runDir) {
  console.error('Usage: node scripts/inspect-run.mjs <runDir>');
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
const timeline = JSON.parse(readFileSync(join(runDir, 'timeline.json'), 'utf8'));
const video = manifest.video ? join(runDir, manifest.video) : null;
if (!video || !existsSync(video)) throw new Error('The run has no video to inspect.');

const probe = JSON.parse(
  execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_name,codec_type,width,height,r_frame_rate,nb_frames:format=duration,size',
      '-of',
      'json',
      video,
    ],
    { encoding: 'utf8' },
  ),
);
const stream = probe.streams?.find((entry) => entry.codec_type === 'video');
const duration = Number(probe.format?.duration ?? 0);

const scratch = mkdtempSync(join(tmpdir(), 'journey-inspect-'));
const hashes = [];
try {
  for (const fraction of [0.1, 0.4, 0.7, 0.95]) {
    const file = join(scratch, `frame-${fraction}.png`);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-ss',
      String(Math.max(0, duration * fraction)),
      '-i',
      video,
      '-frames:v',
      '1',
      '-y',
      file,
    ]);
    hashes.push(createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12));
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

const eventCounts = {};
for (const event of timeline.events ?? []) {
  eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1;
}

const engine = manifest.browserEngine ?? null;
const engineRequested = manifest.browserEngineRequested ?? null;
const engineProbe = manifest.browserEngineProbe ?? null;
const probeSummary = engineProbe
  ? {
      engine: engineProbe.engine ?? engine,
      version: engineProbe.version ?? null,
      probeVersion: engineProbe.probeVersion ?? null,
      probedAt: engineProbe.probedAt ?? null,
      source: engineProbe.source ?? null,
      supported: engineProbe.supported ?? null,
      failedChecks: (engineProbe.checks ?? [])
        .filter((check) => !check.ok)
        .map((check) => check.name),
    }
  : manifest.browserEngineProbeError
    ? { error: manifest.browserEngineProbeError }
    : null;
const summary = {
  run: manifest.id,
  status: manifest.status,
  engine,
  engineRequested,
  engineReason: manifest.browserEngineReason ?? null,
  engineProbe: probeSummary,
  codec: stream?.codec_name,
  size: `${stream?.width}x${stream?.height}`,
  fps: stream?.r_frame_rate,
  durationSeconds: Math.round(duration * 100) / 100,
  framesEncoded: Number(stream?.nb_frames ?? manifest.output?.frames ?? 0),
  capturedFrames: manifest.frames,
  framesBytes: manifest.framesBytes,
  captureDurationMs: manifest.captureDurationMs,
  timelineEvents: eventCounts,
  sampledFrameHashes: hashes,
  distinctSampledFrames: new Set(hashes).size,
  recoveries: manifest.recoveries?.length ?? 0,
};

console.log(JSON.stringify(summary, null, 2));
if (engine && engineRequested && engineRequested !== 'auto' && engineRequested !== engine) {
  console.error(
    `WARNING: run.json requested engine "${engineRequested}" but was recorded with "${engine}".`,
  );
} else if (engineRequested === 'auto' && engine === 'chromium') {
  console.error(
    `Note: engine "auto" fell back to chromium (${manifest.browserEngineReason ?? 'no reason recorded'}).`,
  );
}
if (summary.distinctSampledFrames < 3) {
  console.error('FAIL: the sampled frames barely change - inspect the recording.');
  process.exitCode = 1;
}
