# Architecture overview

Journey is one shared engine with two interfaces (CLI and Studio) and one versioned action
protocol. It runs as a local application with modular internal boundaries - no microservices,
database or cloud infrastructure.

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

Three other paths reuse the same engine:

- `journey present` runs a validated project step by step under viewer control. It uses the same
  Actor, navigation guard and safety policy, but no capture or compositor: a step runs completely
  or not at all, and the pause boundary is always between steps.
- `journey studio` drives the engine through a loopback Fastify API: planning, preview, recording,
  cancellation, re-export and project persistence.
- `journey mcp` exposes four bounded operations (inspect, validate, plan, export) over MCP stdio.
  It has no raw browser control, arbitrary shell or filesystem access, or credentials.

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

It is experimental; see the [desktop agent master plan](../engineering/agent-master-plan.md).

## Packages

- `packages/protocol` - Zod schema for `demo.journey.json`: project metadata, presentation
  settings, optional scene names and per-step motion, and the closed action set (`navigate`,
  `click`, `hover`, `scroll`, `type`, `select`, `wait`, `focus`, `assert`). Every interface
  consumes it; it is the compatibility boundary. Its `agent` module holds the desktop action set
  and the separate `agent.session` and `agent.task` documents, versioned on their own.
- `packages/core` - the engine:
  - `explorer` - bounded same-origin discovery from DOM and accessibility data; never clicks or
    submits. It models sections, views (tab panels, dialogs, regions), declared transitions and
    control prerequisites; opt-in probing activates safe view controls and reloads to restore.
  - `director` - automatic, AI-assisted or manual planning into validated steps; goal-focused
    deterministic tours and fallback. A tour shows the targets it discovered in the current
    state before a control that commits state (select, checkbox/radio/switch, search box),
    runs that control last, and then leaves the page by navigation instead of a link the
    change may have removed.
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
  - `safety` - action policy, origin allow-list, blocked consequential actions.
  - `validation` - shared semantic checks for plans and projects.
  - `desktop` - the desktop surface contract, the safety policy and the bounded agent loop, with
    Windows, macOS and Linux adapters.
  - `agent` - the model gateway, computer-use adapter, voice sessions, tasks, sharing, session
    manager and skill packs.

## Apps

- `apps/cli` - Commander-based `journey` command: `init`, `discover`, `plan`, `validate`,
  `preview`, `record`, `export`, `generate`, `present`, `mcp`, `studio`, `doctor` and `session`.
- `apps/studio` - Studio: React/Vite UI plus a loopback-bound Fastify API (jobs with SSE
  progress, cancellation, project persistence, video range streaming). The API requires a
  per-process session token for mutations and validates Host/Origin headers.
- `apps/desktop` - the Electron shell for the desktop agent: overlay, confirmation cards, status
  and session control.

## Key invariants

1. The protocol is closed: no arbitrary code execution, uploads or shell. OS automation exists
   only as the typed, validated agent action set (ADR 0007).
2. Navigation is limited to approved origins; private addresses require explicit target
   authorization.
3. Destructive and purchase actions are blocked by default.
4. Raw footage and motion metadata are stored separately so exports can be re-composed.
5. One production capture method for demonstrations: Playwright's screencast API (see ADR 0002).
   Desktop agent perception uses its own platform capture path (ADR 0008).
6. Session state is a local secret: never written into a project, logged or sent to an AI
   provider, and revocable by deleting the file.
7. Interfaces are thin: the CLI, Studio and MCP adapter call the same validated engine operations.

## Further reading

- [Project format](../usage/project-format.md)
- [CLI reference](../usage/cli-reference.md)
- [Compatibility and migration](../product/compatibility.md)
- [Desktop agent master plan](../engineering/agent-master-plan.md)
- [Decision records](../decisions)
- [v0.2.0-rc release notes](../release/v0.2.0-rc.md)
