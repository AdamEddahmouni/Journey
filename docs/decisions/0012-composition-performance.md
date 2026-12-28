# 0012 - Composition caching, frame reuse and bounded workers

- Status: accepted
- Date: 2026-12-26
- Supersedes: none
- Superseded by: none
- Related: [0011 - Blood browser engine](0011-blood-next-engine.md) ·
  [Project Velocity benchmarks](../engineering/project-velocity-benchmarks.md) ·
  [Project Velocity plan](../engineering/project-velocity-plan.md) ·
  [CLI reference](../usage/cli-reference.md)

## Context

An export spends most of its Node CPU time in the compositor. The
[Project Velocity baseline](../engineering/project-velocity-benchmarks.md) measured two costs that
repeat on every output frame:

- The static stage background (linear gradient, radial glow, optional grid), window shadow and
  page backdrop were drawn again for every frame. Skia defers rasterization until
  `canvas.data()`, so the cost appeared inside the pixel read. Timing operations on the same host
  showed the gradient and glow alone at about 15.5 ms and the blurred window shadow at about
  24.9 ms per 1920x1080 frame, against about 6.0 ms for blitting a pre-rendered background.
- `canvas.data()` allocates and copies a fresh 8.3 MB RGBA buffer per frame. Frames in a static
  hold (after the page stops changing and camera and cursor have settled) were drawn and copied
  again even though their pixels were identical to the previous frame.

A further candidate, worker-thread composition, only helps when composition is the bottleneck;
FFmpeg encoding runs as a child process and competes for the same cores. Any parallelism must
therefore stay optional and bounded, and must never change output pixels or order.

## Decision

Keep the CPU canvas compositor as the default and the reference. Add three mechanisms inside it:

1. **Pre-rendered static stage chrome.** One offscreen canvas per renderer holds the stage
   background, window shadow and page backdrop. Each frame blits it with `drawImage`. The same
   `drawStageChrome` function draws the layer and the uncached path, so direct calls to
   `drawStage` (tests, API users) render identically.
2. **Frame-state reuse.** `frameStateSignature` hashes every time-dependent input that can change
   a pixel: source frame, camera pose, cursor pose, the cursor trail's own sampled moments, active
   click-ripple progress and every presentation element's opacity. When consecutive output frames
   have the same signature, the previous RGBA buffer is sent to FFmpeg again instead of redrawing
   and copying. Any new time-dependent drawing input must be added to the signature; a unit test
   pins the current inputs.
3. **Optional bounded worker pool.** `workers: 'auto' | 1..8` (CLI `--workers`). Workers run the
   same `createFrameRenderer` on the compiled `compose-worker.js`, one frame request at a time,
   and transfer each rendered frame's raw buffer back instead of cloning it. The calling thread
   owns frame order, reuse decisions and encoder backpressure (two frames in flight per worker),
   bounds each frame wait by 60 seconds and abort, and closes workers on every failure path.
   `auto` is conservative: at most two workers, only for MP4 `draft`/`balanced` exports of 120
   frames or more at up to 1080p on machines with at least four logical CPUs, at least 8 GiB of
   memory and enough free memory for the estimated worker buffers plus a 1 GiB reserve. Explicit
   counts above 1 are honored and fail loudly when the compiled worker module is missing. Pixels,
   order, format and timing metadata do not depend on the value; a test against the built package
   decodes both outputs with FFmpeg and compares every frame checksum, cancels a running worker
   export without output, and checks that an invalid worker count fails even on a cache hit.

Composition statistics (`outputFrames`, `passes`, `framesRendered`, `framesReused`, `decodeMs`,
`drawMs`, `renderMs`, `writeMs`, `workers`) are reported through `onStats` on the core API and as
`result.compose` in `journey --ci export` JSON. The CPU path stays complete; no GPU, WebGPU or
native dependency is added.

## Consequences

- Single-thread export became about 2.4x faster on the synthetic 1080p benchmark and about 2.9x
  faster end to end on the captured run, with byte-identical MP4 output. Frame reuse skipped
  12.9% of synthetic frames and 49.4% of real-run frames.
- Worker threads add a measured 10-22% wall-time gain in process and about 31% median wall gain
  in repeated interleaved CLI runs at 263 frames after buffer transfer, at the cost of roughly
  120-225 MB more memory depending on workload and measurement method. `auto` selects two
  workers only when the resource gates above pass; `--workers 1` restores the low-memory
  single-thread path. Single-thread peak process-tree memory was 820-931 MB across the measured
  CLI runs; two workers used about 950-1.07 GB. Earlier single runs without buffer transfer
  showed two workers slower, which is why `auto` stays resource-gated and explicit override
  remains available.
- `canvas.data()` still copies one RGBA frame per rendered frame and FFmpeg encoding is now the
  next bottleneck for balanced MP4. Reducing the copy needs a different canvas or encoder
  interface, which is deferred until a GPU or hardware-encoder path is qualified.
- Worker threads need the built `compose-worker.js`; when the compositor runs from TypeScript
  sources (the Vitest unit tests), `auto` and explicit requests resolve to one thread. Parallel
  behaviour is tested against the built package in `tests/integration/compose-parallel.test.ts`.
- Revisit this decision when hardware encoding (for example Intel Quick Sync, already measured
  in the encoder qualification) or a GPU/native compositor candidate is qualified on real
  workloads. Any new time-dependent effect must update `frameStateSignature` first.
