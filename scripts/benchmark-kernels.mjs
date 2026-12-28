/**
 * Frame-hashing kernel benchmark (Journey Next Engine, Phase 2/3).
 *
 * Research tool for the Phase 3 decision. The Blood sidecar and the frame
 * index were NOT adopted into Journey: there is no product consumer, and on
 * ext4 the built-in Node baselines (zlib.crc32, crypto SHA-256) hash the same
 * frames faster than the sidecar. This script stays runnable to reproduce
 * that evidence without importing anything from the product build:
 *
 * - blood-sidecar: spawns the Blood-built helper from experiments/blood/frame-index
 *   directly (process spawn + file reads + FNV-1a 64 + stdout parsing)
 * - typescript-optimized: in-script FNV-1a 64 over two 32-bit halves (the
 *   optimized baseline that replaced the original BigInt loop during Phase 3)
 * - bigint-reference: the original BigInt FNV-1a 64 over the same bytes
 * - sha256-native: per-file Node/OpenSSL SHA-256 (a trusted digest baseline)
 * - crc32-native: per-file Node zlib.crc32 when the runtime has it
 *
 * Usage:
 *   node scripts/benchmark-kernels.mjs --dir <frames-dir> [--blood-bin <path>]
 *     [--runs 10] [--out <file>]
 *
 * Records equivalence between the sidecar and the in-script FNV baselines;
 * hashes are indexing checksums, never security digests.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const dirArg = argValue('--dir', '');
if (!dirArg) {
  console.error('Usage: node scripts/benchmark-kernels.mjs --dir <frames-dir>');
  console.error('  [--blood-bin <path>] [--runs 10] [--out <file>]');
  process.exit(2);
}
const framesDir = resolve(dirArg);
if (!existsSync(framesDir) || !statSync(framesDir).isDirectory()) {
  console.error(`Frames directory not found: ${framesDir}`);
  process.exit(2);
}
const bloodBin = argValue('--blood-bin', null);
const runsValue = Number(argValue('--runs', '10'));
if (!Number.isInteger(runsValue) || runsValue < 1) {
  console.error('--runs must be a positive integer.');
  process.exit(2);
}
const outFile = argValue('--out', join(root, 'artifacts', 'engine-benchmark', 'kernels.json'));

/** Plain image file names only: this directory is user-supplied input. */
const files = readdirSync(framesDir)
  .filter((file) => /^[A-Za-z0-9][A-Za-z0-9._-]*\.(jpe?g|png)$/i.test(file))
  .filter((file) => {
    try {
      return statSync(join(framesDir, file)).isFile();
    } catch {
      return false;
    }
  })
  .sort();
if (files.length === 0) {
  console.error(`No .jpg, .jpeg or .png frames found in ${framesDir}`);
  process.exit(2);
}

const MB = 1024 * 1024;
const round1 = (value) => Math.round(value * 10) / 10;
const errorText = (error) => (error instanceof Error ? error.message : String(error));

function medianSorted(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentileSorted(sorted, fraction) {
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

function timingStats(values, bytesTotal) {
  const sorted = [...values].sort((a, b) => a - b);
  const medianMs = medianSorted(sorted);
  const mbPerSecond = (ms) => (ms > 0 ? round1(bytesTotal / MB / (ms / 1000)) : null);
  return {
    n: sorted.length,
    medianMs: round1(medianMs),
    p95Ms: round1(percentileSorted(sorted, 0.95)),
    minMs: round1(sorted[0]),
    maxMs: round1(sorted[sorted.length - 1]),
    medianMBps: mbPerSecond(medianMs),
  };
}

async function timed(runs, fn) {
  await fn();
  const durations = [];
  let value;
  for (let i = 0; i < runs; i += 1) {
    const started = performance.now();
    value = await fn();
    durations.push(performance.now() - started);
  }
  return { value, durations };
}

/** The original BigInt FNV-1a 64, kept as the reference oracle. */
const FNV_OFFSET = 14695981039346656037n;
const FNV_PRIME = 1099511628211n;
const MASK_64 = (1n << 64n) - 1n;
function fnv1aBigInt(bytes) {
  let hash = FNV_OFFSET;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

/** FNV-1a 64 over two 32-bit halves, the optimized TypeScript baseline. */
function fnv1aOptimized(bytes) {
  let lo = 0x84222325;
  let hi = 0xcbf29ce4;
  for (let index = 0; index < bytes.length; index += 1) {
    const low = (lo ^ bytes[index]) >>> 0;
    const t0 = (low & 0xffff) * 0x1b3;
    const t1 = (low >>> 16) * 0x1b3 + (t0 >>> 16);
    const t2 = (hi & 0xffff) * 0x1b3 + (t1 >>> 16);
    const t3 = (hi >>> 16) * 0x1b3 + (t2 >>> 16);
    const productLo = ((t0 & 0xffff) | ((t1 & 0xffff) << 16)) >>> 0;
    const productHi = ((t2 & 0xffff) | ((t3 & 0xffff) << 16)) >>> 0;
    lo = productLo;
    hi = (productHi + ((low << 8) >>> 0)) >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
}

const initialFrames = files.map((file) => ({ file, bytes: readFileSync(join(framesDir, file)) }));
const bytesTotal = initialFrames.reduce((total, frame) => total + frame.bytes.length, 0);
const reference = initialFrames.map((frame) => ({
  file: frame.file,
  hash: fnv1aBigInt(frame.bytes),
  bytes: frame.bytes.length,
}));

/** Read every frame again so every kernel includes the same file I/O. */
const readFrames = () =>
  files.map((file) => ({ file, bytes: readFileSync(join(framesDir, file)) }));

/**
 * Run the Blood helper exactly as the experiment did: argument array (no
 * shell), basenames with the frames directory as cwd, bounded stdout.
 */
function runSidecar() {
  const limit = 64 * 1024 + files.length * 512;
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(bloodBin, files, { cwd: framesDir, shell: false, windowsHide: true });
    let out = '';
    let bytes = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectPromise(error);
      else resolvePromise(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('sidecar timed out after 30 s'));
    }, 30_000);
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > limit) {
        child.kill('SIGKILL');
        finish(new Error('sidecar stdout exceeded its bound'));
        return;
      }
      out += chunk.toString('utf8');
    });
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error(`sidecar exited with code ${code}`));
        return;
      }
      const lines = out.split('\n').filter((line) => line.length > 0);
      if (lines.length !== files.length) {
        finish(new Error(`sidecar returned ${lines.length} lines for ${files.length} files`));
        return;
      }
      const entries = [];
      for (let index = 0; index < files.length; index += 1) {
        const match = /^([0-9a-f]{16}) (\d+) (.+)$/.exec(lines[index]);
        if (!match || match[3] !== files[index]) {
          finish(new Error(`sidecar line ${index + 1} does not match the requested file`));
          return;
        }
        entries.push({ file: match[3], hash: match[1], bytes: Number(match[2]) });
      }
      finish(null, entries);
    });
  });
}

const kernels = {};
const mismatches = [];
const errors = [];

// --- BigInt reference -------------------------------------------------------
{
  const result = await timed(runsValue, () =>
    readFrames().map((frame) => ({
      file: frame.file,
      hash: fnv1aBigInt(frame.bytes),
      bytes: frame.bytes.length,
    })),
  );
  const same = JSON.stringify(result.value) === JSON.stringify(reference);
  kernels['bigint-reference'] = {
    engine: 'bigint-reference',
    available: true,
    ms: timingStats(result.durations, bytesTotal),
    equivalentToReference: same,
  };
  if (!same) mismatches.push({ kernel: 'bigint-reference', note: 'differs from its own run' });
}

// --- Optimized TypeScript baseline -----------------------------------------
let optimizedEntries;
{
  const result = await timed(runsValue, () =>
    readFrames().map((frame) => ({
      file: frame.file,
      hash: fnv1aOptimized(frame.bytes),
      bytes: frame.bytes.length,
    })),
  );
  optimizedEntries = result.value;
  const same = JSON.stringify(optimizedEntries) === JSON.stringify(reference);
  kernels['typescript-optimized'] = {
    engine: 'typescript-optimized',
    available: true,
    ms: timingStats(result.durations, bytesTotal),
    equivalentToReference: same,
  };
  if (!same) {
    mismatches.push({
      kernel: 'typescript-optimized',
      note: 'entries differ from the BigInt reference',
    });
  }
}

// --- Blood sidecar (experiment only) ---------------------------------------
if (!bloodBin) {
  kernels['blood-sidecar'] = {
    available: false,
    note: 'No sidecar binary: pass --blood-bin <path>.',
  };
} else if (!existsSync(bloodBin)) {
  errors.push(`blood-sidecar: binary not found at ${bloodBin}`);
  kernels['blood-sidecar'] = { available: false, error: `Binary not found: ${bloodBin}` };
} else {
  try {
    const result = await timed(runsValue, () => runSidecar());
    const entries = result.value;
    const sameAsReference = JSON.stringify(entries) === JSON.stringify(reference);
    const sameAsOptimized =
      optimizedEntries !== undefined &&
      JSON.stringify(entries) === JSON.stringify(optimizedEntries);
    kernels['blood-sidecar'] = {
      engine: 'blood-sidecar',
      available: true,
      ms: timingStats(result.durations, bytesTotal),
      equivalentToReference: sameAsReference,
      equivalentToOptimized: sameAsOptimized,
    };
    if (!sameAsReference || !sameAsOptimized) {
      mismatches.push({
        kernel: 'blood-sidecar',
        note: 'entries differ from the TypeScript/reference hashes',
      });
    }
  } catch (error) {
    errors.push(`blood-sidecar: ${errorText(error)}`);
    kernels['blood-sidecar'] = { available: false, error: errorText(error) };
  }
}

// --- Node built-in baselines ------------------------------------------------
{
  const result = await timed(runsValue, () =>
    readFrames().map((frame) => createHash('sha256').update(frame.bytes).digest('hex')),
  );
  kernels['sha256-native'] = {
    engine: 'crypto.sha256',
    available: true,
    ms: timingStats(result.durations, bytesTotal),
    note: 'Trusted digest baseline; not an FNV equivalent.',
  };
}

if (typeof crc32 === 'function') {
  const result = await timed(runsValue, () =>
    readFrames().map((frame) => crc32(frame.bytes) >>> 0),
  );
  kernels['crc32-native'] = {
    engine: 'zlib.crc32',
    available: true,
    ms: timingStats(result.durations, bytesTotal),
    note: 'Different checksum (CRC-32); baseline only.',
  };
} else {
  kernels['crc32-native'] = { available: false, note: 'zlib.crc32 is unavailable in this Node.' };
}

const equivalent =
  kernels['bigint-reference'].equivalentToReference === true &&
  kernels['typescript-optimized'].equivalentToReference === true &&
  (kernels['blood-sidecar'].available === false ||
    (kernels['blood-sidecar'].equivalentToReference === true &&
      kernels['blood-sidecar'].equivalentToOptimized === true));

const result = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  dir: framesDir,
  platform: process.platform,
  node: process.version,
  files: { count: files.length, bytes: bytesTotal },
  runs: runsValue,
  kernels,
  equivalent,
  mismatches,
  errors,
  measurement: {
    note: 'Every kernel re-reads all frame files from the directory and hashes the bytes, so each number includes file I/O. blood-sidecar adds one process spawn per call plus stdout parsing, then hashes are compared in-script; typescript-optimized, bigint-reference and built-ins run in-process.',
    filesystem:
      'Timings depend on where the frames live. Copy the same frames to ext4 inside WSL for the paired comparison against /mnt/c.',
    decision:
      'The sidecar is not part of Journey. Phase 3 dropped it: no product consumer, and the built-in native baselines beat it without a Blood toolchain.',
  },
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);

for (const [name, kernel] of Object.entries(kernels)) {
  if (kernel.available === false) {
    console.log(`${name}: unavailable (${kernel.note ?? kernel.error})`);
    continue;
  }
  console.log(
    `${name}: median ${kernel.ms.medianMs} ms (min ${kernel.ms.minMs}, p95 ${kernel.ms.p95Ms}, ${kernel.ms.medianMBps} MB/s)`,
  );
}
console.log(`equivalent: ${equivalent}`);
if (mismatches.length > 0) {
  console.log(`mismatches: ${JSON.stringify(mismatches.slice(0, 5))}`);
}
if (errors.length > 0) {
  console.log(`errors: ${errors.join('; ')}`);
}
console.log(`Wrote ${outFile}`);
process.exit(equivalent && errors.length === 0 ? 0 : 1);
