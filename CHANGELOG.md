# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project intends to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.5.0] - 2026-12-30

### Security

- Remediated GHSA-p9q2-3w37-w9wr by forcing `minimatch` 11.0.25 through a narrow
  `pnpm-workspace.yaml` override covering the vulnerable `>=11.0.0 <11.0.25` range. Both the
  production Studio `@fastify/static` → `glob` chain and the development ESLint and
  TypeScript-ESLint chains resolve the fixed version; the full-lockfile OSV scan has no findings.

### Added

- Confirmed fresh replay preserves safe recording options (`theme`, `pace`, viewport, device scale
  factor, visible-browser preference, no-side-effects guard and capture-only output preference) from
  an optional manifest snapshot. Sensitive permissions are reset: consequential actions require an
  explicit renewed grant and confirmation, and request allowlists or session-state files are never
  inherited; output paths always come from a fresh contained run directory. An unchecked renewed-
  permission checkbox is available for safe retries as well as confirmed fresh replays.
- Native portrait and square browser capture: `presentation.captureViewport` and the `PRESENTATION_PRESETS`
  (`landscape` 1920x1080, `portrait` 1080x1920, `square` 1080x1080) pair the output stage with a matching
  browser viewport. `journey record`, `journey demo`, `journey preview` and `journey generate` accept
  `--preset`, and Studio presets set the matching capture viewport for browser projects. Portrait and
  square layouts use a readable vertical design scale, keep the project caption, watermark, captions
  and overlay text inside the 80% title-safe area, and keep brand marks inside the 90% action-safe
  area. Existing projects without a capture viewport keep the 1920x1080 scaled layout.
- Batch watch mode: `journey batch <config> --watch` records once, then watches the config and
  referenced project files, debounces bursts by 300 ms, coalesces changes during a run into one
  pending rerun, reloads project lists on config edits and ignores unrelated files. Extra
  application files or non-recursive directories can be watched with the config's `watchPaths` array
  or repeatable `--watch-path <path>` flags. Core exports `watchBatchFiles`. Ctrl+C aborts the active
  cycle, closes the watchers and waits for recording cleanup. `--watch` cannot be combined with
  `--plan` or `--ci`.
- Drift-aware watch workflow: `journey batch <config> --watch --drift` compares fresh recordings
  with existing baselines, records drift for review without auto-accepting baselines, and uses
  selective regeneration (with full-replay fallback) on project-only edits. `--drift-once` provides
  a deterministic CI-compatible single pass with an atomic `journey.watch-drift.report`; output,
  baseline and report paths are ignored to prevent feedback loops, pending change paths are capped,
  items run serially, and config items can name `baseline` and `sourceRun` paths. Core exports
  `runWatchDriftCycle`, `runWatchDriftOnce`, `watchDriftBatch` and `writeWatchDriftReport`.
- Director explanations now name the deterministic `decisionRule` that selected each ranked
  interaction, give a `rejectionReason` for every rejected alternative, cover dynamic menu and
  prerequisite interactions, and list excluded, sensitive, disabled, hidden, duplicate and
  already-satisfied controls under `diagnostics.excludedInteractions`. Scene, decision, goal and
  prerequisite URLs are redacted like interaction explanations. Added real-browser end-to-end
  fixtures that align every explanation with the planned step.
- Demo drift and reviewed repair: `journey drift baseline|compare|accept|rollback|repair` with
  content-stable baseline identity, automatic run environment metadata (browser version, fonts,
  viewport, device scale factor, recording options, capture metadata, project identity), semantic
  step alignment, target-identity and goal-outcome differences, added-step failure, reviewed masks,
  redacted outcomes, CSP-safe HTML reports, explicit environment-mismatch overrides, and atomic
  project repair with diff preview, backup and history. Browser runs now record environment
  metadata in `run.json`; existing projects and runs remain compatible.
- Selective drift regeneration: `journey drift regenerate <run> --project <repaired> --out <dir>`
  plans scene dependencies from the source run, reuses unchanged recorded frames when starting
  state is proven independent, recaptures only affected scenes with real browser capture, and
  re-composes the video with separate capture and export timings. Uncertain dependencies fall back
  to a full replay; output is staged atomically with cancellation cleanup, and `--plan-only`
  exposes the deterministic reuse/recapture plan. Changed scroll offsets, presentation/capture
  settings and scene regrouping are detected explicitly; regenerated runs record fresh provenance
  and accept `--app-revision` instead of copying the source run's revision.
- Intelligent drift repair: `journey drift repair --discover` inspects the current application
  state in Chromium (or `--snapshot <file>` ranks a saved bounded snapshot) and proposes ranked
  replacement candidates with reasons from accessible roles and names, related wording, stable
  attributes, landmarks, heading, relative position, structure, previous interactions and expected
  outcomes. Results are classified `high-confidence`, `ambiguous` or `unsupported`; hidden,
  disabled and covered controls are excluded, present or hidden original targets, wrong-outcome
  failures and targetless actions are blocked, and ambiguous candidates require explicit
  `--candidate` selection with `--confirm-ambiguous`. Chosen targets are revalidated against the
  observed snapshot, proposals record candidate provenance, and `journey drift repair-undo` plus
  `journey drift repair-history` restore and list repair records with stale-undo protection.
  Paired application-version fixtures measure 5/5 correct high-confidence recoveries and zero false
  recoveries across nine scenarios; see
  [repair candidate evaluation](docs/engineering/repair-candidate-evaluation.md).
- Corrected fixture-tested AI provider adapters for the next milestone: Anthropic Messages now
  sends `x-api-key` with `anthropic-version: 2023-06-01` instead of a Bearer token, and the default
  endpoints for xAI, Perplexity and Together now match their documented OpenAI-compatible URLs.
  Providers remain fixture-tested only, not live-qualified.
- Selective regeneration benchmarks: `pnpm benchmark:selective` runs paired
  selective-vs-full-replay workloads with real Chromium and FFmpeg, verifies frame, timeline,
  semantic outcome, provenance, cache identity and decode invariants, and writes JSON plus
  Markdown evidence. Added repeated paired cases for small and multiple independent scene changes,
  a scenario sweep (all-scene change set, navigation and scroll changes, presentation, viewport,
  session and reorder full-replay fallbacks, cancellation, missing artifacts and cache
  invalidation) and native portrait/square selective cases. Measured results and limits are
  recorded in `docs/engineering/selective-regeneration-benchmarks.md`.
- Public `@journey/sdk` programmatic interface: model-free validation, deterministic and manual
  planning, recording, export, redacted failure diagnostics and recovery plans, drift baselines,
  comparison, reviewed repair, regeneration plans, selective regeneration, batch runs, watch
  workflows, typed progress events, cancellation and capability discovery. State-changing baseline
  replacement, rollback, repair and replacement regeneration require explicit confirmations.
  Includes an independent external consumer example (`examples/sdk-consumer`), a packed-consumer
  verification script with a headless GitHub Actions workflow, and SDK/automation documentation.

- Studio drift workspace: a dedicated workspace and reusable loopback APIs for creating and
  reviewing baselines, comparing a fresh run with side-by-side, overlay and difference frame
  views, changed-region bounding boxes, semantic target and objective differences, environment
  mismatches, reviewed mask editing and region-derived mask proposals, confirmed repair
  preview/apply on a contained copy, confirmed baseline accept/rollback with history, and
  background selective regeneration with progress, cancellation, video review and result
  inspection. New runs appear in Recent runs; server paths remain contained and internal
  directories are not returned.
- Studio candidate repair workspace: the drift workspace now discovers ranked replacement
  candidates for a changed step with confidence and ambiguity labels, evidence and reasons,
  original versus proposed targets, explicit candidate selection, refusal for ambiguous or
  unsupported candidates, fresh revalidation before apply, stale-proposal rejection, confirmed
  apply, repair history and undo, followed by replay and selective regeneration. Added reusable
  loopback APIs and real-browser tests for recovery, ambiguity, stale rejection, undo and
  regeneration; paths remain contained and diagnostics redacted.
- Hardened public `@journey/sdk` consumer contracts: structured validation and cancellation
  errors, strict option and provider-isolation validation, typed operation results, an export
  boundary and declaration check, standalone strict TypeScript consumer verification, and a
  documented decision to keep the package `private` as an explicit publish guard. The SDK remains
  unpublished and the model-free default is unchanged.
- Fresh sealed planning evaluation corpus: 13 Northstar fixtures covering overview, dashboard,
  settings with hidden prerequisites, forms, a three-page workflow, menus, dialogs, auth boundary,
  search/filter, dynamic content and a negative destructive-control case, evaluated once without
  tuning. The single qualification run executed 12/12 with 95.8% planned coverage, 87.5% observed
  coverage, 18/18 objective fulfillment and zero safety, redundancy or execution violations;
  honest gaps are recorded. A general multi-page workflow transition fix moved `heldout-workflow`
  from 0% to 100%, taking held-out to 95% planned / 85% observed / 16/16 objective; because that
  corpus was used to diagnose the fix it is no longer described as untouched for future tuning.
  See `docs/engineering/held-out-planner-comparison.md`.
- Expanded planning evaluation corpus with separate development (`tests/fixtures/planning-dev`,
  10 Harbor cases) and held-out (`tests/fixtures/planning-heldout`, 10 Beacon cases) fixtures
  covering settings, dashboards, search/filtering, forms, multi-page workflows, menus, dialogs,
  auth boundaries, hidden prerequisites and dynamic content. Added deterministic planner
  improvements (stemmed goal matching, navigation-chrome filtering, page-local control matching,
  objective view budgets, dialog completion, delayed-content settle wait and explicit ARIA roles
  for hidden menu items) while preserving the original Atlas hard benchmark (8/8 executed,
  observed/planned coverage 0.875, objective 6/6, zero violations). Pre-fix results (development
  10/10 executed, 100% planned / 95% observed, 15/15 objective; held-out 10/10 executed, 85%
  planned / 75% observed, 14/16 objective, zero violations) are preserved in the engineering
  record alongside the post-fix and sealed results.

## [0.4.0] - 2026-12-30

Release candidate for the integrated browser product; untagged and unpublished. Desktop agent work remains experimental and is not part of the qualified browser surface. See [docs/release/v0.4.0.md](docs/release/v0.4.0.md).

### Security

- Remediated GHSA-p9q2-3w37-w9wr by forcing `minimatch` 11.0.25 through a narrow
  `pnpm-workspace.yaml` override covering only the vulnerable `>=11.0.0 <11.0.25` range. The
  production path (`@journey/studio` → `@fastify/static` → `glob`) and development tooling
  (`eslint`, `@eslint/config-array`, `@typescript-eslint/typescript-estree`) now resolve a fixed
  version; the full-lockfile OSV scan has no findings.

### Added

- `journey schema [--schema-version 1|2]` and `projectJsonSchema()` / `serializeProjectJsonSchema()`
  export draft 2020-12 JSON Schema documents for editor validation, generated from the same Zod
  project schemas the readers use.
- `journey captions <input>` exports SRT or WebVTT sidecars from `caption` presentation elements on
  the final timeline: end-anchored run captions resolve against the exported run length, and a
  composition maps run-clip captions through trims, transitions and clip offsets.
- Batch recording: `journey batch <config>` records multiple browser projects with bounded
  concurrency, continues after per-item failures, supports cancellation, `--plan`, `--no-export`
  and a deterministic JSON report (`--report`). Core exports `runBatch`, `loadBatchConfig` and
  `batchConfigSchema`.
- `journey completions <shell>` prints or writes bash, zsh and fish completion scripts generated
  from the live command tree. `--out` creates parent directories; `--ci` requires `--out`.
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
- Studio appearance: System, Light and Dark choices with semantic colour tokens, a persisted
  preference applied before first paint, live operating-system appearance changes, WCAG AA
  contrast checks and 200% scaling checks. Export rendering stays independent of Studio.
- `journey demo` records and exports the bundled Signal sample in one command: temporary loopback
  server, real browser capture, MP4 export, reusable project saved in the run directory, printed
  run/video paths and guaranteed server cleanup. `journey demo --serve` keeps the serving-only
  mode; `--ci` is supported for the recording mode and refused for `--serve`.
- Structured replay failure reporting and safe recovery: failed runs store a typed failure record
  (code, stage, step, dispatch certainty, earlier-interaction record, bounded candidates), and
  Studio and the CLI offer only safe recovery actions. Re-export, open/repair project, genuinely
  safe retry, and explicit confirmed fresh replay are distinguished. A plain retry appears only
  when no earlier interaction completed and the failed action did not reach the page; when earlier
  interactions ran (or an older record cannot prove they did not), Studio requires explicit
  confirmation for a complete fresh replay from step 1. Ambiguous targets and uncertain dispatches
  block plain retry and keep the failed run. No checkpoint continuation is supported.
- Shareable failure diagnostics are redacted before storage and display in run manifests, Studio
  job errors, batch reports and CLI/CI error output: URL credentials, tokens, sensitive query
  values, email addresses, long numeric identifiers, local file paths and HTML markup are removed,
  and assertion failures never copy page text. Session listing and open routes reject symlinked or
  junctioned run folders and files outside the runs root.
- Studio batch export API (`/api/batches`): jobs name existing runs by id, export into a contained
  batch folder, support list/get/cancel/resume, and serve only completed outputs that pass strict
  path-shape, canonical real-path and manifest-consistency checks. The run video, project and
  retry routes and every batch route declare an explicit per-route rate limit.
- `pnpm preflight` and `scripts/preflight.mjs` check platform, Node.js, pnpm, FFmpeg, ffprobe,
  launchable Playwright Chromium and canvas font rendering, with actionable fixes and `--json`
  output. `scripts/setup-user-env.sh` stages Chromium libraries, fonts and Playwright in user-local
  paths with no sudo, and the unit test pool drops to one worker on machines with under 8 GiB RAM.

### Fixed

- Studio batch output serving rejects traversal, absolute, drive-letter, UNC and mixed-separator
  paths, symlinked or junctioned roots/folders/outputs, manifest/spec mismatches and completed
  batches that try to resume; the run project route rejects symlinked or junctioned run folders and
  project files, and the run video, project, retry and batch routes enforce explicit per-route
  limits.
- Ambiguous replay targets now stop with the typed `AmbiguousTargetError` (`code:
AMBIGUOUS_TARGET`) and a message that starts `Run stopped: ambiguous target ...`. The previous
  `Paused on ambiguous target` and Playwright strict-mode wording are retired because the run is
  terminal, not resumable. The error lists the candidates, no click is dispatched, and CI mode
  exits with code 1. Region and heading context recovery applies only when exactly one candidate
  matches.
- Visually hidden but semantically valid controls (for example Vikunja's `sr-only` task
  checkbox) are activated through their visible label or fail with the specific hidden-control
  error; no force-click is used (#62).
- GDI capture was replaced by DXGI (ffmpeg `ddagrab`) with a GDI fallback, per ADR 0008 (second
  capture method for desktop perception).
- Studio run lists, failure details and recovery controls use the semantic appearance tokens in
  light and dark themes instead of hard-coded dark colours; retry is labelled `Retry from step 1`.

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
