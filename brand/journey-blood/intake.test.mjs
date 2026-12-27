import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const intake = fileURLToPath(new URL('./intake.mjs', import.meta.url));

// Synthetic structure-only fixture. This deliberately is not artwork or a pixel decode test.
function webpHeader(width = 16, height = 9) {
  const buffer = Buffer.alloc(26);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WEBP', 8);
  buffer.write('VP8L', 12);
  buffer.writeUInt32LE(5, 16);
  buffer[20] = 0x2f;
  buffer.writeUInt32LE((width - 1) | ((height - 1) << 14), 21);
  return buffer;
}

function withFixture(run) {
  const root = mkdtempSync(join(tmpdir(), 'journey-crossover-'));
  try {
    const bytes = webpHeader();
    const manifest = {
      schemaVersion: 1,
      campaign: 'test only',
      status: 'draft-intake',
      assets: [
        {
          id: 'jx-b-01',
          sourceFilename: '111.webp',
          filename: 'originals/identity/first.webp',
          expectedBytes: bytes.length,
          expectedMime: 'image/webp',
          previewAspectRatio: '16:9',
          status: 'awaiting-original',
          verified: null,
        },
        {
          id: 'jx-b-02',
          sourceFilename: '222.webp',
          filename: 'originals/editorial/second.webp',
          expectedBytes: bytes.length,
          expectedMime: 'image/webp',
          previewAspectRatio: '16:9',
          status: 'awaiting-original',
          verified: null,
        },
      ],
    };
    const manifestPath = join(root, 'assets.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    copyFileSync(intake, join(root, 'intake.mjs'));
    const invoke = (...args) =>
      spawnSync(process.execPath, [join(root, 'intake.mjs'), ...args], {
        encoding: 'utf8',
      });
    run({ root, bytes, manifest, manifestPath, invoke });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('pending collection is distinguishable from release-ready collection', () => {
  withFixture(({ invoke }) => {
    assert.equal(invoke('check').status, 0);
    assert.equal(invoke('check', '--require-complete').status, 1);
    assert.match(invoke('check').stdout, /0\/2 verified/);
  });
});

test('incomplete or malformed sources leave the collection unchanged', () => {
  withFixture(({ root, bytes, manifestPath, invoke }) => {
    const before = readFileSync(manifestPath);
    writeFileSync(join(root, '111.webp'), bytes);
    assert.equal(invoke('import', root).status, 1);
    assert.equal(existsSync(join(root, 'originals')), false);
    writeFileSync(join(root, '222.webp'), webpHeader(10, 10));
    assert.equal(invoke('import', root).status, 1);
    assert.equal(existsSync(join(root, 'originals')), false);
    assert.ok(readFileSync(manifestPath).equals(before));
  });
});

test('structurally valid imports are byte-identical, idempotent and detect changed files', () => {
  withFixture(({ root, bytes, manifestPath, invoke }) => {
    writeFileSync(join(root, '111.webp'), bytes);
    writeFileSync(join(root, '222.webp'), bytes);
    assert.equal(invoke('import', root).status, 0);
    assert.equal(invoke('import', root).status, 0);
    assert.equal(invoke('check', '--require-complete').status, 0);
    const updated = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(
      updated.assets[0].verified.sha256,
      createHash('sha256').update(bytes).digest('hex'),
    );
    assert.ok(readFileSync(join(root, updated.assets[0].filename)).equals(bytes));
    const corrupted = Buffer.from(bytes);
    corrupted[25] = 1;
    writeFileSync(join(root, updated.assets[0].filename), corrupted);
    assert.equal(invoke('check', '--require-complete').status, 1);
    assert.equal(invoke('import', root).status, 1);
  });
});

test('asset-specific portrait and wide ratios accept preview rounding without accepting a crop', () => {
  for (const cases of [
    [
      ['3:4', 1152, 1536],
      ['7:3', 1536, 658],
    ],
    [
      ['4:5', 1227, 1536],
      ['768:289', 1536, 578],
    ],
  ]) {
    withFixture(({ root, manifest, manifestPath, invoke }) => {
      cases.forEach(([ratio, width, height], i) => {
        manifest.assets[i].previewAspectRatio = ratio;
        writeFileSync(join(root, manifest.assets[i].sourceFilename), webpHeader(width, height));
      });
      writeFileSync(manifestPath, JSON.stringify(manifest));
      assert.equal(invoke('import', root).status, 0);
      assert.equal(invoke('check', '--require-complete').status, 0);
    });
  }
  withFixture(({ root, manifest, manifestPath, bytes, invoke }) => {
    manifest.assets[0].previewAspectRatio = '3:4';
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(root, '111.webp'), bytes);
    writeFileSync(join(root, '222.webp'), bytes);
    assert.equal(invoke('import', root).status, 1);
    assert.equal(existsSync(join(root, 'originals')), false);
  });
});

test('candidate duplicates are compared byte-for-byte, not deduplicated by name or size', () => {
  withFixture(({ root, bytes, manifest, manifestPath, invoke }) => {
    manifest.assets[0].duplicateCandidates = [
      { sourceFilename: '111(1).webp', expectedBytes: bytes.length },
    ];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(root, '111.webp'), bytes);
    writeFileSync(join(root, '222.webp'), bytes);
    const differing = Buffer.from(bytes);
    differing[25] = 1;
    writeFileSync(join(root, '111(1).webp'), differing);
    const result = invoke('import', root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /differs; review as a separate variant/);
    assert.equal(existsSync(join(root, 'originals')), false);
    writeFileSync(join(root, '111(1).webp'), bytes);
    const accepted = invoke('import', root);
    assert.equal(accepted.status, 0);
    assert.match(accepted.stdout, /identical repeat\(s\) confirmed/);
    assert.equal(invoke('check', '--require-complete').status, 0);
  });
});
