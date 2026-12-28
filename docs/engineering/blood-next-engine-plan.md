# Blood Next Engine - delivery plan (Phases 2-6)

A planning document for the work that follows the experimental browser-engine seam and
qualification prototype recorded in [ADR 0011](../decisions/0011-blood-next-engine.md) and the
[qualification report](blood-next-engine.md).

This is not a release announcement. Nothing here is scheduled or promised until the corresponding
slice is implemented and qualified. No dates are given.

- Status: active, 2026-12-26.
- Baseline: public integration candidate `promotion/blood-next-engine` (squashed pre-public experimental
  work), clean at the time of writing.
  Chromium stays the qualified default; Blood Browser and Blood Lang are pinned experimental
  engines, not a dependency of the default path.
- Goal: Journey selects the cheapest **qualified** browser engine and computational backend for
  each workload, explains the choice, and can prove it with reproducible evidence.

## 1. What the prototype established

- One browser-engine seam (`packages/core/src/browser-engine.ts`) replaces every direct
  `chromium.launch` in discovery, preview and recording. Presentation and session remain
  Chromium-only.
- Explicit Blood is fail-closed for headed use, stored sessions, the mutation guard, presentation
  and session work. `auto` selects Blood only for clean, headless discovery and preview.
- A Blood-built frame-index sidecar exists under `experiments/blood/frame-index/`, with a
  TypeScript twin as the fallback.
- CLI selection (`--engine`, `--blood-cdp-url`, `doctor --engines`) and probe/qualification
  scripts exist.

## 2. Corrections the plan starts from

These findings from reviewing the branch and its saved artifacts shape the phases below:

1. **The frame index has no product consumer yet.** `indexCapturedFrames` is called only by its
   test and `scripts/blood-frame-index-check.mjs`, so the measured kernel speedup does not yet
   change any Journey command.
2. **The startup comparison is not like for like.** The reported 37 ms is a CDP attach to an
   already running Blood server; Chromium's 398 ms is a process launch. The saved probe artifact
   records 113 ms for the same Chromium check - two single runs differ by about 3.5x.
3. **The 28 vs 58 frame difference is probably cadence.** Median frame gap is 40 ms for Blood
   (about 25 fps) and 17 ms for Chromium (about 60 fps, damage-driven). `engine-qualify.mjs`
   accepts it with a weak check (`frames >= 20`). The cause is not diagnosed yet.
4. **The kernel benchmark compares against an unoptimized baseline.** The TypeScript FNV uses
   BigInt arithmetic per byte, and both sides read through `/mnt/c` in one run. A plain
   JavaScript or Node built-in baseline was not measured.

End-to-end wall times (for example discovery 4.55 s vs 3.59 s) are single runs that include about
0.5-0.6 s of CLI startup.

## 3. Ground rules

- Chromium remains the default engine for every surface. Nothing is promoted from experimental to
  qualified without the gate named for its phase.
- The protocol is unchanged. The engine is a runtime choice, never a project field.
- Work that touches the browser safety boundary is a **critical** change under the
  [development workflow](development-workflow.md): it needs maintainer authorization, a risk
  assessment, targeted adversarial tests and independent review.
- Every performance claim names its measurement boundary (host, process tree, spawn cost, run
  count). A single run is evidence, not a benchmark.
- Negative results are recorded, not deleted.
- No auto-install, auto-download, telemetry, paid service or new protocol field.

## 4. Phase 2 - Comprehensive performance research

**Goal.** Replace single-run claims with an equivalent, repeatable benchmark pack. No promotion or
optimization decision comes from this phase alone.

**Work.**

- Split startup into four numbers: Chromium cold launch, Chromium warm launch, Blood CDP attach,
  Blood cold start (server start plus attach). Use at least 10 runs. Report median, p95, min and
  max.
- Run paired tests in one operating-system environment: both engines inside WSL2 Ubuntu, with
  Windows-host numbers recorded separately. Never mix hosts in one comparison.
- Measure resources for the whole process tree: peak memory, CPU time, frames bytes, run directory
  bytes. Extend `scripts/measure-memory.mjs`; add a Linux-side sampler for Blood.
- Run discovery at 1, 10, 50 and 100 pages with explicit raised bounds (defaults stay at 10 pages
  and 60 s). Run 1, 2 and 4 jobs in parallel. Run 50+ consecutive attach/run cycles on one Blood
  server to look for leaks in the long-lived process.
- Diagnose the frame count first: log each screencast frame's timestamp and image hash on a static
  page, a slow scroll and a fast scroll, for both engines. Decide whether 28 vs 58 is a Blood
  cadence limit, fewer paints, or coalescing. This decides whether Blood recording can meet the
  ~30 fps cadence rule in [quality and validation](quality-and-validation.md).
- Re-run the kernel benchmark on ext4 inside WSL, with repeats and spawn cost included, against
  stronger baselines: 32-bit-pair FNV without BigInt, and Node built-ins (`zlib.crc32`, `crypto`
  SHA-256).
- Profile Journey's JavaScript with `node --cpu-prof` on plan, record, export and validate. Rank
  each candidate kernel by its share of end-to-end time.
- Tighten the `record-blood-cadence-usable` check once the finding lands.

**Deliverables.** `scripts/benchmark-engines.mjs` writing per-engine JSON (versions, host,
measurement boundary); a findings document; a comparer that refuses cross-machine comparisons.

**Gate.** Every headline number has N runs, one host and a stated boundary. A ranked bottleneck
table exists. The frame-count question has a written answer.

**Size.** M (relative, not a promise).

## 5. Phase 3 - Native acceleration expansion

**Goal.** Accelerate measured bottlenecks. Nothing else.

**Rule.** Name the consumer first. Either wire `indexCapturedFrames` to a real path (capture
dedupe, run inspection) or drop it. No consumer, no kernel. Every candidate must earn its place
against an optimized TypeScript baseline, after spawn overhead, on the same filesystem.

**Hard limits.**

- Do not move SHA-256 cache keys (`replay/cache.ts`, frame digests in `replay/index.ts`) to Blood.
  Upstream crypto is unaudited and cache keys must not change.
- Do not add a kernel for perceptual comparison until Blood's image decoder support is verified.

**Candidates, gated by the Phase 2 table.** Frame hashing and deduplication, timeline and event
indexing, camera interpolation, application graph traversal, target ranking, artifact indexing and
large-project validation.

**Shape.** One pinned sidecar with subcommands and a version handshake is easier to support than
many binaries. Keep the existing safety pattern: argument array, no shell, basenames with the
frames directory as cwd, timeout, abort, bounded output, visible fallback
(`engine: 'typescript'`). The sidecar is never committed; build instructions stay pinned in the
experiment README.

**Gate.** Each adopted kernel shows end-to-end improvement, passes equivalence and failure-path
tests, and falls back visibly. Negative results are recorded.

**Size.** S-M, gated.

## 6. Phase 4 - Browser intelligence

**Goal.** Make engine choice pay off in the product and cut discovery cost for both engines.

**Work.**

- Persistent discovery cache: content-addressed, local only, bounded and evictable like
  `ExportCache`. The key covers the page URL, explorer options that affect the map, engine and
  explorer versions; the cached map can hold page text, so it stays local and gets a clear
  command.
- Incremental re-mapping: cached pages within their freshness window are reused; stale or missing
  pages are read again. `--refresh` bypasses the cache for one run.
- Capability detection beyond `/json/version`: run the probe checks once per session, cache them
  per engine version, and show the result in `doctor`.
- Engine selection rules as data, with the reason recorded in the run manifest and results.
  Recording stays Chromium until Phase 6.
- Cross-engine check: Blood discovers and plans; Chromium records. Verify target presence before
  recording, or measure whether preview-before-record already covers it.
- Discovery parity between engines on a multi-page fixture with views, disclosures and forms,
  plus the real applications listed in [compatibility](../product/compatibility.md) when they are
  available. A three-page synthetic fixture alone is not enough.
- Fallback diagnostics: requested engine, selected engine, reason and probe result in the manifest
  and in `--ci` output.

**Gate.** Cache hits measurably cut repeat plan time. The capability matrix is generated, not
handcoded. The parity table lists every disagreement. No safety refusal is weakened.

**Size.** M.

## 7. Phase 5 - Product integration

**Goal.** Engine choice is usable, visible and safe in Studio, MCP and diagnostics.

**Work.**

- Studio API: add optional `engine` to `/api/discover` and `/api/plan`, pass it to core, and
  return the selected engine and reason in the job result. Studio preview is headed
  (`headed: true`), so Blood is refused there by design. Studio recording stays Chromium until
  recording is qualified.
- MCP: optional `engine` on the plan tool, default Chromium, validated. Document it.
- `doctor --engines`: versions for Chromium, Blood and any sidecar; capability probe result; the
  remediation hint that `commands.ts` already has.
- Accelerator and WSL2 lifecycle: no auto-install and no auto-download. Document start, stop and
  health check. Evaluate WSL2 mirrored networking for reaching Windows-hosted development servers,
  because that is the failing direction today. Add a pin table (Blood Browser 0.1.1, Blood Lang
  0.0.23, Playwright 1.66.1) and a rollback path.
- Make `inspect` and comparison tools show the engine and warn on mismatch.

**Gate.** Studio and MCP selection have tests. One documented Windows/WSL2 setup path is verified
on the workstation. Nothing installs silently.

**Size.** M.

## 8. Phase 6 - Production and release qualification

**Goal.** Decide what moves from experimental to qualified, or reject it, with evidence.

**Work.**

- Independent security review (task class: critical) of the engine seam: loopback enforcement for
  `--blood-cdp-url` and `JOURNEY_BLOOD_CDP_URL` (the listener must be loopback; the code must
  enforce it, not only the documentation), context isolation on a shared long-lived Blood server,
  route containment over CDP attach, the sidecar spawn contract and the documentation claims.
- Adversarial tests: non-loopback URL refused; CDP drops mid-run; two runs share no cookies or
  storage; disallowed-origin navigation blocked under Blood; hostile `frames.json`; oversized
  sidecar output; abort mid-hash.
- Compatibility matrix on heavy pages (canvas, WebGL, video; audio and video playback are
  unsupported upstream).
- Reproducible install from pinned versions and checksums; license audit for Blood Browser, Blood
  Lang and any built binary; notices updated; binary not committed.
- User-facing experimental documentation and changelog. Move ADR 0011 from proposed to accepted or
  rejected, with the exact scope.
- Keep Chromium budgets in CI. Keep the Blood pack as an explicit local qualification command.

**Gate.** Written decision, findings closed, docs and ADR synced. Recommended scope: qualify
discovery and preview only. Qualify recording only if the Phase 2 frame-count answer is solved and
perceptual fidelity passes.

**Size.** M-L.

## 9. Start here: first slice

1. `scripts/benchmark-engines.mjs`: cold/warm/attach startup with repeats, paired inside WSL2.
2. Screencast diagnosis on `tests/fixtures/landing/`: static, slow scroll, fast scroll; timestamps
   and hashes; a written answer on 28 vs 58.
3. Kernel benchmark on ext4 with repeats and the two stronger baselines.
4. Write `docs/engineering/blood-next-engine-benchmarks.md`, add it to `docs/manifest.json`, run
   `pnpm docs:sync` and `pnpm check:docs`, update ADR 0011 consequences.
5. Small hardening patch: loopback validation for `bloodCdpUrl`.

## 10. Sequencing

Keep the branch isolated. Each phase gets its own branch off it, one pull request, and
`pnpm verify`. Phase 2 comes first and blocks Phase 3. Phase 4 can run beside Phase 3. The Phase 6
review can start early on the existing seam. Promotion waits for Phase 2 and Phase 6.

## 11. Risks

| Risk                                               | Mitigation                                                           |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| Upstream is pre-alpha (0.1.x browser, 0.0.23 lang) | Re-pin and re-run the pack per release; support only pinned versions |
| Windows vs WSL2 measurement asymmetry              | Paired runs in one namespace; record host and versions               |
| ~25 fps may be a hard Blood limit                  | Recording stays Chromium; the discovery/preview plan stands alone    |
| Upstream license for built binaries is unknown     | Check before distributing anything; keep the binary uncommitted      |
| "Adaptive platform" scope creep                    | A gate and a stop rule per phase; record negative results            |

## 12. Decisions

1. Target surface for Blood: discovery and preview now; recording only after the frame-count and
   fidelity questions pass.
2. Paired benchmark host: inside WSL2 Ubuntu for both engines, with Windows-host numbers reported
   separately.
3. Frame-index sidecar: wire it to a real consumer if Phase 2 shows disk or time savings;
   otherwise drop it.

## 13. Definition of done

- The plan's report, benchmarks and parity tables are linked from this document and recorded in
  the [qualification report](blood-next-engine.md).
- `pnpm verify` is green on the branch.
- Phase 6 findings are closed or explicitly recorded with a reason.
- ADR 0011 records the qualified scope, the refusals and the rollback path.

## 14. Outcome (2026-12-26)

Executed on the isolated branch `promotion/blood-next-engine` as focused commits (not one branch and
PR per phase, and no pushes or merges). Evidence is recorded in the
[benchmarks document](blood-next-engine-benchmarks.md), the
[qualification report](blood-next-engine.md), the accepted
[ADR 0011](../decisions/0011-blood-next-engine.md), the
[browser engines guide](../usage/browser-engines.md) and `CHANGELOG.md`.

- **Phase 2 - measure:** paired WSL2 benchmarks (startup, discovery 1-100 pages, parallel,
  50-cycle leak), four-way n = 10 startup split (Chromium cold launch 40.6 ms / warm 28.2 ms;
  Blood attach 3.5 ms / cold start 35.3 ms; close and process-tree memory; frames and
  run-directory bytes recorded), screencast diagnosis (Blood cadence ceiling 40.6-40.7 ms,
  ~24.6 fps, zero repeated frames), kernel benchmark on ext4 and `/mnt/c`, CPU profile (export
  is canvas composition; plan/record wait on the browser).
- **Phase 3 - kernels:** the frame-index sidecar was evaluated and **dropped** (no consumer,
  slower than built-in hashing); the module, export, doctor check and old check script were
  removed from the product and the experiment stays in `experiments/blood/frame-index/`.
- **Phase 4 - hardening and compatibility:** loopback-only CDP URLs, live capability matrix
  (`probe-capabilities.mjs`, `doctor --engines`), discovery parity (0 differences, 4 pages),
  heavy-page matrix, adversarial checks (5/5 pass), cross-engine check (Blood plans 6 steps;
  Chromium previews 5 events, 0 recoveries), pinned binary checksums, `auto` never probes
  ineligible operations, hostile `frames.json` tests, and the live capability probe persisted
  with each run (`run.json` `browserEngineProbe`, record/preview results).
- **Phase 5 - cache, surfaces, performance:** opt-in persistent discovery cache version 2
  (strict per-field validation, settle budget and allowlist in the key, link diagnostics
  preserved, `--clear-discovery-cache`, cached discovery starts no browser; warm plan
  3696.8 -> 2.3 ms Chromium, 3336.3 -> 1.0 ms Blood), Studio `/api/discover` and `/api/plan`
  plus MCP `journey_plan` engine selection, consistent `browserEngineRequested` provenance in
  results, CI reports and run inspection, and the capability probe in run manifests,
  record/preview results and `scripts/inspect-run.mjs`.
- **Phase 6 - decision and rollout:** ADR 0011 accepted for discovery and preview only;
  recording remains explicit-only and unqualified (tightened 34 ms cadence check fails); docs,
  notices, manifest and changelog updated; `pnpm verify` passed (build, lint, format, docs,
  typecheck and the full test suite: 110 test files passed, 10 skipped; 1219 tests passed,
  15 skipped).
- **Not fully closed:** real third-party applications were unavailable, independent human
  security review was not available in-session, and WSL2 mirrored networking was not verified.
  These are recorded as open gaps, not passes.
