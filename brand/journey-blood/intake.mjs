#!/usr/bin/env node
/** Local, source-preserving crossover-artwork intake. No network or image edits. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
const manifestPath = join(directory, 'assets.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function unique(values, field) {
  assert(new Set(values).size === values.length, `Duplicate ${field} in asset manifest`);
}

function ratioParts(value) {
  const match = typeof value === 'string' && /^([1-9]\d{0,3}):([1-9]\d{0,3})$/.exec(value);
  assert(match, 'Invalid preview aspect ratio');
  return [Number(match[1]), Number(match[2])];
}

function validateManifest() {
  assert(manifest.schemaVersion === 1 && Array.isArray(manifest.assets), 'Invalid manifest');
  assert(manifest.assets.length > 0, 'Empty asset manifest');
  for (const asset of manifest.assets) {
    assert(/^jx-b-\d{2,}$/.test(asset.id), 'Invalid asset ID');
    assert(/^\d+\.webp$/.test(asset.sourceFilename), `Invalid source name: ${asset.id}`);
    assert(
      /^originals\/(cinematic|identity|editorial|community|planning)\/[a-z0-9-]+\.webp$/.test(
        asset.filename,
      ),
      `Invalid destination: ${asset.id}`,
    );
    assert(
      Number.isSafeInteger(asset.expectedBytes) && asset.expectedBytes > 0,
      'Invalid byte count',
    );
    assert(asset.expectedMime === 'image/webp', 'Invalid asset MIME type');
    ratioParts(asset.previewAspectRatio);
    assert(
      asset.duplicateCandidates === undefined || Array.isArray(asset.duplicateCandidates),
      `Invalid duplicate candidates: ${asset.id}`,
    );
    for (const duplicate of asset.duplicateCandidates ?? []) {
      assert(
        /^\d+(?:\([1-9]\d*\))?\.webp$/.test(duplicate.sourceFilename),
        `Invalid duplicate source name: ${asset.id}`,
      );
      assert(
        duplicate.expectedBytes === asset.expectedBytes,
        `Duplicate candidate has a different declared byte count: ${asset.id}`,
      );
    }
    assert(['awaiting-original', 'verified'].includes(asset.status), 'Invalid asset status');
    assert(
      asset.status === 'verified' ? asset.verified !== null : asset.verified === null,
      `Verification state mismatch: ${asset.id}`,
    );
  }
  for (const key of ['id', 'filename']) {
    unique(
      manifest.assets.map((asset) => asset[key]),
      key,
    );
  }
  unique(
    manifest.assets.flatMap((asset) => [
      asset.sourceFilename,
      ...(asset.duplicateCandidates ?? []).map((candidate) => candidate.sourceFilename),
    ]),
    'source filename',
  );
}

// Validate the RIFF container and extract static WebP dimensions without changing the file.
// This is a structural check, not a full pixel decode or aesthetic review.
function inspectWebp(bytes, asset) {
  assert(bytes.length === asset.expectedBytes, `${asset.id}: source byte count mismatch`);
  assert(
    bytes.length >= 20 &&
      bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.toString('ascii', 8, 12) === 'WEBP' &&
      bytes.readUInt32LE(4) + 8 === bytes.length,
    `${asset.id}: malformed WebP container`,
  );
  let canvas = null;
  let image = null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const tag = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const next = start + size + (size % 2);
    assert(next <= bytes.length, `${asset.id}: truncated WebP chunk`);
    assert(tag !== 'ANIM' && tag !== 'ANMF', `${asset.id}: expected still artwork`);
    if (tag === 'VP8X') {
      assert(size === 10, `${asset.id}: invalid extended WebP header`);
      canvas = {
        width: bytes.readUIntLE(start + 4, 3) + 1,
        height: bytes.readUIntLE(start + 7, 3) + 1,
      };
    } else if (tag === 'VP8L') {
      assert(size >= 5 && bytes[start] === 0x2f, `${asset.id}: invalid lossless WebP header`);
      const packed = bytes.readUInt32LE(start + 1);
      image = { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
    } else if (tag === 'VP8 ') {
      assert(
        size >= 10 &&
          bytes[start + 3] === 0x9d &&
          bytes[start + 4] === 0x01 &&
          bytes[start + 5] === 0x2a,
        `${asset.id}: invalid lossy WebP header`,
      );
      image = {
        width: bytes.readUInt16LE(start + 6) & 0x3fff,
        height: bytes.readUInt16LE(start + 8) & 0x3fff,
      };
    }
    offset = next;
  }
  assert(offset === bytes.length && image, `${asset.id}: missing or malformed image chunk`);
  const dimensions = canvas ?? image;
  assert(dimensions.width > 0 && dimensions.height > 0, `${asset.id}: invalid dimensions`);
  const [ratioWidth, ratioHeight] = ratioParts(asset.previewAspectRatio);
  const scaledWidth = dimensions.width * ratioHeight;
  const scaledHeight = dimensions.height * ratioWidth;
  // Supplied previews can round by a pixel when resized. A narrow relative
  // tolerance allows that rounding, not a crop or different orientation.
  assert(
    Math.abs(scaledWidth - scaledHeight) <= Math.max(scaledWidth, scaledHeight) * 0.0025,
    `${asset.id}: expected approximately ${asset.previewAspectRatio} source aspect ratio; review alternative source separately`,
  );
  if (canvas) {
    assert(
      image.width === canvas.width && image.height === canvas.height,
      `${asset.id}: inconsistent WebP image/canvas dimensions`,
    );
  }
  return {
    mime: 'image/webp',
    bytes: bytes.length,
    ...dimensions,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

function check(requireComplete) {
  const pending = [];
  for (const asset of manifest.assets) {
    const destination = join(directory, asset.filename);
    if (asset.status === 'awaiting-original') {
      assert(!existsSync(destination), `${asset.id}: unverified file exists; run import`);
      pending.push(asset.id);
      continue;
    }
    assert(existsSync(destination), `${asset.id}: verified file missing`);
    const evidence = inspectWebp(readFileSync(destination), asset);
    for (const key of Object.keys(evidence)) {
      assert(evidence[key] === asset.verified[key], `${asset.id}: verified ${key} mismatch`);
    }
  }
  console.log(
    `Artwork intake: ${manifest.assets.length - pending.length}/${manifest.assets.length} verified; ${pending.length} pending.`,
  );
  if (pending.length) console.log(`Awaiting originals: ${pending.join(', ')}`);
  if (requireComplete && pending.length) process.exitCode = 1;
}

function importOriginals(sourceDirectory) {
  assert(sourceDirectory, 'usage: intake.mjs import <source-directory>');
  const source = resolve(sourceDirectory);
  // Preflight every input and destination before any writes.
  const plan = manifest.assets.map((asset) => {
    const bytes = readFileSync(join(source, asset.sourceFilename));
    const verified = inspectWebp(bytes, asset);
    const matchedDuplicates = [];
    // Candidate repeats are optional. Do not discard a divergent repeat or
    // silently substitute it for the canonical source.
    for (const candidate of asset.duplicateCandidates ?? []) {
      const candidatePath = join(source, candidate.sourceFilename);
      if (!existsSync(candidatePath)) continue;
      const candidateBytes = readFileSync(candidatePath);
      assert(
        bytes.equals(candidateBytes),
        `${asset.id}: duplicate candidate ${candidate.sourceFilename} differs; review as a separate variant`,
      );
      matchedDuplicates.push(candidate.sourceFilename);
    }
    if (matchedDuplicates.length) {
      console.log(`${asset.id}: identical repeat(s) confirmed: ${matchedDuplicates.join(', ')}`);
    }
    const destination = join(directory, asset.filename);
    const exists = existsSync(destination);
    if (asset.status === 'verified') {
      for (const key of Object.keys(verified)) {
        assert(verified[key] === asset.verified[key], `${asset.id}: verified original changed`);
      }
    }
    if (exists) {
      assert(readFileSync(destination).equals(bytes), `${asset.id}: destination conflict`);
    }
    return { asset, bytes, verified, destination, exists };
  });

  const created = [];
  const tempManifest = manifestPath + '.import.tmp';
  let tempCreated = false;
  try {
    for (const entry of plan) {
      if (entry.exists) continue;
      mkdirSync(dirname(entry.destination), { recursive: true });
      writeFileSync(entry.destination, entry.bytes, { flag: 'wx' });
      created.push(entry.destination);
    }
    const completed = {
      ...manifest,
      status: 'draft-originals-verified',
      assets: plan.map(({ asset, verified }) => ({ ...asset, status: 'verified', verified })),
    };
    writeFileSync(tempManifest, JSON.stringify(completed, null, 2) + '\n', { flag: 'wx' });
    tempCreated = true;
    renameSync(tempManifest, manifestPath);
  } catch (error) {
    if (tempCreated) rmSync(tempManifest, { force: true });
    for (const path of created) rmSync(path, { force: true });
    throw error;
  }
  console.log(`Imported ${plan.length} exact originals. Run intake.mjs check --require-complete.`);
}

try {
  validateManifest();
  const [command = 'check', argument, ...extra] = process.argv.slice(2);
  assert(extra.length === 0, 'Unexpected arguments');
  if (command === 'check') {
    assert(argument === undefined || argument === '--require-complete', 'Unknown check option');
    check(argument === '--require-complete');
  } else if (command === 'import') {
    importOriginals(argument);
  } else {
    throw new Error('usage: intake.mjs check [--require-complete] | import <source-directory>');
  }
} catch (error) {
  console.error(`Campaign intake failed: ${error.message}`);
  process.exitCode = 1;
}
