# Journey Project Velocity - sprint plan and ledger

> Public draft: the following development ledger summarizes historical experimental checkpoints. Original private commit identifiers and media evidence are not public branch ancestry or release qualification. Reproduce gates against the proposed public branch before merging.

- Status: active, 2026-12-26. This is a working ledger, not a release announcement.
- Branch: public integration candidate `promotion/blood-next-engine` (squashed promotion of pre-public
  experimental work). Ledger entries below predate that squash; checkpoint identifiers are omitted here.
- Goal: make Journey faster, more useful and more reliable across rendering, browser engines,
  discovery, direction, Studio, automation and release engineering, without weakening its
  local-first, safety or fidelity contracts.
- Decision record for the composition work: [ADR 0012](../decisions/0012-composition-performance.md).
- Measured evidence: [Project Velocity benchmarks](project-velocity-benchmarks.md).

A multi-day sprint cannot be closed in one session. This ledger separates what is **done and
verified this session** from what is **planned and not started**, so another session can resume
without guessing. "Not started" is not a failure claim: the sprint remains open.

## Sprint 2 integration checkpoint (2026-12-26)

- Scope: pre-promotion experimental branch (identifiers omitted); not pushed or released until the
  public squash on `promotion/blood-next-engine`.
- Focused work: discovery cache v4/objective evaluation; preview isolation and hardware encoder
  selection; Studio previews/diagnostics; bounded resumable batch export and CLI wiring; cinematic
  ranking/pacing/framing plus rendered before/after evidence; synthetic application qualification
  corpus. Documentation and evidence recording followed this checkpoint.
- Sprint 2 requirements: A1 discovery cache and objective evaluation **complete and tested**;
  A2 Studio preview isolation and malformed probe timestamps **complete and tested**; A3 batch
  identity/containment/locking/cancellation/cleanup **complete and tested**; A4 encoder selection
  **complete, QSV qualified for memory/CPU only, NVENC unverified**; A5 cinematic review and
  rendered before/after **complete on the synthetic corpus** (no third-party visual study); A6
  synthetic application corpus **complete**, real third-party qualification unchanged; A7 docs,
  ADR 0013, manifest, changelog and compatibility **updated**; A8 full verification results in the
  verification record below; A9 focused commits **done, clean tree after the docs commit**.
- Remaining-risk ledger:
  - NVENC is unverified on this host (no NVIDIA GPU); QSV is host/driver-dependent and is not a
    demonstrated export speedup (software remains the default). Only one 263-frame workload was
    qualified; the quality mapping must be re-measured for other content or FFmpeg builds.
  - No independent human security audit was performed. Batch locks/manifests are local-filesystem
    only and not intended for shared network filesystems; the lock stale-recovery race is bounded
    by PID liveness checks and explicit conflict errors but not formally audited.
  - Real third-party application qualification was not rerun; the ten-fixture corpus is synthetic.
    Blood recording remains unqualified, canvas animation capture is deficient, multimedia capture
    limitations remain, upstream security maturity is limited and native Windows Blood is absent.
  - Cinematic evidence covers the fixed synthetic corpus and one synthetic rendered workload. It
    does not establish visual quality on arbitrary third-party applications; reading-time uses a
    modeled 110 ms/word rule, not a human study.
  - Discovery evaluation is a single wall-time sample per objective on one fixture; it shows
    coverage benefit under a fixed page budget, not fresh-crawl speed. Cache v4 rejects old files
    (intentional one-time miss).
  - GPU/WebGPU compositor feasibility (Sprint 3 B7) is not built; the CPU canvas compositor remains
    the only implementation. macOS, Linux native and another Windows machine were not revalidated.
  - Batch is CLI-only; Studio/MCP integration and higher-level preview/regeneration features are
    Sprint 3 work and are not claimed in Sprint 2.
- Final verification record (all after the last implementation change; logs in `/tmp/` are
  session-local, raw results under `artifacts/velocity/` except where noted):
  - `pnpm verify` exited 0: build, lint, Prettier format check, docs check, typecheck; **120 test
    files passed, 11 skipped (131 total); 1,318 tests passed, 16 skipped (1,334 total)** in 212 s.
  - `pnpm record:e2e` exited 0 with a fresh capability cache: **3 passed, 7 skipped** (opt-in
    J015-J017 and long-recording stay skipped).
  - `pnpm replay:fidelity` exited 0: 36/36 frames compared, mean/p95/max absolute difference 0,
    within tolerance, zero failures.
  - `pnpm benchmark:capture` exited 0: 52.93 captured fps over 5 scroll segments, 248 frames in
    4,685 ms, 0 dropped frames, p95 frame gap 17 ms, max gap 117 ms, capture duration 7,527 ms,
    all seven budgets passed.
  - `node scripts/evaluate-discovery.mjs` exited 0: mean baseline coverage 0.556 -> objective
    coverage 1.000, relevant targets 1.667 -> 7.000, unnecessary pages 2.333 -> 0, all results
    repeatable (3/3), all warm-cache runs browser-free (3/3).
  - `node scripts/qualify-encoders.mjs --run <capture run>` exited 0: balanced medians software
    4,978 ms / 853.4 MB / 1.95 cores / VMAF 98.05; QSV 5,020 ms / 453.2 MB / 1.07 cores / VMAF
    98.05; auto 5,683 ms / 436.2 MB / 0.75 cores / VMAF 98.05; simulated unavailable-hardware
    fallback to libx264 decoded successfully.
  - `node scripts/qualify-applications.mjs` (Chromium) exited 0: 10/10 discovered, planned and
    capture-recorded, 16 pages, 79 targetable controls, 114.0 s total, 401.1 MB peak tree
    memory, zero failures; all four narrow security checks passed.
  - `pnpm docs:sync` + `pnpm check:docs`: 97 documents checked, 121 Markdown files classified,
    all consistent.
  - **Integration qualification rerun (2026-12-26, after a pre-promotion checkpoint)**: `pnpm verify` exited 0
    in 224.15 s: build, lint, Prettier, docs check, typecheck, full tests; **128 test files
    passed, 11 skipped (139 total); 1,376 tests passed, 16 skipped (1,392 total)**. The earlier
    failed rerun exposed two real Studio batch panel defects fixed in a pre-promotion checkpoint: low-contrast
    12 px secondary text (3.98:1) and 7 px horizontal overflow at 320 px; focused browser tests
    `ui.test.ts` + `ui-interactions.test.ts` then passed (18/18). The Vitest worker startup error
    seen once (a pre-promotion checkpoint) did not recur on the clean rerun. Still not rerun: `pnpm record:e2e`,
    `pnpm replay:fidelity`, `pnpm benchmark:capture`, encoder/batch qualification, application
    qualification; independent audit and post-fix quality-lab contact sheets remain pending.
  - **P2 selective regeneration execution (narrow qualified workflow)** adds
    `packages/core/src/regeneration/regenerate.ts` (versioned `RegenerationPlan` build/validate,
    dependency-safe scene independence, explicit-approval execution, digest verification,
    scene-only Chromium recapture, frame/timeline splicing, staging/export/commit and
    `regeneration.json`), CLI `journey assess --plan-out <file>` and
    `journey regenerate <plan> --project <file> --run <dir> --out <dir> --approve`, plus unit (5)
    and real Chromium + FFmpeg integration (1, 18.0 s) tests. Docs/CLI help pass
    (`scripts/cli-help.test.mjs`). Limits: only scenes whose first step is their own same-origin
    navigation are recapturable; review/blocked scenes stop execution; no Studio UI, no
    full-recapture timing comparison and no broad reliability claim.
- Next implementation order (Sprint 3): (1) bounded parallel read-only discovery with sequential
  fallback and memory/concurrency evidence; (2) workflow graph observations vs inferences with a
  fixed task corpus; (3) selective regeneration starting with route/scene provenance and explicit
  freshness states; (4) advanced Studio preview scheduling/cache; (5) Studio batch surface and
  bounded MCP only if security boundaries allow; (6) resource-aware batch/export scheduling using
  the measured QSV memory/CPU tradeoff; (7) time-boxed GPU compositor microbenchmark keeping the
  CPU path default; (8) durable demonstration quality laboratory corpus.

## Sprint 3 checkpoint (2026-12-26)

- Scope: pre-promotion experimental lineage (now squashed into `promotion/blood-next-engine`); Sprint 2
  complete through this checkpoint; not pushed, merged or released at the time of writing.
- Completed Sprint 3 lanes: **B4 advanced Studio preview** (a pre-promotion checkpoint) adds
  `PreviewScheduler`: one active draft preview, up to eight queued previews, same-run supersede
  that aborts older queued/active previews so partial files are cleaned up, FIFO across runs,
  cancellation/failure isolation, and existing preview cache reuse. Studio export requests pass
  through the scheduler and emit a queued event when they wait; final exports and recording jobs
  are not scheduled or superseded. **B6 resource-aware export scheduling** adds batch `encoder`
  selection (spec/defaults/result/identity, hardware limited to MP4), conservative memory-aware
  concurrency planning (960 MiB software/non-MP4/auto, 600 MiB explicit QSV/NVENC, 512 MiB
  reserve), single-worker reduction for auto composition workers when multiple jobs run, the
  recorded `scheduling` block and `journey batch --memory-budget <MiB>` override. See the Sprint 3
  section in [Project Velocity benchmarks](project-velocity-benchmarks.md) for preview and
  complete-batch measurements.
  - **B1 bounded parallel read-only discovery** (a pre-promotion checkpoint) adds a shared deduplicated frontier,
    deterministic result ordering, bounded concurrency 1-4 with isolated contexts in one guarded
    Chromium browser, per-origin cap, independent per-navigation timeouts, cancellation, error
    isolation, cache v4 compatibility, objective priority, sequential fallback (state probing,
    stored session, headed, Blood, worker startup) and stable `parallel` diagnostics. CLI adds
    `journey discover --concurrency <1-4>` and `--navigation-timeout <seconds>`. Opt-in only;
    default remains sequential. `scripts/benchmark-discovery.mjs` raw report in
    `artifacts/velocity/discovery-parallel/benchmark.json`.
  - **B2 workflow graph intelligence** (a pre-promotion checkpoint) adds `packages/core/src/workflow` (versioned v1 graph,
    observed/declared/inferred/unknown provenance, evidence/confidence, stable structural state
    fingerprints, bounded workflow planning, safe form-advance inference) and integrates it into
    deterministic Director planning and `PlanResult.workflow`/`journey plan --json`. The fixed
    8-category synthetic corpus `tests/fixtures/workflow-corpus` + `scripts/evaluate-workflows.mjs`
    compares baseline vs proposed planning and headless execution. See the Sprint 3 benchmarks
    section for measured results and limits.
  - **B3 selective regeneration (assessment/invalidation phase)** (a pre-promotion checkpoint) adds `packages/core/src/regeneration`:
    versioned additive `provenance.json` sidecar written by `recordProject` (scene routes,
    targets, actions, frame/time ranges, camera and presentation digests, capture and toolchain
    identity; canonical recordings and project schema unchanged) plus read-only scene validity
    assessment classified as `current`, `potentially_stale`, `invalidated`, `requires_recapture`,
    `requires_review` or `unknown`, with capture dependency verification, presentation-only
    re-render separation and per-scene recapture estimates. CLI adds `journey assess <project>`
    (live bounded Chromium check or `--no-live`, `--run`, `--out`, `--json`, `--app-version`).
    Selective recapture and output assembly are not implemented; no footage is fabricated or
    stale footage represented as current.
  - **B5 Studio batch workspace** adds `apps/studio/server/batches.ts` (`StudioBatchManager`
    over the core `runBatch` scheduler) and the Studio **Batch exports** panel. Studio accepts
    run ids only (validated against the runs folder with real-path containment), validates
    output specs through the core batch schema, stores each batch under
    `artifacts/runs/.batch-exports/<batch-id>/` with its own manifest/lock, exposes aggregate and
    per-job/per-output progress, scheduling details, failure kinds, cancel, resume of
    stopped/failed/interrupted batches, and confined playback/download of completed outputs.
    Persisted batches reload after a server restart; a manifest left `running` becomes
    `interrupted` and can be resumed. MCP was evaluated and left unchanged (CLI and Studio cover
    batch export; see `docs/usage/studio.md`). Focused tests: `apps/studio/server/batches.test.ts`
    (5) + `apps/studio/server/app.test.ts` (49) passed; Studio typecheck/build passed.
  - **B8 callout clipping fix** (a pre-promotion checkpoint) insets callout bubbles so x: 0 / y: 1 lower-left
    placements keep the rounded border inside the frame; covered by a pixel-edge compositor
    test. The ten-category quality laboratory corpus/harness is not implemented yet.
- **B7 GPU compositor feasibility** (time-boxed research; `scripts/probe-gpu-compositor.mjs`) is
  a documented negative production result: headless Chromium WebGPU reached the Intel Arc 140V
  (`xe-2lpg`) adapter with GPU flags (737 ms launch) and composed a synthetic 1080p source with
  zoom/translation/clipping/alpha, but readback alone averaged 5.64 ms/frame and there is no
  qualified zero-copy path to FFmpeg from Node; the default headless adapter was SwiftShader
  (7.33 ms/frame readback). No production dependency or compositor change was made. Report:
  `artifacts/velocity/gpu/probe.json`; see benchmarks for methodology and limits.
- Not started in Sprint 3: B8 ten-category demonstration quality laboratory and real open-source
  application qualification. Batch Studio UI is implemented
  (API + panel + tests + build) but has not been exercised in a browser session; the CPU canvas
  compositor remains the only implementation and selective recapture/assembly is not
  implemented.
- Sprint 3 risks and limits: the memory-aware scheduler uses conservative static estimates from
  one captured workload and is capped by host free memory by default; an explicit
  `--memory-budget` override shifts responsibility to the caller. QSV remains host/driver
  dependent and is not an automatic policy or a demonstrated single-export speedup; NVENC is
  still unverified. Preview measurements are one synthetic captured run and do not include UI
  transport or human latency studies; queue behavior is verified by unit/integration tests.
  Parallel discovery is qualified only on synthetic loopback graphs with single-host samples,
  opt-in concurrency, and sequential fallback for stateful modes; peak memory rises about
  76-97% at concurrency 4 on the 50/100-page graphs. Workflow graph evaluation uses 8 synthetic
  single-page fixtures and exact-match expectations with one sample; it does not establish
  generalization to real applications or visual quality. Batch Studio integration, selective recapture/assembly and the quality laboratory still need
  implementation; GPU composition feasibility has not been prototyped, so no GPU claim is made.
  Regeneration provenance from `recordProject` has no content fingerprint (no extra discovery
  pass), so new recordings assess as `potentially_stale` until snapshot evidence is supplied;
  fingerprints do not prove visual equivalence.
- Sprint 3 verification (after the final Sprint 3 code and documentation changes; logs in
  `/tmp/`):
  - `pnpm verify` exited 0: build, lint, Prettier format check, docs check, typecheck and full
    test suite; **121 test files passed, 11 skipped (132 total); 1,331 tests passed, 16 skipped
    (1,347 total)** in 210.69 s.
  - Focused Sprint 3 tests exited 0: `pnpm exec vitest run packages/core/src/batch.test.ts
apps/cli/src/batch-command.test.ts apps/studio/server/preview-scheduler.test.ts
apps/studio/server/export-diagnostics.test.ts` -> 4 files, 39 tests passed (batch 24, Studio
    diagnostics/previews 7, preview scheduler 6, batch CLI 2).
  - `node scripts/benchmark-batch.mjs --run <capture run>` exited 0: six complete-batch cases
    (software/QSV, jobs 1/2, auto/host budget vs explicit 4096 MiB); results in the Sprint 3
    benchmarks section.
  - `node scripts/benchmark-previews.mjs --run <capture run>` exited 0: first draft preview
    4,007 ms, repeated cached preview 219 ms, changed-stage preview 2,265 ms, peak tree memory
    648.7 MB; results in the Sprint 3 benchmarks section.
  - B1/B2 checkpoint tests: `pnpm exec vitest run packages/core/src/explorer/parallel-discovery.test.ts`
    -> 8 passed; `pnpm exec vitest run packages/core/src/workflow/index.test.ts packages/core/src/director`
    -> 4 files, 70 tests passed (workflow 9, director index 37, ai 20, integration 4);
    `pnpm --filter @journey/core typecheck` exited 0; `node scripts/benchmark-discovery.mjs` exited 0
    (raw report `artifacts/velocity/discovery-parallel/benchmark.json`);
    `node scripts/evaluate-workflows.mjs` exited 0 with 8/8 fixture plans/executions (raw report
    `artifacts/velocity/workflows/evaluation.json`); B3 tests:
    `pnpm exec vitest run packages/core/src/regeneration/index.test.ts packages/core/src/replay/provenance.test.ts apps/cli/src/assess.test.ts`
    -> 3 files, 18 tests passed (assessment 15, real headless Chromium capture-only provenance 1,
    CLI assess 2); `pnpm exec vitest run scripts/cli-help.test.mjs` passed; `pnpm check:docs`:
    97 documents checked, 121 Markdown files classified, all consistent.
  - `pnpm docs:sync` + `pnpm check:docs`: 97 documents checked, 121 Markdown files classified,
    all consistent.
  - **Integration qualification rerun (2026-12-26, after a pre-promotion checkpoint)**: `pnpm verify` exited 0
    in 224.15 s: build, lint, Prettier, docs check, typecheck, full tests; **128 test files
    passed, 11 skipped (139 total); 1,376 tests passed, 16 skipped (1,392 total)**. The earlier
    failed rerun exposed two real Studio batch panel defects fixed in a pre-promotion checkpoint: low-contrast
    12 px secondary text (3.98:1) and 7 px horizontal overflow at 320 px; focused browser tests
    `ui.test.ts` + `ui-interactions.test.ts` then passed (18/18). The Vitest worker startup error
    seen once (a pre-promotion checkpoint) did not recur on the clean rerun. Still not rerun: `pnpm record:e2e`,
    `pnpm replay:fidelity`, `pnpm benchmark:capture`, encoder/batch qualification, application
    qualification; independent audit and post-fix quality-lab contact sheets remain pending.
  - **P2 selective regeneration execution (narrow qualified workflow)** adds
    `packages/core/src/regeneration/regenerate.ts` (versioned `RegenerationPlan` build/validate,
    dependency-safe scene independence, explicit-approval execution, digest verification,
    scene-only Chromium recapture, frame/timeline splicing, staging/export/commit and
    `regeneration.json`), CLI `journey assess --plan-out <file>` and
    `journey regenerate <plan> --project <file> --run <dir> --out <dir> --approve`, plus unit (5)
    and real Chromium + FFmpeg integration (1, 18.0 s) tests. Docs/CLI help pass
    (`scripts/cli-help.test.mjs`). Limits: only scenes whose first step is their own same-origin
    navigation are recapturable; review/blocked scenes stop execution; no Studio UI, no
    full-recapture timing comparison and no broad reliability claim.
  - Not rerun after Sprint 3: `pnpm record:e2e`, `pnpm replay:fidelity`, `pnpm benchmark:capture`,
    discovery evaluation, encoder qualification and application qualification. Their Sprint 2
    results above remain the latest evidence; Sprint 3 changed Studio preview scheduling, batch
    export/scheduling, discovery, Director workflow planning and docs, with focused tests and
    preview/batch/discovery/workflow runs covering the changed paths.
- Remaining implementation order: (1) B8 durable demonstration quality laboratory corpus
  (ten required categories) and rendered contact-sheet evidence (the lower-left callout fix is
  done); (2) B7 time-boxed GPU compositor microbenchmark (record a negative result if not
  beneficial); (3) real open-source application qualification with self-hosted local apps;
  (4) selective recapture/output assembly on the B3 assessment foundation; (5) Sprint 4
  intelligence layer (objective profiles, presentation variants, semantic editing, diagnostics,
  CI maintenance); (6) browser-session verification of the Studio batch panel and preview
  scheduling latency/resource measurements through the Studio HTTP path.

## 1. Non-negotiable rules (condensed)

- Chromium stays the qualified default; Blood stays experimental, explicit-only for recording
  and unchanged by this sprint.
- The protocol is untouched; no new action, project field or schema version.
- No new dependency, telemetry, network service, paid API or automatic download was added.
- Output fidelity is preserved: every composition variant was checked against the pre-change
  output bytes and decoded frames, not only against a file hash.
- Evidence is labelled with its host, boundary and sample count. Single runs are not called
  benchmarks; a negative result is recorded.
- Work stays in focused commits on `promotion/blood-next-engine`; no push, merge or release.

## 2. Milestone ledger

| Milestone                      | Status         | What is true now                                                                                                                                                                                                                  |
| ------------------------------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V0 - Baseline                  | done           | Branch state verified clean at a pre-promotion checkpoint; host, Node, pnpm, FFmpeg and GPU inspected; architecture map written; pre-change export baseline measured and saved; composition profiling located the per-frame cost. |
| V1 - Foundation and quick wins | done (scoped)  | Static stage chrome cached; identical output frames reused; composition statistics exposed; CLI `--workers`; nine new tests; ADR 0012; benchmark script; no other workstream foundations started.                                 |
| V2 - Performance engine        | partial        | Composition slice complete and qualified on two workloads. Optional worker pool implemented and proven output-identical. GPU prototype not built; hardware encoding not adopted; dirty-region rendering not attempted.            |
| V3 - Intelligent exploration   | not started    | Existing per-page discovery cache already reuses unchanged pages and only launches a browser for a miss; no new discovery or graph work was done this session.                                                                    |
| V4 - Cinematic intelligence    | not started    | Existing deterministic planner, narrative scenes, camera planning and scoring are unchanged. No new quality evaluation was run.                                                                                                   |
| V5 - Creator productivity      | not started    | Studio was not modified. The engine's new `onStats` callback and CLI diagnostics are the only new diagnostic surface.                                                                                                             |
| V6 - Integration               | not applicable | Only one implementation workstream changed; no cross-workstream interface conflicts to resolve.                                                                                                                                   |
| V7 - Independent qualification | partial        | Full `pnpm verify`, focused media and parallel tests, composition benchmarks and documentation were run. Independent security/code review, real third-party applications and WSL2 qualification remain unavailable.               |

## 3. Workstream status

| Workstream                            | Priority | Status               | Delivered or assessed this session                                                                                                                                                                                                                                                                                      | Remaining                                                                                                                                                                                                                         |
| ------------------------------------- | -------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 00 Baseline, architecture, audit      | P0       | done (session scope) | Branch/checkout inventory; host/tool matrix; ownership map; baseline export measurements; audit of the compositor hot path; identified that `canvas.data()` flushes deferred drawing and copies 8.3 MB per frame; found that a transient screencast probe failure was cached as an unsupported Chromium for seven days. | Independent review; formal threat-model review; automated architecture dependency graph; capability-probe cache fix (do not persist transient failures).                                                                          |
| 01 Accelerated composition and export | P0       | partial, measured    | Cached static stage chrome; frame-state reuse; bounded worker pool; `onStats`; CLI `--workers` and `compose` in CI export JSON; benchmark script; byte-identical output evidence.                                                                                                                                       | GPU/WebGPU/native compositor prototype; opt-in hardware encoder qualification on real captures; dirty-region/layer recomposition; adaptive worker policy tied to encoder load; long/high-resolution and portrait workload matrix. |
| 02 Multi-engine qualification         | P0       | not started          | Blood scope and code unchanged; read of existing evidence only.                                                                                                                                                                                                                                                         | Realistic compatibility corpus (10+ apps); cross-engine fidelity and safety matrix; Blood network interception timeout investigation; capability registry extensions; adaptive selection rules.                                   |
| 03 Intelligent discovery              | P1       | assessed, no change  | Confirmed the persistent discovery cache is per page: hits reuse map sections and skip browser launch, misses are rediscovered; cache keys cover engine, budgets, guard settings and allowlist.                                                                                                                         | Route/DOM fingerprints, view-level invalidation diagnostics, bounded parallel exploration, richer semantic graphs with confidence, objective-aware ordering, cache security extensions.                                           |
| 04 Cinematic intelligence             | P1       | not started          | Read existing deterministic narrative/scoring code paths; no behaviour changed.                                                                                                                                                                                                                                         | Story arc improvements, transparent action scoring changes, adaptive framing, pacing presets, fixed-objective plan-quality evaluation.                                                                                            |
| 05 Studio productivity                | P1       | not started          | Composition timing is available from the engine for a future diagnostics panel; Studio has no new UI.                                                                                                                                                                                                                   | Scene-level preview cache, draft previews, timing/capability diagnostics panel, editing latency profiling, artifact cleanup.                                                                                                      |
| 06 Batch processing and automation    | P1       | not started          | None.                                                                                                                                                                                                                                                                                                                   | Declarative batch spec, bounded scheduler, resumability, multi-format reuse from stored captures, CI demonstration workflows.                                                                                                     |
| 07 Native acceleration research       | P2       | assessed, no code    | Retained the prior negative result for the Blood frame-index sidecar and the SHA-256 cache-key restriction. After this session's change the remaining bottlenecks are the RGBA copy and encoding, not graph/hash kernels.                                                                                               | Fair comparative kernel work only after profiling a genuine bottleneck; GPU/native compositor study; Blood/Rust/WASM comparison on the same consumer.                                                                             |
| 08 Quality, security, release         | P0       | partial              | Nine new tests; full verification; benchmark evidence; ADR 0012; CLI/usage documentation; changelog; manifest sync. No protocol, dependency or release changes.                                                                                                                                                         | Independent audit (not available in-session); real-application qualification; WSL2 and optional-hardware verification; draft PR preparation and review notes.                                                                     |

## 4. Baseline (verified this session)

Environment on the development laptop:

- Windows 11 build 10.0.26300, x64. WSL2 Ubuntu is present; this session did not use it.
- Intel Core Ultra 7 256V, 8 logical processors, 16,687,722,496 bytes of memory.
- Intel Arc 140V integrated GPU with shared memory; no NVIDIA device on this host.
- Node v22.23.5, pnpm 11.9.0, FFmpeg and ffprobe 9.0 full build.
- Workspace versions: `@journey/core` 0.3.0, Canvas `@napi-rs/canvas` 1.2.1, Playwright 1.66.1,
  Zod 4.6.7, TypeScript 6.0.3, Vitest 5.1.2.

Repository state at the start: pre-promotion experimental branch, clean; `main` in the primary
checkout untouched; unrelated local branch `v0.3.0/future-multiclip` left alone.

Baseline evidence:

- Pre-change test checkpoint from the previous task: 110 test files passed, 10 skipped; 1,219
  tests passed, 15 skipped via `pnpm verify`.
- Pre-change synthetic composition export (new benchmark script, 1920x1080, balanced MP4, 186
  frames): 9,140 ms and 8,540 ms, median 8,840 ms; output SHA-256 `46cad4d3...`.
- Pre-change captured-run CLI export (real Chromium capture benchmark run, 263 frames):
  11,611 ms / 13,075 ms wall; 918.4 MB / 898.5 MB peak process tree; 21.1 s / 20.5 s summed
  live-tree CPU; output SHA-256 `fe924cb5...` (both runs identical).
- Prior CPU profile: 70.5% of export Node samples in `renderFrame`.
- Baseline test and build commands: `pnpm verify` (build, lint, format check, docs check,
  typecheck, tests), `pnpm record:e2e`, `pnpm replay:fidelity`, `pnpm benchmark:capture`,
  `pnpm docs:sync`, `pnpm check:docs`.

Architecture dependency map (relevant path):

```text
apps/cli (commands.ts) ─┐
apps/studio/server ─────┼─→ packages/core/src/replay/index.ts (exportRun, recordProject)
apps/cli mcp.ts ────────┘        │
                                 ├─→ capture/compositor.ts (composeVideo, drawStage, stats, workers)
                                 │        ├─→ motion/index.ts (camera, cursor, ripples)
                                 │        ├─→ capture/layout.ts, capture/frames.ts, timeline.ts
                                 │        ├─→ capture/compose-worker.ts (worker thread, built dist only)
                                 │        └─→ @journey/protocol (presentation elements, brand)
                                 ├─→ replay/cache.ts (content-addressed export cache)
                                 └─→ explorer/discovery cache (separate; per-page, opt-in)
FFmpeg (child process) ← raw RGBA frames from compositor
```

Observations from the V0 review:

- The compositor was re-rasterizing static stage chrome every frame and copying an 8.3 MB RGBA
  buffer per frame; static output frames were still redrawn.
- The export cache key (`ExportCache`) includes renderer version, timeline, frames, presentation,
  overlays, branding and settings; composition optimizations that change no pixels cannot make a
  cached artifact stale, and `EXPORT_CACHE_VERSION` was left at 1 for that reason.
- `composeVideo` is also called directly by `recordProject`; `record` still closes its browser
  context before composing, so worker memory does not overlap a browser context in the CLI record
  path.
- Parallel composition must not become an untested "auto backend": it shares the exact frame
  renderer, and its only difference is which thread draws a frame. It is explicitly tested
  against the built package for identical decoded frames.
- **Capability probe cache finding (not fixed this session).** An OS temp cache entry from an
  earlier session (`/tmp/journey-engine-capabilities`, Chromium 161.0.8219.4, 2026-12-26
  04:48 UTC) had `supported: false` because the `screencast` probe failed once with
  `cdpSession.send: Protocol error (Page.startScreencast): Not attached to an active page`. That
  entry is reused for up to seven days, so the first `pnpm record:e2e` run this session failed the
  capture-only assertion `browserEngineProbe.supported === true`. Re-running with a fresh
  `JOURNEY_CAPABILITY_CACHE_DIR` probed live and passed all six checks. A transient transport
  failure should not be cached as an unsupported engine (or the failing check should be retried
  once before persisting). Chromium runs were not blocked by the entry; only provenance and the
  test expectation were affected. Left out of this composition-focused change set.
- No other confirmed defects were found in the engine-selection or discovery-cache reads; no
  corrective changes were made there.

## 5. What this session delivered

Code:

- `packages/core/src/capture/compositor.ts`: `createStageLayers` and `drawStageChrome`
  pre-render the static background, grid, window shadow and backdrop once per renderer;
  `drawStage` blits that layer. `frameStateSignature` covers source frame, camera, cursor,
  cursor trail moments, click ripple progress and presentation element opacity; equal signatures
  reuse the previous raw frame buffer. `createFrameRenderer` is the single frame renderer used by
  the calling thread and workers. `composeVideo` accepts `workers` and `onStats`.
- `packages/core/src/capture/compose-worker.ts`: worker-thread entry that renders requested
  frames with the same renderer. The main thread owns ordering, reuse and backpressure; the
  in-flight window is bounded to two frames per worker.
- `packages/core/src/replay/index.ts`: `ExportOptions.workers` and `ExportOptions.onStats` pass
  through to the compositor; a cache hit reports no composition statistics because no frames are
  composed.
- `apps/cli/src/commands.ts`: `export --workers <n>` (`auto` or 1-8, validated before touching
  the run) and `result.compose` in `journey --ci export` JSON.
- `scripts/benchmark-composition.mjs`: deterministic synthetic workload plus an existing-run
  mode; reports median, min, max, Node RSS, output hashes and composition statistics per worker
  variant; generates its workload in a child process to keep RSS samples clean.
- Tests: compositor pixel-equality and signature tests; statistics and reuse integration test
  against real FFmpeg; CLI validation test; built-package parallel equivalence and worker
  failure tests.

Documentation: [ADR 0012](../decisions/0012-composition-performance.md),
[Project Velocity benchmarks](project-velocity-benchmarks.md), this plan, the
[CLI reference](../usage/cli-reference.md) export option and CI payload rows, and `CHANGELOG.md`.

Results (details and limitations in the benchmarks document):

- Synthetic workload, single thread: 8,840 ms baseline median to 3,750 ms median, **-57.6%**,
  output byte-identical.
- Synthetic workload, `auto` (two workers): 3,375 ms median, **-61.8%** versus baseline;
  three workers 3,149 ms median (not default).
- Captured run, in process: 3,750 ms single thread; 2,927 ms with two workers (**-21.9%**);
  130 of 263 output frames reused (49.4%); all outputs byte-identical to the pre-change file.
- Captured run, CLI single runs: 4,494 ms with `--workers 1` (830.6 MB peak process tree) and
  4,878 ms with the two-worker default (1,052.9 MB) versus an 11.6-13.1 s / 899-918 MB baseline;
  all three files byte-identical.
- Memory: single-thread peak tree memory was 8-10% lower than baseline; the two-worker default
  uses about 15-17% more peak tree memory. This is a documented tradeoff, not a memory win.

### Verification record

- Focused unit tests: `pnpm exec vitest run packages/core/src/capture/compositor.test.ts
apps/cli/src/commands.test.ts` - 21 compositor tests and 25 CLI tests passed.
- Media integration: `pnpm exec vitest run packages/core/src/capture/media.test.ts` - 22 passed.
- Built-package parallel integration: `pnpm exec vitest run
tests/integration/compose-parallel.test.ts` - 2 passed.
- Full verification after the final code and documentation change: `pnpm verify` exited 0 -
  build, lint, format check, docs check and typecheck passed; **111 test files passed, 10 skipped
  (121); 1,226 tests passed, 15 skipped (1,241)**, test duration 185.68 s. The baseline before
  this sprint was 110 passed files / 1,219 passed tests with the same 10 files and 15 tests
  skipped, so the seven new tests are the delta.
- Documentation: `pnpm docs:sync` regenerated the indexes and status page; `pnpm check:docs`
  passed with 96 documents checked and 120 Markdown files classified.
- Opt-in E2E: `pnpm record:e2e` on the default capability cache failed one assertion
  (`browserEngineProbe.supported` was false from the stale temp cache entry described above);
  recorded and export paths in the other two tests passed. With a fresh
  `JOURNEY_CAPABILITY_CACHE_DIR`, `pnpm record:e2e` exited 0 with **3 tests passed, 7 skipped**
  (record + replay-fidelity E2E tests run; long-recording and J015-J017 stay opt-in/skipped).
  Vitest runs from TypeScript sources, where the compiled worker module is absent, so E2E covers
  the single-thread composition path; worker equivalence is covered by the built-package test.
- Not run this session: `pnpm replay:fidelity` as a standalone script (the record E2E file in
  `tests/e2e/replay-fidelity.test.ts` stayed skipped), `pnpm benchmark:capture`, WSL2 checks, and
  any hardware-encoder benchmark.

## 6. Sprint success criteria - honest scorecard

| Criterion from the brief                               | Result this session                                                                                                                                                                                                                  |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1.25-2x faster composition on representative workloads | Achieved and exceeded on the two measured workloads: 2.36x single-thread synthetic, about 2.9x single-thread CLI on the captured run, with byte-identical output.                                                                    |
| 20% or more lower full-export time                     | Achieved: -58% to -67% end-to-end wall time in the measured comparisons.                                                                                                                                                             |
| 20% or more lower peak memory                          | **Not achieved as a default.** Single-thread peak tree memory is 8-10% lower; two-worker default is about 15-17% higher. Frame reuse removes about 1.08 GB of temporary frame copies on the captured run, but peak RSS is not lower. |
| Meaningfully faster fresh discovery                    | Not addressed this session. Cached discovery already skips browser launch; fresh discovery is unchanged.                                                                                                                             |
| Faster repeated editing and preview                    | Partially assisted by faster re-export; Studio preview/editing itself is unchanged.                                                                                                                                                  |
| Improved objective coverage in deterministic planning  | Not addressed.                                                                                                                                                                                                                       |
| Fewer redundant actions and navigation                 | Not addressed.                                                                                                                                                                                                                       |
| Zero known regressions in qualified workflows          | No regression observed: full test suite and byte-identical export outputs; independent and real-app qualification not done.                                                                                                          |
| Zero new critical safety defects                       | No safety-boundary code changed. Independent review not available.                                                                                                                                                                   |
| Reproducible browser compatibility evidence            | Not advanced this session; prior Blood evidence retained.                                                                                                                                                                            |
| Qualified cross-platform behaviour                     | Windows verified; WSL2 not run this session; no second machine.                                                                                                                                                                      |

## 7. Opportunity backlog

| Proposal                                          | User value                                          | Feasibility             | Dependencies              | Size | Risks                                               | Evaluation                                               | Order |
| ------------------------------------------------- | --------------------------------------------------- | ----------------------- | ------------------------- | ---- | --------------------------------------------------- | -------------------------------------------------------- | ----- |
| Opt-in hardware encoding (QSV/VT/NVENC)           | Large export-time cut now that encoding dominates   | High                    | Capability probe; FFmpeg  | M    | Quality mapping differs from CRF; hardware-specific | Real captured frames, VMAF/SSIM, compatibility, fallback | 1     |
| GPU compositor feasibility prototype              | Largest remaining composition cost (RGBA copy/draw) | Medium                  | New native/WebGPU dep     | L    | Dependency/distribution; text/font fidelity         | Pixel and timing comparison on fixed frames              | 2     |
| Scene-level preview cache and incremental render  | Faster Studio iteration                             | Medium                  | Studio job pipeline       | L    | Cache invalidation; storage bounds                  | Preview wall time, invalidation tests                    | 3     |
| Real application qualification corpus             | Credible compatibility claims                       | Medium                  | 10+ local apps/fixtures   | L    | Application drift; maintenance                      | Recorded matrix per app and engine                       | 4     |
| Objective-aware discovery ordering                | Better plans per discovery second                   | Medium                  | Explorer graph data       | M    | Hidden-state side effects; parallel safety          | Fixed-objective plan quality and latency benchmarks      | 5     |
| Adaptive worker policy by encoder load            | Keep speed without default memory cost              | Medium                  | Encoder framing; profile  | S-M  | Probing overhead; flakiness                         | Wall/RSS across quality presets and workloads            | 6     |
| Declarative batch demonstrations                  | Team/CI automation                                  | Medium                  | Versioned spec; scheduler | L    | Retry and side-effect rules                         | Job isolation, resumability, cancellation tests          | 7     |
| Native/Blood kernel comparison on a measured need | Long-term engine learning                           | Low until a need exists | Profiling evidence        | S    | Complexity without consumer                         | Must name consumer and beat optimized TS baseline        | 8     |

## 8. Remaining tasks and resume points

1. Run the full verification and any opt-in E2E checkpoint after the last code change and record
   the exact counts here (see section 5 verification record).
2. Review the complete sprint diff and create focused commits with conventional messages; leave
   the branch unpushed.
3. If continuing the sprint, start with hardware encoding (backlog item 1): adapt
   `scripts/benchmark-encoders.mjs` evidence to a real `record` capture, define an opt-in
   capability probe and fallback, and add real-frame quality checks before enabling anything.
4. Then take Studio incremental previews and the discovery intelligence workstreams; neither has
   a dependency on the composition change.
5. Independent human security/code review and real-application qualification remain open gates
   for any promotion beyond the experimental branch.

## 9. Explicitly not done

- No GPU, WebGPU, Rust, WASM or Blood kernel was added; the CPU canvas path is still the whole
  production implementation.
- No hardware encoder is enabled by default or by flag; only research exists.
- No change to browser engines, discovery semantics, the Director, Studio UI, MCP tools, the
  protocol, desktop code or the release process.
- No real third-party applications were tested. No independent audit was performed. No push,
  merge, PR or release happened.

## Integration and intelligence checkpoint (2026-12-26)

- Scope: `promotion/blood-next-engine`, unpushed and unmerged. Latest work: a pre-promotion checkpoint batch panel
  contrast/overflow fix and lint/format cleanup; a pre-promotion checkpoint narrow selective regeneration
  execution, plan CLI and tests; a pre-promotion checkpoint post-audit hardening.
- Verification: the full `pnpm verify` after a pre-promotion checkpoint exited 0 in 235.55 s with **130 test files
  passed, 11 skipped (141 total); 1,382 tests passed, 16 skipped (1,398 total)**
  (`/tmp/verify-final4.log`). After a pre-promotion checkpoint, focused regeneration unit/integration tests (6)
  and Studio batch tests (5) passed. The final full `pnpm verify` after a pre-promotion checkpoint also exited 0
  in 233.01 s with **130 test files passed, 11 skipped (141 total); 1,382 tests passed, 16
  skipped (1,398 total)** (`/tmp/verify-final5.log`).
- Independent audit (read-only, static) reviewed regeneration execution, CLI and Studio batch
  files. It reported six confirmed findings: scene independence ignored earlier mutations or
  storage state; symlinked output parents could resolve into the source run; Studio batch
  junction directories could escape the batch root; frame file contents were not checked;
  post-commit report failure could leave a partial destination; and plan summary fields were not
  checked. All six were addressed in a pre-promotion checkpoint. Residual audit limits: the Studio batch panel
  still lacks a real-browser end-to-end create/progress/cancel/resume/playback run; stateful
  authenticated applications remain outside the independently recapturable scope by design.
- Status by lane:
  - P0 verification closed: full suite passes after a pre-promotion checkpoint.
  - P1 quality laboratory: ten-category corpus and evidence evaluator exist, but full per-case
    record/export/contact-sheet qualification and portrait export are not done.
  - P2 selective regeneration: narrow workflow implemented and tested with real Chromium +
    FFmpeg; original artifacts preserved; review/blocked scenes stop execution; no Studio UI.
  - P3 Studio browser review: contrast and 320 px overflow fixed and focused browser tests pass;
    batch panel create/progress/cancel/resume/playback has not been exercised in a real browser.
  - P4-P9 (objective profiles, presentation variants, semantic editing, diagnostics, CI
    maintenance, real open-source application qualification): not implemented in this session.
- Next work in order: (1) rerun and confirm full `pnpm verify` after a pre-promotion checkpoint; (2) actual Studio
  browser exercise of batch panel and critical workflows; (3) full quality-lab per-case
  record/export/contact-sheet run with post-fix visuals and portrait variant; (4) objective
  profiles, presentation variants, semantic editing, diagnostics and CI maintenance;
  (5) self-hosted open-source application qualification; (6) add automated junction/symlink
  containment tests.

## Next engineering phase checkpoint (2026-12-27)

- Scope: `promotion/blood-next-engine`, unpushed and unmerged. Checkpoint base a pre-promotion checkpoint.
- Commits in this window: a pre-promotion checkpoint automated junction/symlink containment, concurrent-output
  and source frame-tamper tests; a pre-promotion checkpoint objective profiles, presentation variants,
  presentation diagnostics and CLI integration; a pre-promotion checkpoint capability documentation and open
  lanes ledger.
- Repository instructions read: `AGENTS.md`, `CLAUDE.md`, the Project Velocity plan/benchmarks,
  `docs/architecture/overview.md` (ledger context), ADR index and CLI help contract.
- Lane status, honestly:
  - **A1 Studio real-browser qualification: not started.** The Studio batch panel was not
    exercised in a real browser or at the requested widths; no new screenshots or traces were
    captured. Existing UI browser tests from earlier commits remain the latest evidence.
  - **A2 quality laboratory: not started in this window.** The ten-case corpus and evaluator
    remain unchanged; no new recordings, compositions, contact sheets or portrait qualification
    were produced. Earlier `artifacts/velocity/quality-lab/report.json` is unchanged evidence.
  - **A3 selective regeneration: containment/regression tests added, benchmark not run.**
    a pre-promotion checkpoint adds automated junction parent rejection, concurrent execution (one winner, one
    rejection), source frame-content tamper rejection and Studio junction-root rejection.
    No full-recapture versus selective-recapture timing/memory/fidelity comparison was run; the
    earlier 3-scene real Chromium + FFmpeg integration test remains the only media evidence.
    Stateful scenes remain blocked by design.
  - **B1 objective profiles: core and CLI planning integration complete as a bounded first
    slice.** Nine versioned deterministic built-ins, validation/error paths and tests exist in
    `packages/core/src/objectives`. `journey plan/generate --objective-profile <id>` wires focus
    terms into discovery and workflow objectives, applies duration target when
    `--target-duration` is absent, and caps max steps when `--max-steps` is absent. Omitted
    profile keeps previous behavior (tested). Camera/callout/pacing/completion directives are
    returned but not yet applied by the Director.
  - **B2 workflow intelligence: unchanged** beyond consuming profile focus terms when requested.
  - **B3 demonstration director: unchanged.** No narrative rewrite or duration-budget director
    evaluation was run.
  - **C1 presentation variants: core and CLI presentation-only export complete as a first
    slice.** Six versioned presets resolve to existing validated presentation fields and export
    options without recapture; `journey export --presentation-variant <id>` applies theme, fps,
    stage, motion and pace. Unsupported controls (portrait reframing, transitions, cursor trail,
    callout synthesis) are marked in the support map. Variant export default format/quality are
    not used by the CLI because existing `--format`/`--quality` defaults stay authoritative.
  - **C2 semantic editing: not started.**
  - **C3 presentation diagnostics: core + CLI complete as a first slice.** Pure deterministic
    analyzer plus `journey diagnose <project> [--run <dir>] [--json]`; measured defects are
    separated from heuristic recommendations, evidence is attached, and missing timeline/frame
    evidence is reported as not evaluated. Studio integration is not done.
  - **D1 CI maintenance and D2 Studio regeneration: not started.** Existing CLI assess/plan/
    regenerate and batch commands are unchanged.
  - **E real open-source applications: not started.** No local OSS applications were installed
    or qualified.
  - **F performance/engine suites: partial.** `pnpm verify` after a pre-promotion checkpoint exited 0 in
    249.23 s: **134 test files passed, 11 skipped (145 total); 1,410 tests passed, 16 skipped
    (1,426 total)** (`/tmp/verify-next1.log`). `pnpm record:e2e` exited 0 with a fresh capability
    cache (3 passed, 7 skipped; `/tmp/e2e-next1.log`). `pnpm replay:fidelity` exited 0 (1 test;
    mean/p95/max absolute difference 0, within tolerance, no failures; `/tmp/replay-next1.log`).
    `pnpm benchmark:capture` exited 0: 53.79 captured fps, 252 frames in 4,685 ms, 0 dropped,
    p95 frame gap 17 ms, max gap 34 ms, capture duration 7,530 ms, all seven budgets passed
    (`/tmp/bench-next1.log`). Discovery concurrency, workflow evaluation, encoder, batch,
    selective-regeneration and application qualification benchmarks were not rerun; Blood
    qualification was not rerun. GPU compositor remains a closed negative result.
  - **G marketing evidence and footage: not started.** No new videos, raw recordings, contact
    sheets, screenshots or claims manifest were produced in this window. Existing artifacts under
    `artifacts/` (gitignored) and the archived cinematic evidence is unchanged.
- Architectural changes: new modules `packages/core/src/objectives`, `variants` and
  `diagnostics`, exported from core; optional `objectiveProfile` fields on `PlanRequest`,
  `NarrativePlanOptions` and `PlanResult`; CLI options `--objective-profile`,
  `--presentation-variant` and the new `diagnose` command. Protocol schema, browser default
  Chromium, Blood experimental status and safety boundaries are unchanged.
- ADR: [0014](../decisions/0014-objective-profiles-variants-diagnostics.md). New reference:
  [Objective profiles, variants and diagnostics](objective-profiles.md).
- Risks/limits: profile/variant/diagnostic quality is covered by unit and synthetic tests only;
  no real-app or media benchmark validates their usefulness. Objective profile planning effects
  are intentionally narrow. Variant mapping does not reframe portrait captures. Diagnostics can
  return zero findings when timeline/frame evidence is absent, and the CLI smoke test confirmed
  that partial state. Junction tests use Windows junctions (`symlinkSync(..., 'junction')`) and
  directory symlinks elsewhere.
- Next steps: (1) actual Studio browser exercise at the requested widths plus quality-lab full
  per-case media run and inspection; (2) selective versus full recapture measurements;
  (3) wire objective profile camera/callout/pacing directives and presentation variants into
  Studio, semantic editing and diagnostics panel; (4) real-app qualification and evidence
  footage with a verified claims manifest; (5) rerun discovery/workflow/encoder/batch/application
  benchmarks; (6) independent audit.

## Follow-up qualification pass (2026-12-27, later window)

- Scope unchanged: `promotion/blood-next-engine`, unpushed and unmerged. Checkpoint base a pre-promotion checkpoint.
- Commits in this window: a pre-promotion checkpoint CLI variant default precedence and CI export fields;
  a pre-promotion checkpoint rendered quality-laboratory runner; a pre-promotion checkpoint Studio presentation lab, variant
  exports, UI defect fixes and the Playwright Studio harness; a pre-promotion checkpoint real-app harness,
  Grafana seed, qualification status model and claims manifest (this checkpoint).
- Lane status, honestly:
  - **A1 Studio real-browser qualification: done for this scope.** `scripts/qualify-studio.mjs`
    drives the built Studio against a local fixture server in Playwright Chromium and passed
    **21/21 checks** (`/tmp/qualify-studio7.log`). It covers startup/empty states, malformed
    import, edit/save/reload/reopen, preview cancel/execute/isolation/failure, recording,
    playback, batches (create/progress/play/download/persist, cancel/resume, failed inspect
    and resume), reload recovery, responsive sweep at 320/375/768/1024/1440/1920 px (0
    overflow, 0 clipped), accessible names/images/headings, contrast (0 violations), target
    size (0 violations at 375 and 1440), keyboard focus (28 distinct visible stops) and no
    page errors. Screenshots, trace and report are in `artifacts/velocity/studio-qualification/`.
    Real defects fixed: 320/375 px BatchPanel overflow, sub-24 px targets, cramped 4-column
    presentation controls at 1440 px. Not covered: screen-reader announcements, throttling,
    full-motion visual approval.
  - **A2 quality laboratory: done and visually reviewed with failures.** The new runner
    recorded all 10 corpus fixtures in real Chromium, exported H.264 MP4s, fully decoded each
    with FFmpeg, probed metadata, and saved stills plus contact sheets
    (`artifacts/velocity/quality-lab/qualification.json` and `.md`). Visual review of every
    sheet and selected full-resolution stills: **3 pass** (docs-reports-walkthrough,
    modal-invite-dialog, animated-waveform), **5 needs-improvement** (zoom crops page
    context: landing-overview, dashboard-operations, onboarding-questionnaire,
    form-workspace-request, pricing-comparison), **2 fail** (release-notes-scroll loses the
    left ~40% of the page for ~2.5 s of a 3.9 s film; portrait-social-clip is letterboxed
    with unreadable text and clipped right content). Record-once-produce-many exported six
    variants from one dashboard capture with no recapture (695-1,774 ms, 50-898 KB; in-process
    Node RSS peak 259.8-300.7 MB): dark/light themes differ, but clean-technical,
    cinematic-showcase and release-fast look close, and portrait-social is unusable for
    landscape sources. This is rendered evidence, not a quality pass.
  - **A3 selective regeneration: still not benchmarked.** No selective-versus-full
    recapture measurement ran in this window. The narrow independent-scene model and
    containment tests from a pre-promotion checkpoint remain the evidence.
  - **B1 objective profiles: unchanged** since a pre-promotion checkpoint. **B2 workflow graph / B3 Director:
    unchanged.** The Grafana automatic plan (6 steps) executed but did not reach the
    24-hour goal; it clicked the time-range opener, zoom-out and refresh interval, then left
    for `/dashboards`. This is direct evidence that planning is not yet outcome-aware.
  - **C1 presentation variants: Studio and CLI wiring qualified; visual usefulness limited.**
    CLI precedence fixed in a pre-promotion checkpoint and documented; Studio export accepts `variant` with
    explicit request fields over variant defaults over standard defaults (a pre-promotion checkpoint).
    Studio keeps draft-quality variants as preview artifacts. Real quality-lab and Grafana
    renders show the limits: no intelligent reframing, no transitions, no intro/outro or
    callout synthesis; portrait readability fails for landscape sources.
  - **C2 semantic editing: not started.** **C3 presentation diagnostics: Studio integration
    done.** Studio endpoints and the Presentation lab surface core diagnostics with explicit
    evidence coverage; complete clean and partial runs are distinct in wording, colour and
    semantics; a run without a stored browser project returns 409. Preview, compare and
    export of variants were exercised in the Studio harness. Diagnostics quality on real
    films is not yet studied.
  - **D1 CI maintenance and D2 Studio regeneration: not started.**
  - **E real open-source applications: partial, 1 of 3.** Grafana OSS 11.5.2 runs from
    `scripts/real-apps/grafana/` (provisioned test-data datasource and seven-panel Operations
    overview dashboard, anonymous Viewer). `scripts/qualify-real-apps.mjs` reported discovery
    of 6 pages and 143 elements in 10.8 s (objective term coverage 0.7, page-limit stop,
    12 hidden elements without prerequisite such as panel menus, 1 page skipped). Two
    authored objectives (switch to last 24 hours; share view) recorded in real Chromium
    and exported landscape 1920x1080 and portrait 1080x1920; all four files decoded cleanly
    (objective 1: 60 frames, 10.133 s, 1,142,739 B landscape, 675,561 B portrait;
    objective 2: 27 frames, 7.933 s, 1,087,996 B landscape, 617,757 B portrait). The
    automatic 6-step plan recorded 103 frames but did not reach the goal. Landscape contact
    sheets were inspected: readable, no clipping, empty opening frame; share zoom crops
    context; portrait is unreadable. Two further different OSS apps were not set up.
  - **F performance/engine suites: partial.** Full `pnpm verify` exited 0: **136 test files
    passed, 11 skipped (147); 1,422 tests passed, 16 skipped (1,438)**, test duration 247.31 s
    (`/tmp/verify-next3.log`). A first verify attempt failed lint on the new harness scripts
    (unused import/function, browser globals inside `page.evaluate`); fixed with an explicit
    globals header and cleanup, then reran. The new focused tests passed: Studio presentation
    lab server 6, view helpers 5, Studio export diagnostics 7. `pnpm record:e2e` `pnpm record:e2e`, `pnpm replay:fidelity` and
    `pnpm benchmark:capture` were not rerun in this window (capture/motion/encoding code
    was not changed); prior numbers stay at a pre-promotion checkpoint. Discovery ran on fixtures (quality
    lab) and Grafana (real app). Workflow graph, objective profile, Director, encoder,
    batch and regeneration benchmarks were not rerun. Blood was not rerun. GPU compositor
    remains a closed negative result.
  - **G marketing evidence: package organized, not release-ready.** Rendered assets now
    exist (10 quality-lab clips with stills and contact sheets, six variant exports, two
    Grafana objectives x two orientations, 21-check Studio screenshots/trace, seeded
    253-frame run). The authoritative claims manifest is [Marketing claims](marketing-claims.md).
    No launch film was produced; visual review found presentation defects that must be fixed
    before launch footage uses these clips.
- Architecture changes in this window: Studio server helpers
  `apps/studio/server/presentation.ts`; endpoints `GET /api/presentation-variants`,
  `GET /api/runs/:id/diagnostics`, export `variant` field; shared Studio types; Presentation
  lab component and view helpers; Playwright qualification harnesses
  (`scripts/qualify-studio.mjs`, `scripts/qualify-quality-lab.mjs`,
  `scripts/qualify-real-apps.mjs`); Grafana seed files. Protocol schema, Chromium default,
  Blood experimental status and safety boundaries are unchanged.
- New policy: [Qualification status model](qualification-status.md). Claims register:
  [Marketing claims](marketing-claims.md). Tests: `apps/studio/server/presentation.test.ts`
  (6), `apps/studio/src/lib/presentation-lab.test.ts` (5), CLI variant precedence test.
- Rejected approaches: expanding selective regeneration to stateful scenes before
  measurement (correctness risk); treating the synthetic quality-lab fixtures as real
  applications; marking the portrait preset as working because files decode; using the
  automatic Grafana plan as a success; adding unsupported variant controls as if they
  worked; claiming six materially distinct films; attributing anything to Blood or
  Bloodshot.
- Remaining work: (1) fix camera zoom cropping and cold-open blank frames, then rerun the
  quality lab; (2) design real portrait reframing or explicitly block portrait for
  landscape sources; (3) selective versus full regeneration benchmark; (4) two further
  real applications; (5) Studio regeneration UI, semantic editing and CI maintenance
  example; (6) outcome-aware Director/planner improvements; (7) rerun remaining
  benchmarks and Blood qualification; (8) Bloodshot feasibility review; (9) independent
  audit of this pass.

### Independent audit and fixes (same window, commit a pre-promotion checkpoint)

- One `freebuff-auditor` review ran after checkpoint a pre-promotion checkpoint and found evidence-coverage and
  honesty gaps in the new slices. Fixed in a pre-promotion checkpoint and documented in the claims register:
  - The Studio harness now keeps a recorded run and the presentation lab open during the
    responsive, contrast, target-size and keyboard sweeps, and clicks `Export variant` on a
    canonical preset (`clean-technical`). Rerun result: **21/21 checks passed**
    (`/tmp/qualify-studio8.log`); all six widths 0 overflow and 0 clipped, contrast 0,
    target-size 0 at 375/1440 px, keyboard 28/28 distinct stops with visible focus, export
    status `Export complete. 1920×1080 · 30 fps · balanced quality`. The 1440 px screenshot
    shows the presentation lab with the clean banner.
  - Studio warns that portrait export without recapture is possible but readable portrait is
    not supported for landscape captures and needs a portrait-viewport capture and reframing.
  - Studio server rejects run evidence whose real path is not the plain file inside the run
    directory (symlink/junction protection), returns core variant metadata (`aspectRatio`
    `16:9` / `9:16`, label, description, export defaults) from one builder, and reads the
    stored presentation once.
  - The presentation lab clears stale diagnostics when the variant changes, cancels its poll
    on unmount/run change, refreshes the run list after a canonical export, keeps all
    evidence keys visible, and derives draft-preview wording from the job result rather than
    variant ids.
  - The quality lab never reuses an older visual review on rerun; `--only` writes
    `qualification-partial.json`/`.md` and leaves the full report alone.
  - The Grafana harness no longer hardcodes admin credentials.
- Not changed, recorded as remaining cleanup: media-evidence helpers are still duplicated
  between the quality-lab and real-apps scripts; no shared-library extraction was done.
- Focused tests after the fixes: Studio presentation server 6 and view helpers 8 = 14 passed
  (`/tmp/studio-lab-tests3.log`); Studio build passed. Full `pnpm verify` after a pre-promotion checkpoint
  exited 0: **136 test files passed, 11 skipped (147); 1,425 tests passed, 16 skipped
  (1,441)**, test duration 223.80 s (`/tmp/verify-next4.log`).

## Engineering phase pass 2 - cinematic intelligence, outcome-aware direction and reliability (2026-12-27)

- Scope unchanged: `promotion/blood-next-engine`, unpushed and unmerged. Base checkpoint a pre-promotion checkpoint.
- Implementation commits after a pre-promotion checkpoint:
  - a pre-promotion checkpoint `fix(core): keep interaction context and first frame in composed video`
  - a pre-promotion checkpoint `feat(core): add native portrait capture viewport and qualification runner`
  - a pre-promotion checkpoint `feat(core): add bounded outcome verification to automatic planning`
  - a pre-promotion checkpoint `test(regeneration): add selective regeneration benchmark`
  - This ledger, benchmarks, qualification status, claims register, CLI reference and
    objective-profile docs are updated in the documentation commit that follows a pre-promotion checkpoint.
- Lane status, honestly:
  - **A - framing and blank openings: major improvement, not a clean sweep.** Root cause of
    the zoom crop was the camera framing only the target element box (a small button or
    header control) without the surrounding context. Pointer events now capture a visible
    `contextBox` in page coordinates: open dialog first, then a fitting `main`/form/section
    region, a nearby landmark (header/nav) or group, then a content-column band around the
    target. `cameraForBox` frames the union of target and context with existing padding,
    zoom bounds and target containment; legacy timelines without `contextBox` keep the old
    behavior. Blank opening frames came from pre-roll drawing an empty stage before the
    first application frame; composition now holds the first application frame during
    pre-roll instead of discarding frames. Rerun quality lab: 10/10 recorded, exported and
    fully decoded (`artifacts/velocity/quality-lab/qualification.json`); attached visual
    review `artifacts/velocity/quality-lab/visual-review-pass2.json`: **9 pass, 1 fail**.
    `release-notes-scroll` now passes (header row stays in view; left-side loss gone); all
    reviewed cases show application content in the first tile. The remaining fail is
    `portrait-social-clip`: a landscape capture letterboxed in 1080x1920, unreadable on
    phone. Review is still **sampled stills and contact sheets, not full-motion playback**.
    Record-once variants remain **needs-improvement**: landscape framing is better, but
    clean-technical, cinematic-showcase and release-fast still look close apart from theme
    and pace; portrait-social remains unusable for landscape sources.
  - **B - portrait and multi-format: native capture path qualified on local responsive
    fixtures; intelligent reframing not implemented.** `record` accepts a validated CSS
    `--capture-viewport WxH` (default 1920x1080) and `--device-scale-factor` (1-4, default
    2); `recordProject` accepts `capture: { viewport, deviceScaleFactor }`, keeping the
    existing behavior when omitted. Chromium screencast frames are CSS viewport pixels, so
    the qualified portrait path records a 450x800 mobile viewport and scales it into the
    1080x1920 presentation stage; source frames remain viewport-size. `scripts/qualify-portrait.mjs`
    ran 4 responsive fixtures: all 4 native portrait MP4s (1080x1920, 126/178/138/129 frames)
    decoded cleanly with 0 horizontal overflow; visual review of contact sheets and 390 px
    phone-scale stills (`artifacts/velocity/portrait/visual-review.json`): docs-longform,
    form-request and nav-spa **pass**; dashboard-dense **pass (scoped, difficult)** - only top
    panels fit above the fold. Capability matrix: 16:9 supported; 9:16 native recapture
    qualified for the responsive fixtures; 1:1 and 4:5 **review required**; dense desktop
    dashboard 9:16 difficult/review required. Intelligent reframing, Studio portrait
    recapture UI and compatibility guidance beyond Studio's existing warning were **not**
    implemented. Portrait film quality is still judged from stills, not motion.
  - **C - outcome-aware planning: bounded verification implemented; Grafana now reports the
    truth instead of missing silently.** `packages/core/src/director/index.ts` extracts
    explicit change/select requirements from goal clauses, checks desired values against
    discovered controls and planned steps, and attaches `outcome`
    (`not-requested`/`verified`/`unverified`/`blocked` with requirements, evidence and
    explanation) to plan results and CLI JSON. When a requirement is unavailable or
    ambiguous in discovery, the tour is gated to open at most the single most related
    control (e.g. a collapsed time-range opener) and then stops; completion is never
    inferred from completed browser actions. New `outcome.test.ts` has 7 tests (verified,
    blocked, unverified budget, ambiguous/misleading, advisory, async plan); Director and
    workflow tests 53 passed. Grafana rerun (`artifacts/velocity/real-apps/2026-12-27T14-43-11-056Z/report.json`):
    discovery 6 pages, 143 elements, 18,981 ms; automatic plan **2 steps** (navigate + click
    `"Time range selected: Last 6 hours"`), `outcome.status: "blocked"` with explanation
    that no discovered control offers `"last 24 hours"` and related collapsed controls were
    not opened by bounded discovery. The automatic plan still does **not** achieve the
    objective; it now reports that honestly. Structured objective schemas, graph prerequisite
    evidence, repair loops and objective-profile presentation directives were **not**
    extended beyond what existed. The automatic plan recording captured 51 frames with
    `outcomeReached: false`.
  - **D - real applications: Grafana requalified, no new applications.** Docker CLI calls
    failed with `failed to connect to the docker API at npipe:////./pipe/DockerDesktopLinuxEngine`
    (daemon/pipe unavailable), so no second or third OSS application could be set up.
    Grafana OSS 11.5.2 ran with the existing seed; two authored objectives recorded and
    exported landscape and portrait: objective 1 (last 24 hours) 75 captured frames,
    12.667 s, 380 output frames, 387,961 B landscape / 308,998 B portrait; objective 2
    (share view) 44 captured frames, 9.267 s, 278 output frames, 269,832 B landscape /
    246,403 B portrait; all four decoded cleanly. Pass-2 Grafana landscape/portrait clips
    were not visually reviewed again; portrait stays unqualified and unreadable for
    desktop Grafana. Authored steps remain manual, not automatic-plan success. Only 1 of 3
    planned apps is qualified.
  - **E - regeneration benchmark: measured; Studio regeneration not implemented.**
    `pnpm benchmark:regeneration` ran 3 repeats across 27 fresh worker processes on a
    controlled three-scene fixture (seed 183 frames, 4 pages) with peak process-tree memory
    sampling every 200 ms, SHA-256 reuse checks, source preservation checks and FFmpeg
    decode/dimension checks. Audit-fix rerun (`artifacts/velocity/regeneration-benchmark/benchmark.json`
    and `.md`, summary checks fixed after the run): one changed scene selective wall median
    8,983 ms vs full 10,282 ms (12.6% saved); multiple changed scenes selective 11,341 ms
    vs full 9,918 ms (-14.3%); unchanged plan-only 3,425 ms vs full 9,661 ms (64.5% saved);
    state-dependent blocked plan-only 3,440 ms; missing/invalid provenance rejected in
    24 ms / 31 ms medians. Rendered cases decoded at 1920x1080 with source unchanged and
    reused frame digests verified; no-output cases report `no-output, source-unchanged`
    with non-applicable checks as null; zero runtime failures. Timing varies between runs
    (the earlier pass-2 run showed selective slower for one changed scene), so no general
    speedup is claimed. Selective output duration differs from full recapture because
    reused timing is preserved. Dependency-aware expansion research (E2) and Studio
    regeneration UI (E3) were **not** done.
  - **F - semantic editing, visual comparison and Studio workflow: not implemented.**
    No semantic edit operations, side-by-side visual comparison, or expanded Studio
    Playwright workflow were added. The existing 21/21 Studio result remains at a pre-promotion checkpoint.
  - **G - CI maintenance example: not implemented.** No workflow example was added.
  - **H - Blood Browser and Bloodshot.** Blood Browser was not rerun: `blood-browser` was
    absent on Windows path and in WSL. H2 Bloodshot bounded experiment: WSL `bloodshot
0.1.1` imported real Journey output (`docs-reports-walkthrough/landscape.mp4`, 119
    frames) and rendered stills plus plain MP4 (119 frames in 532 ms engine time / 0.57 s
    wall, H.264 1920x1080, SSIM 0.9994 vs source, clean decode). Kinetic typography/captions
    failed because the Linux standalone build lacks the CoreText font catalog
    (`measure_failed: cannot determine Unicode breaks`); a validated grade project failed
    to render because the CLI looked for a missing `scripts/bloodshot` launcher. Detail:
    `artifacts/velocity/bloodshot/report.md`. No integration or dependency was added.
  - **I - marketing evidence package and claims: assembled, not launch-ready.**
    `artifacts/velocity/marketing-pass2/manifest.json` indexes 20 actual clips (9 cinematic
    quality-lab landscape pass clips, 4 native portrait clips, 2 Grafana objectives in
    landscape + portrait, selective/full regeneration outputs, Bloodshot import render),
    raw event-driven frame evidence, 7 Studio screenshots, contact sheets, stills, source
    projects, SHA-256 hashes, reproduction commands and limitations. Failed
    `portrait-social-clip` and pass-1 weak variants are excluded from clean clips. No
    flagship end-to-end film was produced; pass-2 Grafana clips are machine-validated only,
    and quality/portrait visual verdicts are still-frame reviews. Claims register updated
    with strict existing/new/experimental/benchmark/future separation.
  - **J - verification: full pass and lane-J reruns done; remaining standalone benchmarks listed.** Full
    `pnpm verify` after the audit fixes exited 0: **138 test files passed, 11 skipped
    (149); 1,446 tests passed, 16 skipped (1,462)**, test duration 239.83 s
    (`/tmp/pass2-verify2.log`); docs check 101 documents / 125 Markdown files consistent
    before the migration docs. Post-audit reruns: `pnpm record:e2e` exit 0 (3 passed,
    7 skipped); `pnpm replay:fidelity` exit 0 (36/36 frames, zero difference);
    `pnpm benchmark:capture` exit 0 (54.22 fps, 254 frames, 0 dropped, p95 gap 17 ms,
    max gap 34 ms, 7/7 budgets; `/tmp/pass2-postaudit-validation.log`). Earlier pass-2
    run before the audit fixes: 1,442 tests passed (277.38 s; `/tmp/pass2-verify.log`),
    record 3 passed/7 skipped, 36/36 frames zero diff, capture 50.8 fps / 238 frames /
    max gap 183 ms. Discovery concurrency benchmark pass 2 exit 0
    in 423.5 s: 26 cases, result equivalence true across all scenarios; c4 reduced wall
    time to 0.28x on graph-100 (17,111 vs 60,176 ms) at higher peak memory (771.4 vs
    388.7 MB), features digest deterministic, cancellation rejected in 20-25 ms
    (`artifacts/velocity/discovery-parallel-pass2/benchmark.json`). Encoder default
    candidate rerun: 5 s synthetic 1080p30 encoded in 3,753 ms, 3.28 cores, VMAF 98.03
    (`artifacts/velocity/encoders-pass2.json`). Not rerun: standalone workflow/Director
    planning benchmark, batch scheduling benchmark (no captured video run was selected),
    full encoder candidate matrix, Studio Playwright harness (unchanged UI/server; prior
    21/21 at a pre-promotion checkpoint) and Blood. New tests: outcome 7; existing Director/workflow 53
    passed; core and CLI builds passed. No standalone benchmark result was invented where
    a script was not run.
- Architecture changes: `contextBox` on pointer timeline events (`packages/core/src/actor`,
  `timeline.ts`, `motion/index.ts`, `capture/frames.ts`, `compositor.ts`); capture geometry
  in `packages/core/src/replay/index.ts` and CLI `record` flags; outcome verification in
  `packages/core/src/director/index.ts` and CLI `plan --json`; no protocol schema breaks
  (additive optional fields only). Chromium remains the default and Blood experimental.
- Rejected approaches: reducing zoom globally (loses interaction emphasis and does not
  fix context); discarding arbitrary early frames to hide blank openings (would hide real
  loading failures); calling the letterboxed 1080x1920 portrait export qualified because
  it decodes; marking Grafana's objective achieved from completed clicks; enabling
  recapture of state-dependent scenes without provenance/equivalence evidence; treating
  a plain Bloodshot re-encode as creative composition success; adding Bloodshot as a
  dependency or attributing Journey improvements to it.
- Exact remaining work: (1) design/qualify intelligent portrait reframing or block
  landscape-to-portrait export clearly in Studio/CLI and remove portrait-social from
  landscape variant defaults; (2) achieve outcome in automatic Grafana plan (open
  collapsed menus in bounded discovery or structured objective support) and add more
  outcome cases; (3) qualify 2 further OSS apps once Docker daemon returns; (4) Studio
  regeneration UI, semantic editing, visual comparison, expanded Studio harness and CI
  maintenance example; (5) improve variant differentiation and full-motion review; (6)
  Blood Browser rerun when a binary exists; (7) Bloodshot creative experiment only with a
  working toolchain/font setup; (8) flagship end-to-end film and release-ready marketing
  selection.

## Independent audit and follow-up fixes (pass 2)

One independent audit (`freebuff-auditor`, after a pre-promotion checkpoint) reviewed the pass-2 changes and
reproduced four high-impact and four medium findings. Fixes are in the audit-fix commit
after a pre-promotion checkpoint:

- **H1 - destructive outcome gate and stale narrative (fixed).** The gate no longer selects
  destructive controls; already-selected controls that match the desired value are state
  evidence and are not clicked as proof (a blocked outcome stops the tour). Removing
  navigation steps through validation pruning now also reconciles `narrative.steps`,
  scenes, outcome and diagnostics so pruned steps do not remain in the plan story.
- **H2 - page-opening goals falsely blocked (fixed).** `open`, `show` and `go to` clauses
  are not extracted as change/select requirements, so goals such as "Open settings" do
  not produce a false blocked outcome for a missing value. `change`/`select` clauses still
  require a discovered matching control. Optional trailing-s token normalization remains
  out of scope.
- **H3 - portrait geometry outside record and selective recapture viewport (fixed in
  part).** Selective regeneration now recaptures each scene at the source run's recorded
  timeline viewport and rejects a recaptured viewport that does not match; a 450x800
  portrait recapture unit test was added. Studio preview/record, `present`, discovery and
  batch preview still use 1920x1080; device scale factor is not persisted in provenance
  (defaults to 2). Studio/CLI portrait blocking and intelligent reframing remain future
  work.
- **H4 - "verified" implied execution (fixed).** Outcome `verified` is documented and
  explained as a plan-time match against discovered/planned controls, not post-execution
  observation. Automatic Grafana objective achievement remains 0/1.
- **M1 - contradictory qualification metadata (fixed).** `portraitCaseQualified` is true
  only when an attached passing review verdict exists (now `false` because
  `portrait-social-clip` fails); review timestamps are UTC and regenerated on attach;
  artifact provenance explains base commit versus working-tree recording.
- **M2 - vacuous benchmark checks and rounding (fixed).** Regeneration summary checks are
  three-state: rendered outputs are checked for decode/1920x1080/source/reuse; no-output
  cases report `no-output, source-unchanged` with non-applicable checks `null`; `savedPct`
  is rounded. Benchmark rerun after the fix is recorded above.
- **M3 - first navigation after non-navigate steps (fixed).** The replay capture floor now
  starts at the first navigation completion even when earlier steps were waits/asserts,
  hiding loading paints before the first navigation; subsequent navigations keep their
  frames.
- **M4 - portrait matrix vocabulary (fixed).** Matrix cells use `Recapture required` and
  `Review required` instead of pass/fail language for unqualified formats; matrix and
  summary recompute when a review is attached.

Verification after these fixes: focused outcome/regeneration/motion/frames tests 98
passed; full `pnpm verify` 138 files passed / 11 skipped, 1,446 tests passed / 16 skipped,
239.83 s; post-audit `record:e2e`, `replay:fidelity` and `benchmark:capture` all exit 0
with the results in lane J. `docs:sync` and `check:docs` passed after documentation edits.
Remaining residual risks: plan-time match is not execution observation; automatic planner
still cannot reach the Grafana objective; portrait support is capture-path only; benchmark
is one synthetic fixture with run-to-run variance and no visual/motion review; Docker
remained unavailable on the original host; Blood Browser binary absent; Bloodshot
creative features blocked in WSL.
