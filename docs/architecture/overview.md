# Architecture overview

Journey is one shared engine with two interfaces and one versioned action protocol. It runs as a straightforward local application with modular internal boundaries - no microservices, database or cloud infrastructure in the MVP.

## Data flow

```
URL / localhost app
        │
        ▼
    Explorer ──► semantic application map (bounded, read-only)
        │
        ▼
    Director ──► ordered, validated Journey steps (automatic | AI | manual)
        │
        ▼
    Actor ─────► real browser interactions (Playwright), safety policy enforced
        │
        ├──► Capture ──► screencast frames + interaction timeline
        │
        ▼
    Motion ────► camera keyframes, cursor easing, click feedback
        │
        ▼
    Compositor ─► canvas frames at the presentation size, streamed to FFmpeg
        │
        ▼
    FFmpeg ────► H.264 MP4 + reusable project + run manifest
```

Frames and motion metadata are stored separately (`frames/`, `frames.json`, `timeline.json`, `demo.journey.json`, `run.json`) so a run can be re-composed with another theme or pace without repeating browser interactions (`journey export`).

## Packages

- `packages/protocol` - Zod schema for `demo.journey.json`: project metadata, presentation settings and the closed action set (`navigate`, `click`, `hover`, `scroll`, `type`, `select`, `wait`, `focus`, `assert`). Every interface consumes it.
- `packages/core` - the engine:
  - `explorer` - bounded same-origin discovery from DOM and accessibility data; never clicks or submits.
  - `director` - automatic, AI-assisted or manual planning into validated steps; deterministic fallback.
  - `actor` - Playwright execution by accessible role/name, label, test ID or stable selector; smooth scrolling; records the interaction timeline; enforces pacing and the 180 s bound.
  - `motion` - cinematic composition: grouped camera shots with hysteresis and page-change resets, Fitts-aware eased cursor travel, click ripples, pace profiles.
  - `capture` - Playwright screencast frames; the canvas compositor; FFmpeg encoding.
  - `replay` - orchestrates a full run, preview, and re-export; run manifests.
  - `safety` - action policy, origin allow-list, blocked consequential actions.

## Apps

- `apps/cli` - Commander-based `journey` command. `journey studio` starts the Studio server from `@journey/studio/server`.
- `apps/studio` - Studio Lite: React/Vite UI plus a loopback-bound Fastify API (jobs with SSE progress, cancellation, project persistence, video range streaming). The API requires a per-process session token for mutations and validates Host/Origin headers.

## Key invariants

1. The protocol is closed: no arbitrary code execution, uploads or OS automation.
2. Navigation is limited to approved origins; private addresses require explicit target authorization.
3. Destructive and purchase actions are blocked by default.
4. Raw footage and motion metadata are stored separately so exports can be re-composed.
5. One production capture method: Playwright's screencast API (see ADR 0002).

## Roadmap

Milestones J001-J009 are defined in the [MVP specification](../product/mvp-spec.md) section 11.
