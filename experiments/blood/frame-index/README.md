# journey-frame-index (Blood sidecar experiment — not adopted)

A Blood Lang kernel that hashes captured frames with FNV-1a 64. It ran
as an adoption-track prototype for ADR 0011 and Phase 3, and **was not
adopted into Journey**: frame indexing has no product consumer, and on
ext4 the built-in Node baselines (`zlib.crc32`, `crypto` SHA-256) hash
the same frames faster than this sidecar without a Blood toolchain:

| Kernel (58 frames, 6.2 MB, ext4, median of 10 runs) | Time     |
| --------------------------------------------------- | -------- |
| `bigint-reference` (original TypeScript FNV-1a 64)  | 286.8 ms |
| `typescript-optimized` (32-bit limbs, no BigInt)    | 37.6 ms  |
| `blood-sidecar` (spawn + read + hash + stdout)      | 13.4 ms  |
| `sha256-native` (Node/OpenSSL, read + hash)         | 5.7 ms   |
| `crc32-native` (`zlib.crc32`, read + hash)          | 2.8 ms   |

The product module (`packages/core/src/capture/frame-index.ts`) and the
`JOURNEY_BLOOD_FRAME_INDEX_BIN` hook were removed after those
measurements. This directory remains as research evidence; nothing in
Journey starts this binary. See
[docs/engineering/blood-next-engine-benchmarks.md](../../../docs/engineering/blood-next-engine-benchmarks.md)
for the full evidence and decision.

## Contract (kept for the experiment benchmark)

For each path argument, one stdout line:

```text
<fnv1a64-hex16> <bytes> <path-as-given>
```

Unreadable files print `ERR <path>` and the process exits 2. FNV-1a
is a checksum for indexing/duplicate detection only, never a
security digest; Journey's export cache keys remain SHA-256.

## Build (pinned toolchain)

Built and tested with Blood **0.0.23** (release archive verified
against its `SHA256SUMS.txt`). Blood is pre-alpha with no
compatibility guarantee before 1.0, and native builds need Clang 16+
(and `lld`) on the host:

```sh
blood test     # 3 tests: FNV values, hex padding, MemFs indexing
blood check && blood lint
blood build -o journey-frame-index
./journey-frame-index 00001.jpg 00002.jpg
```

On this Windows workstation the qualified build ran in WSL2 (Linux
x86-64 archive, user-local Clang 21 + LLD extracted from Ubuntu
packages - no sudo). The Windows Blood archive is experimental and
was not used.

## Benchmark (self-contained)

`scripts/benchmark-kernels.mjs` spawns this binary directly (argument
array, basenames with the frames directory as cwd, bounded stdout) and
compares it with in-script FNV baselines and Node built-ins. It does not
import any Journey product module:

```sh
node scripts/benchmark-kernels.mjs --dir <frames-dir> \
  --blood-bin /path/to/journey-frame-index --runs 10
```
