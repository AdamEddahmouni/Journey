# Objective profiles, presentation variants and diagnostics

- Status: current engineering record, 2026-12-27. This is an experimental-branch capability,
  not a release announcement.
- Decision record: [ADR 0014](../decisions/0014-objective-profiles-variants-diagnostics.md).
- Scope: Phase B1 core and CLI planning integration, Phase C1 core and CLI export integration,
  and Phase C3 core plus CLI diagnostic analysis. The modules use versioned schemas and do not
  change the browser project protocol (schema version 1).

## Objective profiles (B1)

`@journey/core` exports `packages/core/src/objectives`. A profile is a versioned, validated,
deterministic configuration with explicit provenance. Nine built-ins are included:

`product-overview`, `feature-introduction`, `onboarding-walkthrough`, `technical-demo`,
`developer-documentation`, `release-announcement`, `support-tutorial`, `sales-demo`,
`short-form-social`.

A profile names its discovery focus terms, page-budget hint, shallow-first preference, workflow
relevance weights and preferred/avoided patterns, action-selection preferences, scene ordering
style, target/minimum/maximum duration, pacing, camera direction, callout density, context
requirements and completion requirements.

CLI use:

```sh
journey plan http://localhost:3000 --goal "Complete onboarding" --objective-profile onboarding-walkthrough
journey generate http://localhost:3000 --objective-profile short-form-social
```

Current planning integration is bounded and explicit:

- Omitting `--objective-profile` keeps the previous deterministic planner behavior unchanged.
- When set, the profile's focus terms join the discovery objective and workflow/planning goal.
- Its duration target applies when `--target-duration` is absent, and its step preference caps
  `--max-steps` when that option was not supplied.
- `--json` and the CI plan result include the resolved `objectiveProfile` directives.
- Camera, callout, pacing and completion directives are returned for adapters. The deterministic
  planner does not yet rewrite scenes, callouts or camera paths from them. Presentation variants
  below carry the appearance controls; no unverified claim is made that every directive changes
  planned steps.

## Presentation variants (C1)

`@journey/core` exports `packages/core/src/variants`. Six versioned presets are included:
`clean-technical`, `cinematic-showcase`, `release-fast`, `documentation-tutorial`,
`minimal-capture` and `portrait-social` (1080x1920, 9:16).

A variant resolves over the project presentation, keeps existing elements and brand, accepts
explicit overrides, and never edits steps or recaptures the browser. Supported real settings map
to theme, fps, stage size, motion and pace and to `exportRun` options. The support map marks
controls the current protocol or compositor cannot apply (framing/transition direction, cursor
trail and automatic callout synthesis) as partial or unsupported.

CLI presentation-only re-export:

```sh
journey export <run> --presentation-variant portrait-social --out portrait.mp4
```

Precedence is explicit CLI flags (`--theme`, `--pace`, `--size`, `--fps`, `--format`, `--quality`),
then the variant defaults, then the CLI defaults (`mp4`, `balanced`). The CI export result reports
the effective `format`, `quality` and `presentationVariant`. The stored recording is unchanged.
Portrait mode changes the stage to 1080x1920; it does not re-crop or reframe the source capture,
and dense desktop UI can still be clipped. This limitation is reported by diagnostics.

## Presentation diagnostics (C3)

`@journey/core` exports `packages/core/src/diagnostics`. `analyzePresentationDiagnostics` is a
pure deterministic analyzer over a validated project plus optional timeline, frame manifest and
source viewport. It separates:

- `deterministic-defect`: measured geometry or schedule facts, such as a cursor outside the
  viewport, an element outside its composition, a callout/highlight region outside the source
  viewport, portrait clipping, or a step timed after the run ended;
- `heuristic-recommendation`: modeled guidance such as reading time, text width, callout overlap,
  rapid camera movement, long inactivity, repeated navigation and short result holds.

Every finding has a kind, severity, classification, timestamp when known, step/scene when known,
evidence and a corrective action. Missing evidence is listed in `notEvaluated`; no measurement
is invented.

CLI use:

```sh
journey diagnose demo.journey.json --json
journey diagnose demo.journey.json --run artifacts/runs/<run>
```

Without `--run`, timeline/frame checks stay unevaluated and the report status is `partial`.
Studio surfaces these diagnostics and the presentation variants in its Presentation lab
(see below).

## Evidence and limits

- Core unit tests cover all built-ins, schema validation, determinism, overrides, portrait stage
  validation, diagnostic classification and missing-data handling.
- Focused integration tests run in this session: see the checkpoint section in
  [Project Velocity plan](project-velocity-plan.md).
- The follow-up 2026-12-27 pass added real-browser Studio coverage, a rendered quality
  laboratory and one real application (Grafana OSS). See the checkpoint sections in the
  [Project Velocity plan](project-velocity-plan.md) and
  [qualification status model](qualification-status.md). Variant visual quality remains limited:
  the quality lab review found weak visual differentiation and unusable portrait readability.

## Checkpoint evidence (2026-12-27)

- `pnpm --filter @journey/core build`, `pnpm --filter @journey/cli build`, core and CLI
  typecheck passed during implementation.
- Focused tests passed: objectives unit 8, objective planning integration 3, variants 7,
  diagnostics 6, regeneration 7 (including the new junction, concurrent-output and frame-tamper
  tests), Studio batch manager 6 (including the new junction-root test), CLI commands 27 (one
  new validation-order test), CLI help coverage, workflow 9 and Director workflow integration 4
  (`10` files, `78` tests in the combined rerun; later runs repeat the regeneration, batch and
  CLI tests).
- A CLI smoke run of `journey diagnose artifacts/velocity/applications/projects/analytics-showcase.journey.json --json`
  exited 0, returned `evaluationStatus: partial` and listed `timeline` and `frames` as not
  evaluated because no `--run` was supplied. This confirms the command shape and honest missing
  evidence behavior only, not diagnostic quality on real recordings.

## Studio integration and precedence (2026-12-27)

- `GET /api/presentation-variants?runId=<id>` returns the six built-in variants resolved through
  core `resolvePresentationVariant` against the run's stored project presentation. Each entry
  carries applied export options, direction metadata, `controlSupport` and the list of controls
  that are not fully applied. Studio adds no second configuration system.
- `GET /api/runs/:id/diagnostics[?variant=<id>]` runs the core diagnostics analyzer on the stored
  browser project plus its `timeline.json` and `frames.json` when present. A missing or malformed
  evidence file keeps the affected checks in `notEvaluated` and adds an evidence note; the result
  is `partial`. Runs without a stored browser project return `409`.
- `POST /api/runs/:id/export` accepts `variant`. Precedence is: explicit request fields, then
  variant defaults, then the standard export defaults (`mp4`, `balanced`). Unknown variant ids
  fail with `400` before a job starts. The job result reports `presentationVariant`.
- Studio keeps its existing draft-preview rule: quality `draft` (including `release-fast` and
  `minimal-capture` variant defaults) produces a preview artifact under `previews/` and never
  replaces the canonical video. Requesting `quality: "high"` or `"balanced"` overrides the
  variant default and allows a canonical export.
- The Studio Presentation lab shows diagnostics with an explicit evaluation banner. A complete
  run with zero findings reads "Fully evaluated — no findings"; a partial run reads "Partially
  evaluated — not a clean result" and lists the unevaluated checks. It also shows variant
  settings, limitations, preview, export and a comparison table across variants. Preset
  selection, diagnostics, preview, comparison and canonical export were exercised in the
  Playwright Studio harness (clean and partial runs), and a run with the lab open stayed
  active during the responsive, contrast, target-size and tab-order sweeps (`b468953`).
  Studio has no per-parameter customisation of presets, and the comparison table is
  diagnostics, not a side-by-side visual comparison. The analyzer itself has no new
  media-quality evaluation.
- Portrait output from a landscape capture remains the existing 1080x1920 stage with the
  landscape page fitted (not reframed); the variant response lists the `framing`
  limitation, and Studio warns that export without recapture is possible but readable
  portrait needs a portrait-viewport capture and reframing. A native portrait browser
  viewport capture now exists (`record --capture-viewport 450x800 --device-scale-factor 2`
  or `recordProject({ capture: { viewport, deviceScaleFactor } })`), qualified on local
  responsive fixtures (see below); Studio has no portrait recapture control and there is
  no intelligent reframing. Nothing is exposed as a working cursor trail, transition or
  intro/outro generator.

## Pass 2: outcome verification and native portrait capture (2026-12-27)

- Automatic planning now returns an `outcome` object on plan results and in
  `journey plan --json` (`status`: `not-requested`, `verified`, `unverified` or `blocked`;
  each requirement records clause, subject, desired value, status, step ids and observed
  evidence, with an explanation). Explicit change/select clauses are checked at plan time
  against discovered controls and planned steps; `verified` means the plan names a control
  that matches the desired value, **not** that execution was observed or the resulting
  application state was checked. Page-opening goals ("Open/Show/Go to ...") are
  navigation intent, not extracted outcome requirements. Unavailable or ambiguous
  requirements gate the tour to open at most the most related **non-destructive** control
  (a control already naming the desired value as its current state is not clicked) and
  stop; completed actions are never treated as proof of the objective. Ten focused tests
  live in `packages/core/src/director/outcome.test.ts`; Grafana evidence is in
  [Qualification status](qualification-status.md).
- Objective profile directives beyond focus terms, duration/step budgets and the existing
  planning behavior are still not applied to camera, pacing, callouts or completion
  presentation. The bounded outcome check is independent of objective-profile selection.
- Capture geometry is additive: `capture` on `recordProject` accepts a validated viewport
  (positive integer CSS pixels; default 1920x1080) and device scale factor 1-4 (default 2).
  The presentation size stays separate from the browser viewport. Source frames are CSS
  viewport pixels, so a 450x800 portrait capture is scaled into the 1080x1920 stage.
- Portrait qualification (`artifacts/velocity/portrait/report.json`,
  `visual-review.json`): 4 local responsive fixtures recorded natively; docs-longform,
  form-request and nav-spa pass visual still review, dashboard-dense passes scoped as a
  difficult case. 1:1 and 4:5 remain review required; landscape captures are not reframed.
  Quality-lab pass 2 after the context camera and first-frame fix: 9 pass, 1 fail
  (`portrait-social-clip`). See [Project Velocity benchmarks](project-velocity-benchmarks.md)
  for timings and limits.
