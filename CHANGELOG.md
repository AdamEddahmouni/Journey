# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project intends to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

Desktop agent program work from main; not part of the v0.3.0 release candidate.

### Fixed

- Discovery cache format v4 (ADR 0013): entries now store complete, normalized, label-bearing
  same-origin links independently of the crawl's seen set, plus page/view fingerprints. Traversal
  filtering and objective ranking run after a cache hit, so cold and warm discovery produce the
  same graph, ordering and accounting. Objective changes reuse cached observations; old versions,
  stale entries and malformed nested data are rejected as misses.
- Studio draft previews no longer overwrite canonical run metadata (`video`, `durationMs`,
  `output`). Previews are unique files under `previews/` with explicit provenance, shown in a
  separate Draft preview block; success, failure and cancellation leave the canonical export
  untouched. Malformed capability-probe timestamps no longer crash diagnostics rendering.
- `journey batch` resume identity now covers batch spec and identity versions, run/capture
  provenance and digests, effective export settings, resolved engine, encoder and compositor
  configuration, toolchain versions and host facts. Paths are confined to the approved base and
  output roots after realpath resolution (including junctions/symlinks), an exclusive lock with
  stale recovery protects the manifest, manifests are written atomically, incomplete outputs are
  cleaned up, and unrelated files are never overwritten.
- Encoder failure handling: a failed hardware encode never overwrites an existing valid export or
  cached artifact; temporary output is removed and the error is reported with guidance.
- Capability probe cache no longer stores transient failures as an unsupported browser for seven
  days (probe version 2): each check records a status (passed, unsupported, timeout,
  initialization, disconnected, transient, skipped or unknown) and attempts; retryable failures
  get one bounded retry; only settled `supported` or `unsupported` outcomes are cached (7 days and
  24 hours respectively), while an `inconclusive` probe is not persisted. Failed checks still fail
  closed, and the manifest schema keeps the new diagnostic fields.
- Composition worker hardening: rendered frame buffers are transferred instead of cloned; worker
  construction, message posting and exit are guarded; a stalled or cancelled frame no longer
  hangs the export (60 s frame bound and abort race with worker cleanup); an explicit worker
  count above 1 fails loudly if the compiled worker module is missing; invalid worker settings
  fail before a cached export can hide them. The `auto` worker policy is now resource-aware
  (frame count, stage size, format and quality, logical CPUs, total and free memory with a 1 GiB
  reserve) and conservative; see `docs/usage/cli-reference.md`.

### Added

- Director outcome planning: hidden options discovered behind a safe prerequisite are opened,
  asserted visible and selected; plan results now report `disposition` (`success` / `failure` /
  `review` / `not-requested`) and keep `verified` as a plan-time match with
  `executionObserved: false`. Fixture evaluation scores achieved application state, not clicks.
- Fail-closed outcome reliability: planned outcomes stay plan-time; `observeExecutedOutcome`
  independently reads live state after Actor execution. Already-satisfied goals assert without
  clicking; enable/disable use observed toggle state; ambiguous or unstable identities go to
  review. Hidden menu items keep a stable identity, and bounded probing can observe injected
  options when a required outcome is otherwise unseen. Completed clicks are not achievement.
- Studio preview scheduling (Sprint 3): draft preview requests use a bounded queue with one
  active render, up to eight waiting and superseding of older queued/active previews for the same
  run (obsolete jobs are aborted and partial outputs cleaned up). Prepared previews are reused by
  cache key, and final exports and recording jobs keep their existing behavior.
- Resource-aware batch scheduling and batch encoder selection (Sprint 3): batch outputs and
  `defaults` accept `encoder` (`software`, `qsv`, `nvenc`, `auto`; hardware only for MP4), batch
  identity includes the encoder, and a conservative memory planner caps concurrent jobs using
  measured per-export estimates (960 MiB software/non-MP4/auto, 600 MiB explicit QSV/NVENC MP4)
  plus a 512 MiB reserve. `journey batch --memory-budget <MiB>` overrides the memory budget when
  a caller knows its limits. The manifest records the effective concurrency and scheduling
  decision; when more than one job is active, `auto` composition workers are reduced to one.
  Complete-batch measurements (`scripts/benchmark-batch.mjs`) are documented in
  `docs/engineering/project-velocity-benchmarks.md`; software remains the default encoder and no
  automatic hardware policy was enabled.
- Objective-aware discovery and fingerprints: `journey discover --goal <goal>` ranks safe
  frontier links by transparent term matches in labels and URL paths, reports objective coverage
  (matched/missing terms) and duplicate-content groups, and records page and view fingerprints.
  The fixed local evaluation corpus (`scripts/evaluate-discovery.mjs`) improved mean objective
  coverage from 0.56 to 1.00 with zero unnecessary pages while keeping cold/warm graphs repeatable
  and warm-cache runs browser-free.
- `journey batch <spec>` (ADR 0013): declarative, versioned batch export of stored runs with
  bounded concurrency (`--jobs 1-4`), serialization of jobs sharing a run, deterministic ordering,
  atomic manifest, exclusive lock and stale-owner recovery, identity-checked `--resume`, failure
  classification, cancellation with cleanup and `--json`. Batch uses stored captures only and
  never replays browser actions.
- `journey export --encoder software|qsv|nvenc|auto`: opt-in hardware encoding for MP4 with
  software as the qualified default, cached preflight selection for `auto`, explicit errors for
  unavailable devices and no silent fallback. Balanced 263-frame qualification measured QSV at
  lower memory and CPU use (final rerun 453 MB versus 853 MB peak tree memory; earlier run
  431 MB versus 846 MB) but not faster than software (5,020 ms versus 4,978 ms median; earlier
  run 5,566 ms versus 5,106 ms).
- Studio diagnostics and draft previews: run/job diagnostics show status, engine, capability
  probe, frame/output facts, quality, cache hits, composition timings, workers and reuse. Draft
  previews can apply the open project's stage size, and Studio discovery accepts the project
  objective.
- Cinematic direction and motion improvements: objective-aware candidate ranking, redundant
  action/navigation suppression, scene pacing and reading-time holds, improved camera framing and
  shorter transitions, with a fixed cinematic evaluation corpus (`scripts/evaluate-cinematics.mjs`).
- Project Velocity application qualification corpus (`tests/fixtures/velocity-apps`, ten local
  synthetic fixtures, `scripts/qualify-applications.mjs`) and encoder qualification harness
  (`scripts/qualify-encoders.mjs`). The fixtures are synthetic; they do not replace real
  third-party application qualification, and Blood recording, canvas animation capture and
  multimedia capture retain their documented limitations.
- Faster composition and export (ADR 0012): the static stage chrome (background, glow, grid,
  window shadow and backdrop) is rendered once and cached per renderer, and consecutive frames
  with identical state (source frame, camera, cursor and trail, ripple progress, element opacity)
  reuse the previous composed frame. `journey export` gained `--workers <n>` (`auto` or 1-8;
  `auto` uses at most two worker threads for long exports) and `--ci export` reports composition
  statistics under `result.compose` (frame counts, reuse, timings, worker count). Outputs are
  byte-identical to the pre-change export on the measured workloads: single-thread composition
  was 2.36x faster on the synthetic 1080p workload and about 2.9x faster end to end on the
  captured run; two workers added 10-22% wall gain at roughly 170-225 MB more Node memory.
  `scripts/benchmark-composition.mjs` reproduces the measurements; evidence is in
  `docs/engineering/project-velocity-benchmarks.md` and the sprint ledger is
  `docs/engineering/project-velocity-plan.md`.
- Experimental browser engines (ADR 0011, accepted: discovery and preview scope): `--engine`
  (`chromium`, `blood` or `auto`) and `--blood-cdp-url` on `discover`, `plan`, `preview`, `record`
  and `generate`; optional `engine` in Studio `/api/discover` and `/api/plan` and in the MCP
  `journey_plan` tool; `journey doctor --engines` probes Blood over CDP with loopback-only URL
  validation, reports engine versions and runs a cached live capability probe. Chromium remains
  the default and reference engine; Blood is headless CDP-attach only (WSL2/Docker on Windows),
  refused for headed, stored-session, mutation-guarded, presentation and session work. Run
  manifests, preview/CI results, discovery/plan results and Studio/MCP plan results record
  `browserEngine`, `browserEngineRequested` and `browserEngineReason`. Run manifests also persist
  the cached live capability probe for the engine that ran (`browserEngineProbe`: engine,
  version, probe version, `probedAt`, source, checks, `supported`), or `browserEngineProbeError`
  when the probe fails without failing the run; record and preview `--ci` results carry the same
  fields, and `scripts/inspect-run.mjs` prints a probe summary. `scripts/compare-runs.mjs` warns
  about engine mismatches. `auto` resolves ineligible
  operations to Chromium without contacting the Blood endpoint. Blood recording stays
  explicit-only and unqualified: the Phase 2 screencast diagnosis found a ~25 fps cadence ceiling
  (~40.6 ms median gap) on both slow and fast scrolls, with no repeated frames, and heavy
  animating pages stalled its screencast. Setup, pins and rollback:
  `docs/usage/browser-engines.md`.
- Persistent discovery cache: `--discovery-cache <dir>`, `--refresh-discovery` and
  `--clear-discovery-cache` on `discover`, `plan` and `generate` (matching core options). Local,
  bounded, cache version 2 keyed by URL, engine, probe/settle budgets and sorted allowlist,
  entries validated field by field, cached link diagnostics preserved, and bypassed with
  `--storage-state`. A fully cached page map starts no browser. On the four-page parity fixture,
  repeat plan time dropped from 3696.8 ms to 2.3 ms (Chromium) and 3336.3 ms to 1.0 ms (Blood),
  with identical steps.
- Engine benchmark, diagnosis and parity tooling: `scripts/benchmark-engines.mjs`,
  `scripts/diagnose-screencast.mjs`, `scripts/benchmark-kernels.mjs`, `scripts/compare-engines.mjs`
  (refuses cross-host comparisons), `scripts/probe-capabilities.mjs`,
  `scripts/check-discovery-parity.mjs`, `scripts/check-heavy-pages.mjs`,
  `scripts/check-blood-adversarial.mjs`, `scripts/check-cross-engine.mjs`,
  `scripts/profile-journey.mjs`, and the multi-page
  `tests/fixtures/parity` and `tests/fixtures/heavy` fixtures. The startup benchmark now splits
  Chromium cold launch (fresh Node process per sample) from warm launch and runs Blood cold
  start `--runs` times. The Blood frame-index sidecar was
  evaluated against optimized TypeScript and native baselines and not adopted (no product
  consumer; built-in crypto hashing is faster); it stays in `experiments/blood/frame-index/` as
  research. Evidence: `docs/engineering/blood-next-engine-benchmarks.md` and
  `docs/engineering/blood-next-engine.md`.
- Desktop session-to-demo pipeline (M3, ADR 0009): `journey agent --record <dir>` saves opt-in
  frames and a timeline; `journey session project` projects a validated `agent.session` into a
  schemaVersion 2 desktop project and run directory (executed actions only, trimmed idle gaps,
  grounding focus regions, redaction report). Studio opens, edits, saves and exports v2 desktop
  projects with a session browser and Open in Studio; the desktop shell adds a record toggle and an
  embedded Studio window. `journey export`/re-export produces MP4, WebM and GIF from stored frames
  without re-running desktop actions, with verified cache reuse. v1 browser projects are unchanged.
  Saving a run-backed desktop project now writes the edited project into the source run and
  rebuilds its stored timeline and frame timing from the edited steps, so Export re-renders the
  saved edits from stored frames without re-running desktop actions; saved projects keep the
  optional `runId` link. Live Windows fixture runs verified the CLI recording/projection/export
  path and the Electron shell's record toggle, embedded Studio window, Open in Studio projection,
  edit/save into the source run and re-export of the saved edits (with a local scripted
  endpoint); fake-desktop and synthetic-frame checks cover the remaining Studio paths.
- Desktop M1 live qualification on Windows 11: the five scripted desktop tasks, confirmation
  allow/deny paths, and overview/tray/hotkey/real-input/double-Escape stop controls pass 13/13
  live checks. Added the qualification mode, global stop hotkey, input monitor, UI Automation and
  vision wiring for `journey agent`, focus of the proposal target before typing, and the
  scroll-wheel sign fix in the Windows helper.
- Extended desktop capture matrix check with physical display detection, virtual-desktop and frame
  geometry, marker and pointer mapping, and JSON reports. Live single-display `ddagrab` and GDI
  checks pass; dual-display mixed-DPI and overlay monitor-follow are recorded as unqualified, and
  WGC stays deferred.
- `scripts/benchmark-grounding.mjs --prompt production` and
  `scripts/qualify-grounding-tasks.mjs` measure the real production grounding prompt and
  model-driven five-task gate. Both local models tested (Holo1.5-7B and UI-TARS-1.5-7B) are not
  qualified: production grounding scored 0/24 and 1/24, and both scored 0/5 tasks without
  dispatching an action or bypassing policy.
- Opt-in no-side-effects mode (`--no-side-effects`, issue #64) on `discover`, `plan`, `preview`,
  `record`, `present` and `generate`: blocks non-safe requests and beacons to approved origins,
  stops at the first unallowlisted request with exit code 3, and supports repeatable
  `--allow-request "METHOD origin/path"` entries with `*` wildcards. Recorded runs store a redacted
  guard report (method, origin and path only) in `run.json`; live probes against Vikunja and
  Django Oscar confirmed blocked state changes and explicit allowlisting.
- `journey compose <file>` renders the experimental multi-clip composition document (ADR 0006)
  to one MP4, through a namespaced `experimentalCompose` core export. It is not part of the
  release surface. The module also edits clips without touching source assets (`duplicateClip`,
  `removeClip`, `moveClip`, `splitClip`) and fingerprints a composition and its source frames
  (`compositionFingerprint`) for future render caching.
- The desktop agent action protocol in `packages/protocol`: the `agent` action set (pointer, keys,
  window, waitFor) plus the `agent.session` and `agent.task` documents, per ADR 0007 (desktop agent
  OS automation).
- A policy engine for agent actions with confirmations for consequential actions, a kill switch
  and redaction of secrets in logs and model context.
- Desktop surface adapters for Windows, macOS and Linux. Windows is qualified; the macOS and Linux
  adapters are unqualified.
- Voice sessions with push-to-talk.
- Skill packs that extend the agent with reusable task instructions.
- The Electron shell in `apps/desktop` for the agent overlay (confirmation cards, status and stop).
- `journey agent <instruction>` in the CLI to run a bounded desktop agent session.

### Fixed

- Visually hidden but semantically valid controls (for example Vikunja's `sr-only` task
  checkbox) are activated through their visible label or fail with the specific hidden-control
  error; no force-click is used (#62).
- GDI capture was replaced by DXGI (ffmpeg `ddagrab`) with a GDI fallback, per ADR 0008 (second
  capture method for desktop perception).

## [0.3.0] - 2026-12-18

"Instrumented demonstrations": application understanding, editorial planning, a creative timeline and
measured media, built on the qualified v0.2.0 engine. The v0.2.1 patch findings are prepared on their
own branch and are not part of this line.

### Added

- Browser-level Studio qualification of the editing surface: drag-and-drop and `Alt+Arrow`
  reordering, shift-click range selection, group move/duplicate/remove/scene/hold, timeline
  keyframe dragging with snapping and keyboard editing, application-map discovery with exclusions
  and grounded step insertion, planning explanations, a saved-project round trip and a real
  recording, all in Chromium against the built UI.
- An accessibility audit in the same suite: accessible names for every control, labelled form
  fields, document tab order, visible focus indicators, WCAG AA text contrast, 200% text scaling
  and reflow at 320, 390, 768 and 1280 px.
- Independent application qualification for v0.3.0: MkDocs Material 9.7.7 (documentation),
  PocketBase 0.40.6 (admin), Vikunja 2.8.0 (project management) and Django Oscar 4.2.1
  (e-commerce and dashboard), each recorded as pass with limitations or fail in
  [compatibility.md](docs/product/compatibility.md).
- Real-application safety probes for issue #50: destructive controls refused with the target intact,
  ordinary state changes shown to persist server-side after a run, and no autosave observed from
  typing in three applications; recorded in [SECURITY.md](SECURITY.md).

- `journey export --quality draft|balanced|high` selects encoder effort; `balanced` is exactly
  the previous default, so an export without the option is unchanged.
- Structured presentation elements: title and end cards, chapter markers, manual captions,
  lower thirds, anchored callouts, highlight regions and numbered steps, with a brand
  configuration (name, accent, typography, logo mark). They are additive project data, drawn by
  the compositor, editable in Studio with undo/redo, shown in a timeline lane and reusable
  through presentation templates.
- The harder planning benchmark: a multi-page held-out application where every case passes its
  objective to the planner, with expected outcomes defined first, and summary metrics for
  duration accuracy and narrative continuity. The deterministic planner now opens and tours
  several views in turn, ends a page inside a modal dialog or dismisses it safely, respects the
  objective's clause order, filters unreachable controls, and can target a native summary by its
  unique text.
- Studio timeline keyframes are draggable, keyboard-nudgeable and deletable on a zoomable,
  scrollable track, with snapping inside the step span; continuous edits coalesce into one undo
  entry.
- Deterministic narrative planning decomposes a multi-part objective into ordered clauses, does
  not repeat a control already shown, opens a disclosure before touring what it reveals, unlocks
  a nested prerequisite chain in order, scores pages by semantic feature groups with one bounded
  lookahead step, stops at a requested duration and reports a confidence with its reasons.
- Discovery models native and ARIA disclosures, menus and dialogs as views, records an
  element's full prerequisite chain and the page's feature groups, and reports bounded-run
  diagnostics. Opt-in probing fingerprints the state before and after, verifies that a reload
  restored it, and records navigation revealed only by interaction.
- The camera frames by shot purpose (form field, action, page), keeps a centre dead zone, and
  holds each framing long enough to read. `scripts/media-quality.mjs` measures the real camera
  plan and the exported video for hard cuts, clipped targets, short reading holds, blank frames
  and frame-difference spikes.
- Presentation accepts optional stage appearance (`stage.background`, `stage.radius`) and a
  `cursor` style (`arrow` or `dot`); absent fields render exactly as before.
- `scripts/benchmark-encoders.mjs --run <run>` qualifies encoders against a real Journey
  recording; on the Grafana walkthrough QSV kept its speed and CPU advantage over libx264.
- `journey --ci` runs any command unattended: stdin is never read, stdout carries one JSON
  document, human logs move to stderr, and exit codes distinguish validation errors (2) and
  safety refusals (3) from runtime failures (1).
- `JOURNEY_AI_TIMEOUT_MS` and `JOURNEY_AI_MAX_TOKENS` configure the AI request timeout and token cap
  (the 30 s / 2000-token defaults are unchanged when unset or invalid).
- The website has an FAQ, a copy button for install commands and a documentation entry point.
- An examples cookbook index and an MCP usage skill for coding agents.
- A Linux x64 CLI archive was built and exercised under WSL2 Ubuntu (version, doctor, validation,
  recording, WebM/GIF export); see [linux-cli-qualification.md](docs/engineering/linux-cli-qualification.md).
- Behavioral regression tests for the shared browser context: service workers never install or intercept, downloads never reach disk, contexts share no storage, a session file is the only storage input, and closing releases the context.
- Studio Origin enforcement tests for missing, empty, `null`, malformed, non-HTTP, duplicated and unapproved origins.
- Unit tests for the Node.js support floor and for atomic, owner-only session-file writes.
- A replay fidelity measurement (`pnpm replay:fidelity`) that re-exports a small recorded run and compares it
  frame by frame against the original recording with a documented metric and tolerance.

### Changed

- Timeline scene colours are bounded in lightness and their labels raised in opacity so every hue
  meets WCAG AA at the block's small text size; secondary hints that used `neutral-500` on the dark
  stage moved to `neutral-400`.
- The step editor's scroll-into-view honours `prefers-reduced-motion`.
- The test suite runs as two Vitest projects: the unit project is capped at two workers and the
  direct-browser suites run one file at a time, bounding concurrent Chromium instances; E2E
  recordings run serially. `docs/engineering/resource-profiles.md` documents which profile to run
  when.
- Studio planning is a cancellable job, and closing the Studio server aborts running jobs and waits for their cleanup.
- One shared target wording (`describeTarget` in the protocol package) and one control identity (`elementKey`) replace the duplicated copies in the engine, CLI and Studio.
- The AI planning prompt shows each action as an explicit JSON shape with one complete valid example, so local models stop returning shorthand steps that fail protocol validation. Qualified locally with Qwen2.5 7B (see [ai-qualification.md](docs/engineering/ai-qualification.md)).
- TodoMVC (jQuery example) is qualified as a second independent application; see
  [application-qualification.md](docs/engineering/application-qualification.md).

### Fixed

- Group scene and hold edits no longer drop the multi-selection (they are one undo entry like the
  other group operations).
- Shift-click range selection no longer toggles the clicked checkbox off as well as extending the
  range.
- `pnpm release:cut` works when the changelog has a title and intro before the `[Unreleased]`
  section.
- A recording no longer opens on the pre-application blank frame, click indicators mark the browser's actual input point, and the cursor no longer vanishes between moves.
- A deterministic plan no longer targets elements that an earlier step's state change removed: a
  select, checkbox/radio/switch or search box is planned after the targets discovered in the old
  state, and the tour then leaves the page by navigation instead of a possibly removed link. A
  resolution failure names the earlier state-changing step.
- AI provider responses are streamed through a 1 MB bound and cancelled past it instead of being
  buffered whole before the size check.
- Studio stored projects are read with a 5 MB limit and saved atomically (temporary file plus
  rename), so a crash cannot truncate a saved project.
- The MCP adapter rejects arguments that its published tool schemas do not document.
- The Studio recent-runs list shrinks at narrow widths instead of forcing the page to 343 px.
- Node.js requirement corrected from `>=22` to the real floor: `^22.13.0 || ^24.0.0 || ^26.0.0` (LTS lines only). Doctor rejects odd-numbered Current lines; CI runs 22.13, 24 and 26.
- AI payload redaction now covers encoded, duplicated, mixed-case and nested URL parameters, select options and string control states; an AI navigation that cannot be grounded to a discovered page is dropped instead of executed.
- Runtime action safety resolves the browser's accessible name, so an `<label for>` field can no longer be typed into through an innocuous CSS selector.
- Studio refuses a present but invalid `Origin` header (empty, `null`, malformed, non-HTTP) instead of treating it as absent.
- Session files are written atomically (temporary file plus rename) and created owner-only on POSIX instead of being chmodded after a plain write.

## [0.2.0] - 2026-12-15

Release candidate for Journey v0.2.0 "Intelligent Demonstrations". It is not
published: publication needs founder approval. See
[docs/release/v0.2.0-rc.md](docs/release/v0.2.0-rc.md) for the technical candidate note and
[docs/release/v0.2.0.md](docs/release/v0.2.0.md) for the prepared release notes.

### Added

- WebM (VP9) and GIF export in addition to MP4, through the engine, `journey export
--format` and Studio; GIF is explicitly bounded to 1280x720 at 20 fps.
- Authorized browser sessions: `journey session save/clear` and `--storage-state`
  for discovery, planning, preview and recording. Session state stays local and
  is never written into a project or sent to an AI provider.
- Optional `scene` grouping on steps, edited and displayed in Studio.
- Goal-focused deterministic tours: a stated objective narrows which page
  sections are toured, with no LLM required.
- Studio step editing in place, duplication, motion/assertion/scroll fields,
  presentation presets and controls, undo/redo, and project JSON import/export.
- Local live presentation: `journey present` runs a validated project step by
  step in a real browser under viewer control, with the same Actor and safety
  policy as a recording.
- Optional MCP adapter: `journey mcp` serves four bounded tools over stdio
  (inspect and validate a project, plan from a URL, re-export a run).
- Stateful discovery: page sections, views, declared and observed view
  transitions, and control prerequisites; `discover --probe-states` activates
  up to four safe view controls per page and restores the default state.
- Conservative replay recovery: a delayed target is waited for, then at most
  one uniquely equivalent control is used. Every recovery is recorded in the
  run manifest and printed by the CLI; ambiguous matches fail explicitly.
- `journey doctor [project]` now checks Chromium, `ffprobe` and the configured
  AI endpoint, and can validate a project file.

### Changed

- Licensed under Apache-2.0: `LICENSE` and `NOTICE` added and every package declares the license.
- The click ripple and target highlight mark the browser's measured input
  dispatch time instead of the earlier timeline record.
- Run manifests report stored frame bytes, and capture stops with a clear error
  below 512 MB free disk instead of filling the volume.

### Fixed

- The J015 second-round review fixes (heading target semantics, per-page AI
  grounding, safety deny-list parity) are integrated into the release chain.

### Added (earlier in the v0.2.0 chain)

- Explorer resolves element identity from the browser accessibility snapshot
  (label associations, `aria-label`, `aria-labelledby`, wrapping labels, native
  roles) and maps landmarks, heading positions, control state, options,
  section context and uniqueness. Pages settle for client-rendered content
  within a bounded window.
- Shared plan validation used by automatic, AI-assisted and manual planning,
  plus CLI `validate` and Studio run creation: initial navigation, approved
  origins, unique ids, ARIA roles, consequential/sensitive targets, declared
  duration and redundant actions.
- Deterministic planner tours by relevance and document order, demonstrates
  tabs, forms, selects, checkboxes and radios with synthetic values, switches
  one view, follows one related page and paces late content. No minimum length.
- CLI manual planning via `--steps` (project or step array), with clear errors
  instead of an unhandled validation failure.
- AI planning sends richer control semantics, validates through the shared
  boundary, performs at most one repair request and falls back deterministically.

### Changed (earlier in the v0.2.0 chain)

- Protocol role targets reject unknown ARIA roles at parse time.
- Discovery refuses links whose URL looks consequential, in addition to links
  whose label does.

### Fixed (earlier in the v0.2.0 chain)

- Scroll actions that cannot move (already visible target, nested container at
  its limit) are skipped entirely: no timeline event and no presentation hold.
- Nested scroll containers are scrolled instead of the window.

## [0.1.0] - 2026-12-09

First qualified MVP release. See [docs/release/v0.1.0.md](docs/release/v0.1.0.md) for installation, platform support, known limitations and troubleshooting.

### Added

- pnpm workspace scaffold: `apps/cli`, `apps/studio`, `packages/core`, `packages/protocol`.
- Versioned Journey project schema with Zod, including the closed action protocol.
- Explorer: bounded, read-only, same-origin application discovery.
- Director: deterministic planner plus optional OpenAI-compatible AI planning with schema validation, prompt-injection delimiting and deterministic fallback.
- Actor: all nine protocol actions, semantic element resolution, smooth scrolling, interaction timeline, pacing, cancellation and the 180 s recording bound.
- Motion: camera planning, cursor easing, click ripples and pace profiles.
- Capture: Playwright screencast frames, canvas compositor (zoom, cursor, highlight, dark/light stage), FFmpeg H.264 export at 1080p30.
- Replay/orchestration: full runs, previews, re-exports and run manifests.
- CLI: `init`, `discover`, `plan`, `validate`, `preview`, `record`, `export`, `generate`, `studio`, `doctor`.
- Studio Lite: React workflow (plan, edit steps, preview, record, cancel, playback, export, saved projects) with a loopback Fastify API, SSE progress, session-token and Host/Origin checks, and ranged video streaming.
- Fixture site and integration test (real browser discovery + planning), safety and planner unit tests, Studio API tests.
- Repository docs, example project, decision records and GitHub Actions CI.

### Changed

- TypeScript pinned to 6.x because typescript-eslint does not support TypeScript 7 yet.
- Capture viewport raised to 1920x1080 for maximum screencast resolution.

### Fixed

- Scroll steps now target a deterministic position instead of relying on `scrollIntoView`, which suppressed smooth-scroll capture.
- URL validation accepts localhost/private hosts while rejecting non-http(s) schemes.
