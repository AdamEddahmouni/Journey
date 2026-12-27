# 0013 - Discovery cache integrity, preview isolation and bounded batch exports

- Status: accepted
- Date: 2026-12-26
- Supersedes: none
- Superseded by: none
- Related: [0011 - Blood browser engine](0011-blood-next-engine.md) ·
  [0012 - Composition caching, frame reuse and bounded workers](0012-composition-performance.md) ·
  [Project Velocity plan](../engineering/project-velocity-plan.md) ·
  [Project Velocity benchmarks](../engineering/project-velocity-benchmarks.md) ·
  [CLI reference](../usage/cli-reference.md)

## Context

Sprint 2 of Project Velocity added objective-aware discovery, Studio previews and diagnostics,
declarative batch export and selectable hardware encoders. Independent review found three
correctness risks in the first implementation:

- The discovery cache stored links after the traversal's seen set had filtered them and stored no
  link labels. Warm runs could therefore discover a different graph than cold runs and could not
  rank frontier links by objective.
- Studio draft previews wrote through the normal export path, replacing canonical `video`,
  `durationMs` and `output` fields in `run.json`.
- Batch resume trusted only a settings hash and paths were normalized lexically; concurrent
  processes could share a manifest and a crafted relative path, symlink or junction could escape
  the batch base directory.

## Decision

1. **Discovery cache v4 stores observations, not traversal state.** Each entry keeps the complete
   ordered list of safe same-origin links with labels (`linkDetails`), the page's traversal
   independent link edges and page/view fingerprints. The key covers URL, engine, probe and settle
   budgets, mutation guard and allowlist settings; objective is deliberately not in the key
   because objective changes only re-rank the stored links. On a hit the explorer re-applies its
   origin and destructive-link filters and the current traversal seen set, then orders the
   frontier identically to a cold run. Entries are validated field by field, including nested
   link details and fingerprints; old versions or malformed entries are rejected as misses.
2. **Previews are separate artifacts.** `exportRun` accepts `preview: true`: it writes a unique
   `previews/preview-<time|jobId>.<format>` file, skips the `run.json` update and reports metadata
   through `onResult`. Studio serves previews through an authenticated route limited to that
   directory, marks preview results with explicit provenance (`preview`, `previewOfRunId`,
   `previewUrl`, `canonicalManifestUnchanged`), and keeps canonical video references unchanged on
   success, failure and cancellation. Malformed probe timestamps are rejected by schema validation
   when reading manifests and guarded in the UI, so they cannot crash rendering.
3. **Batch export is identity-checked, contained and single-owner.** A batch spec is versioned and
   strict. Resolved run and output paths must stay inside the approved base directory and output
   root after realpath resolution (including symlinks and Windows junctions). An exclusive lock
   file with dead-PID and corrupt-lock recovery guards manifest ownership; manifests are written
   atomically through a temporary file. The execution identity includes batch spec and identity
   versions, run digest and capture provenance, effective settings, resolved engine, encoder and
   compositor configuration, toolchain versions and host facts. Only a completed output with the
   same identity and an existing non-empty artifact is reused. Unrelated existing files are never
   overwritten. Failures and cancellation remove incomplete new outputs and still write a
   truthful manifest. Batch exports only stored captures; it never replays browser actions.
4. **Hardware encoders stay opt-in.** Software (libx264) remains the default for MP4. Explicit
   `qsv`/`nvenc` require the encoder in `ffmpeg -encoders` and fail with FFmpeg's device error
   plus guidance instead of falling back. `auto` uses the cached preflight probe and falls back
   only before encoding starts. Temporary outputs are removed on failure and existing valid
   exports are never overwritten. Qualification on this host showed lower memory and CPU use for
   QSV, not a full-export speedup.

## Consequences

- Cold and warm discovery produce identical graphs, ordering, fingerprints and accounting for the
  same options; objective changes reuse the same cache entries and only alter ranking. Existing
  cache files from earlier versions are discarded automatically on first read.
- Studio users can iterate with draft-quality previews without risking the canonical export, and
  the diagnostics panel shows engine, capability probe and composition facts without inventing
  missing data.
- Batch resume is stricter than before: a settings-only match is no longer sufficient, so some
  previously resumable outputs are re-exported after toolchain or capture changes. This is
  intentional correctness over convenience.
- No database, daemon or network service was added. Local concurrency remains process-based and
  bounded (1-4 jobs), and batch is not exposed through MCP or Studio in this sprint.
