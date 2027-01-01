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
  Studio also reviews `journey.orchestration` documents (schema, static policy checks and risk
  classes) without reading local files or running steps; execution stays in the CLI.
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
    The `index.ts` entrypoint owns browser setup only: `traversal.ts` walks the same-origin queue,
    `page-identity.ts` inspects pages and resolves control identity, `observation.ts` models views
    and menus and runs probing, and `budgets.ts` enforces the shared page and time limits.
  - `director` - automatic, AI-assisted or manual planning into validated steps; goal-focused
    deterministic tours and fallback. A tour shows the targets it discovered in the current
    state before a control that commits state (select, checkbox/radio/switch, search box),
    runs that control last, and then leaves the page by navigation instead of a link the
    change may have removed.
  - `actor` - Playwright execution by accessible role/name, label, heading, test id, text or stable
    selector; smooth scrolling; interaction timeline; pacing; the 180 s bound; bounded recovery
    (wait for a delayed target, re-resolve duplicate names by region and heading context, then at
    most one uniquely equivalent control; stop with an explicit ambiguity error instead of guessing).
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
  - `compose` - the isolated experimental multi-clip composition prototype (ADR 0006); not part of
    the release surface.
  - `desktop` - the desktop surface contract, the safety policy and the bounded agent loop, with
    Windows, macOS and Linux adapters.
  - `agent` - the model gateway, computer-use adapter, grounding and projection, voice sessions,
    tasks, sharing, session manager and skill packs.
  - `target` - the universal `TargetAdapter` contract for live targets (ten operations with typed
    fail-closed `unsupported` results). Shared conformance tests cover each target family. The
    terminal family implements the contract first. The browser family is wrapped around the
    existing Playwright Actor by `BrowserTargetAdapter` in `actor/target-adapter.ts`, which
    supports `capabilities`, `launchOrAttach` (new blank session or attach through a Chrome
    DevTools Protocol endpoint), `interact`, `synchronize`, `verifyState`, `reset` and `cleanup`,
    returns `unsupported` for `discover`, `observe` and `capture`, and leaves the Actor fast path
    unchanged. The desktop family is wrapped by `DesktopTargetAdapter` in
    `desktop/target-adapter.ts` around an existing `DesktopSurface`; it supports `capabilities`,
    `discover`, `launchOrAttach`, `observe`, `interact`, `capture`, `synchronize` and `cleanup`,
    and returns `unsupported` for `verifyState` and `reset`. The desktop agent loop keeps its
    existing interface.
  - `terminal` - the first target family behind `TargetAdapter`: a deterministic fake adapter, a
    real `node-pty` adapter for local profiles, one shared profile parser and a streaming redactor.
    Both adapters support `capabilities`, `launchOrAttach`, `interact`, `synchronize` and `cleanup`;
    the other five operations return `unsupported`. `journey orchestrate` consumes terminal,
    browser live and playback steps (playback uses local project mappings and the normal preview
    or export path, never an adapter); `--dry-run` plans inputs and policy decisions without
    running steps. Studio offers a read-only orchestration document review and never executes it.

## Apps

- `apps/cli` - Commander-based `journey` command: `init`, `discover`, `plan`, `validate`,
  `preview`, `record`, `export`, `compose`, `generate`, `present`, `mcp`, `studio`, `agent`,
  `orchestrate`, `doctor` and `session` (`save`, `clear`, `project`). Global `--ci` switches a command to an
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
