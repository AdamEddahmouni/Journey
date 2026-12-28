# Architecture overview

Journey is one shared engine with two primary interfaces (CLI and Studio), an MCP adapter and an
experimental Electron shell. It uses versioned browser and desktop protocols. It runs as a local
application with modular internal boundaries - no microservices, database or cloud infrastructure.

## Data flow

```
URL / localhost app
        │
        ▼
    Explorer ──► semantic application map (bounded, read-only)
        │         sections · views · transitions · prerequisites
        ▼
    Director ──► ordered, validated Journey steps (automatic | AI | manual)
        │
        ▼
    Actor ─────► real browser interactions (Playwright), safety policy enforced
        │         conservative target recovery, recorded and reported
        ├──► Capture ──► screencast frames + interaction timeline
        │
        ▼
    Motion ────► camera keyframes, cursor easing, click feedback
        │
        ▼
    Compositor ─► canvas frames at the presentation size, streamed to FFmpeg
        │
        ▼
    FFmpeg ────► MP4 (H.264) · WebM (VP9) · GIF + reusable project + run manifest
```

Frames and motion metadata are stored separately (`frames/`, `frames.json`, `timeline.json`,
`demo.journey.json`, `run.json`) so a run can be re-composed with another theme, pace, size or
format without repeating browser interactions (`journey export`).

Other paths reuse the same engine:

- `journey present` runs a validated project step by step under viewer control. It uses the same
  Actor, navigation guard and safety policy, but no capture or compositor: a step runs completely
  or not at all, and the pause boundary is always between steps.
- `journey studio` drives the engine through a loopback Fastify API: planning, preview, recording,
  cancellation, re-export, project persistence, and opening/editing schemaVersion 2 desktop projects
  from recorded agent sessions. Playback and export of a desktop project use stored frames only.
- `journey mcp` exposes four bounded operations (inspect, validate, plan, export) over MCP stdio.
  Its project tools read browser schemaVersion 1 only; it has no raw browser control, arbitrary
  shell or filesystem access, or credentials.
- `journey compose` renders an experimental, separate multi-clip composition document (ADR 0006).
  It is not a Journey project format and is not part of the release surface.

A desktop agent path reuses the same engine around a second surface:

```
 instruction (text or voice)
        │
        ▼
   Agent loop ──► model gateway ──► protocol validation ──► safety policy (confirm/deny)
        ▲                                                        │
        │                                                        ▼
   perception (screen, accessibility tree, windows, mic)   desktop actuator (pointer, keys, window)
        │
        ▼
   session journal ──► Journey project (editable demo) · agent.task (automation) · audit
```

The desktop agent is experimental and sits on `main` as Unreleased work after the v0.3.0 cut. See
the [desktop agent master plan](../engineering/agent-master-plan.md) and
[desktop agent guide](../usage/agent.md).

## Packages

- `packages/protocol` - Zod schemas for Journey projects. Browser schemaVersion 1 carries project
  metadata, presentation settings, optional scene names and per-step motion, and the closed browser
  action set (`navigate`, `click`, `hover`, `scroll`, `type`, `select`, `wait`, `focus`, `assert`).
  Desktop schemaVersion 2 (`kind: "desktop"`) carries recorded desktop actions anchored to captured
  frames and is read through `anyProjectSchema`; browser-only readers keep using `parseProject`.
  Its `agent` module holds the separate `pointer`, `keys`, `window` and `waitFor` actions plus the
  `agent.session` and `agent.task` documents, versioned on their own. This package is the
  compatibility boundary.
- `packages/core` - the engine:
  - `explorer` - bounded same-origin discovery from DOM and accessibility data; never clicks or
    submits. It models sections, views (tab panels, dialogs, regions), declared transitions and
    control prerequisites; opt-in probing activates safe view controls and reloads to restore.
    Hidden menu items keep a targetable role identity, and bounded probing can observe options
    that exist only after a popup opens.
  - `director` - automatic, AI-assisted or manual planning into validated steps; goal-focused
    deterministic tours and fallback. A tour shows the targets it discovered in the current
    state before a control that commits state (select, checkbox/radio/switch, search box),
    runs that control last, and then leaves the page by navigation instead of a link the
    change may have removed. Explicit outcomes stay fail-closed: plan-time `verified` is a
    planned control-plus-assertion match, already-satisfied goals do not click again, and
    independent post-action observation is required before claiming the live application
    reached the requested state. AI still only proposes protocol steps.
  - `actor` - Playwright execution by accessible role/name, label, heading, test id, text or stable
    selector; smooth scrolling; interaction timeline; pacing; the 180 s bound; bounded recovery
    (wait for a delayed target, then at most one uniquely equivalent control).
  - `motion` - cinematic composition: grouped camera shots with hysteresis and page-change resets,
    Fitts-aware eased cursor travel, click ripples, pace profiles.
  - `capture` - Playwright screencast frames; the canvas compositor; FFmpeg encoding for MP4,
    WebM and GIF; the disk budget.
  - `replay` - orchestrates full runs, previews, re-exports and run manifests; reconciles a
    manifest when a later export produces a valid video.
  - `presentation` - live, step-by-step presentation.
  - `session` - validated, local, revocable browser storage state.
  - `safety` - action policy, origin allow-list, blocked consequential actions, and the opt-in
    no-side-effects request guard with its allowlist and redacted guard report.
  - `validation` - shared semantic checks for plans and projects.
  - `browser` - shared browser context creation; blocks service workers and installs the single
    route chain for navigation containment and the optional no-side-effects guard.
  - `browser-engine` - experimental engine selection (ADR 0011): qualified Chromium by default,
    opt-in Blood Browser over CDP for discovery/preview and explicit recording, fail-closed
    for headed/session/guarded runs.
  - `compose` - the isolated experimental multi-clip composition prototype (ADR 0006); not part of
    the release surface.
  - `desktop` - the desktop surface contract, the safety policy and the bounded agent loop, with
    Windows, macOS and Linux adapters.
  - `agent` - the model gateway, computer-use adapter, grounding and projection, voice sessions,
    tasks, sharing, session manager and skill packs.

## Apps

- `apps/cli` - Commander-based `journey` command: `init`, `discover`, `plan`, `validate`,
  `preview`, `record`, `export`, `compose`, `generate`, `present`, `mcp`, `studio`, `agent`,
  `doctor` and `session` (`save`, `clear`, `project`). Global `--ci` switches a command to an
  unattended run with one JSON document on stdout and classified exit codes.
- `apps/studio` - Studio: React/Vite UI plus a loopback-bound Fastify API (jobs with SSE
  progress, cancellation, project persistence, session listing/projection, desktop v2 editing,
  video range streaming). The API requires a per-process session token for mutations and validates
  Host/Origin headers. Saved projects and import/open accept browser v1 and desktop v2; new browser
  run jobs accept browser v1 only.
- `apps/desktop` - the experimental Electron shell for the desktop agent: overlay, control window,
  confirmation cards, tray, global shortcut, record toggle, Agent sessions and an embedded Studio
  window. Windows is the qualified surface; macOS and Linux adapters exist in the engine but are
  not wired in the CLI.

## Workflow graph intelligence (Sprint 3 B2)

`packages/core/src/workflow` builds a bounded, versioned (`WORKFLOW_GRAPH_VERSION = 1`)
semantic graph from one discovery result and is exported from `@journey/core`. Nodes cover pages,
routes, views, forms and controls; edges cover location, containment, navigation, reveal,
prerequisite, form advancement, submission and alternative paths. Every node, edge and milestone
carries provenance (`observed` 1.0, `declared` 0.9, `inferred` 0.5, `unknown` 0.2; fixed labels,
not probabilities) and evidence. Unknown links, inactive views without controls and untargetable
controls remain explicit `unknownRelations` entries rather than guesses. The graph is capped
(60 unknown relations, 120 milestones), deterministic and requires no graph database.

`workflowStateFingerprint` hashes a stable structural subset: normalized route, title, headings,
landmarks, sorted targetable control identities/roles/states, views and active dialog flags. It
excludes raw DOM ids, full-document hashes, timestamps, numbers, volatile text and order, so
volatile values do not churn the fingerprint; an unchanged fingerprint is still not proof of
visual equivalence. Duplicate routes (same pathname, different URL) and navigation cycles are
diagnostics, not merged pages.

`planWorkflow` derives bounded candidates for an objective: form candidates (safe fields in DOM
order, then at most one safe inferred forward control such as Continue/Next/Apply/Save and
continue, never sensitive controls), and page candidates (safe controls matching objective terms,
prerequisites first, links excluded). Sensitive controls, hidden controls with no demonstrated
prerequisite and chains with non-targetable prerequisites are skipped with reasons. The Director
consumes the graph only when `workflowGraph !== false`: selected form fields join the page tour,
one inferred forward control can close the form scene, and selected page actions execute safe
observed controls (view switches update reachability; an opened dialog ends the page). Inferred
edges never grant permission for a consequential action: sensitive, non-targetable, excluded or
unreachable controls are re-checked against the live discovery snapshot before every click.
`journey plan --json` and `PlanResult.workflow` expose a compact summary.

## Scene provenance and selective regeneration (Sprint 3 B3)

Recorded runs carry an additive `provenance.json` sidecar (version 1) written by `recordProject`
after capture. It connects each contiguous scene (grouped by the optional project `scene` label;
unlabelled steps form an implicit scene) to the application identity/origin and optional version,
discovered route(s), target identities, executed actions and step ids, source frame and time
ranges, per-step camera motion digest, presentation settings digest, capture identity (run id,
project/video file names, timeline digest, frames manifest digest, browser engine and viewport) and
toolchain versions. Canonical recordings (`run.json`, `timeline.json`, `frames.json`, frames,
video) and the project schema are unchanged; runs without the sidecar remain valid and assess as
unknown. Recording does not run a second discovery pass, so content fingerprints are optional
snapshot evidence; without them, live-matching scenes are conservatively `potentially_stale`
rather than claimed current. `snapshotsFromDiscovery` supplies structural fingerprints, headings
and a quantized layout signature for a capture source that has them.

`assessProject` (CLI: `journey assess <project> [--run <dir>] [--no-live]`) is read-only. It checks
capture dependency hashes against provenance, compares the current project's steps/targets and
presentation/camera settings with the recorded scene, and compares a bounded fresh discovery with
recorded routes, target identities, structural fingerprints and layout evidence. Scene states:
`current` (route, targets and recorded structural evidence matched; capture reusable, with
`requiresRender` for presentation/camera/video-output-only changes), `potentially_stale`
(content/layout fingerprint changed, missing fingerprint or unverified content), `invalidated`
(capture dependency mismatch, target origin change or unusable capture), `requires_recapture`
(confirmed missing control/route or changed project scene steps), `requires_review` (possible
rename, moved route, new prerequisite, unverifiable target strategy, application version mismatch)
and `unknown` (missing/unsupported provenance, no live observation, origin mismatch or bounded
discovery that did not observe the route). Presentation overlays, camera/step motion, theme,
stage, cursor, brand, fps or dimensions are presentation-only: they never invalidate a capture,
only request a re-render; removing the recorded video does the same. Sensitivity, targetability,
prerequisites and route availability are re-checked against fresh discovery. The `assess` command
stays read-only (invalidation and planning output only). Selective recapture and output assembly
are implemented separately by `journey regenerate` (see **Selective regeneration execution**
below); the assessment report does not perform them.

## Key invariants

1. The protocols are closed: browser projects cannot express arbitrary code, uploads, shell or OS
   actions. Desktop actions exist only as the typed, validated agent action set (ADR 0007).
   SchemaVersion 2 desktop projects are playback data; Studio never re-executes their actions.
2. Navigation is limited to approved origins; private addresses require explicit target
   authorization. The opt-in no-side-effects guard is a request heuristic in the same route chain,
   not a network sandbox.
3. Destructive and purchase actions are blocked by default for browser actions; desktop
   consequential actions need confirmation or are denied when unattended.
4. Raw footage and motion metadata are stored separately so exports can be re-composed. For a
   projected desktop run, saving edits in Studio rebuilds the stored timeline and frame timing
   without re-recording or re-running desktop actions.
5. One production capture method for demonstrated web pages: Playwright's screencast API (ADR 0002).
   Desktop agent perception uses its own platform capture path (ADR 0008).
6. Session state is a local secret: never written into a project, logged or sent to an AI
   provider, and revocable by deleting the file. Desktop screenshots are sent to the configured
   model unless `--no-frames` is passed.
7. Interfaces are thin: the CLI, Studio and MCP adapter call the same validated engine operations,
   with browser-only readers enforcing the v1 project boundary.
8. The CLI's unattended contract is consistent: under `--ci`, stdin is never read, stdout carries
   one JSON document, and exit codes distinguish validation (2) and safety (3) from runtime (1).

## Further reading

- [Project format](../usage/project-format.md)
- [CLI reference](../usage/cli-reference.md)
- [Compatibility and migration](../product/compatibility.md)
- [Desktop agent master plan](../engineering/agent-master-plan.md)
- [Decision records](../decisions)
- [v0.3.0 release notes](../release/v0.3.0.md)
- [Repository status](../engineering/status.md)

### Selective regeneration execution

`packages/core/src/regeneration/regenerate.ts` builds on the B3 assessment:

- `buildRegenerationPlan(project, assessment, provenance)` is read-only. It emits a versioned,
  validated plan with source project/provenance/timeline/frame-manifest digests and per-scene
  actions (`reuse`, `recapture`, `review`, `blocked`), reasons and capture ranges. Only scenes that
  start with their own same-origin navigation are independently recapturable; all others are
  blocked as state-dependent. Review or blocked scenes make the plan non-executable.
- `executeRegeneration(plan, { project, runDir, outputDir, approve: true, ... })` requires
  explicit approval, refuses changed or tampered sources, destinations inside the source run or
  already existing, and non-executable plans. It validates each recaptured scene as a standalone
  Chromium project in a fresh browser context, records only those scenes, splices reused source
  frames and recaptured frames/timeline events into a new staging run, re-verifies source digests,
  exports the new run, and commits it to the new destination with `regeneration.json`. Original
  recordings are never modified. The CLI exposes `journey assess --plan-out <file>` and
  `journey regenerate <plan> --project <file> --run <dir> --out <dir> --approve`.
