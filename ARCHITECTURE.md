# Architecture

The canonical architecture document is
[docs/architecture/overview.md](docs/architecture/overview.md). Read it before
changing engine behavior. Architecture decision records live in
[docs/decisions/](docs/decisions/).

Quick map:

- `packages/protocol` - versioned project and action schemas; compatibility
  boundary (browser schema 1, desktop schema 2 per ADR 0009).
- `packages/core` - Explorer (bounded discovery), Director (validated
  planning), Actor (Playwright execution and safety), Motion and Capture
  (cinematic frames, compositor, FFmpeg), Replay (runs, provenance, capture
  geometry), Regeneration (assessment and selective recapture), Presentation,
  Safety and supporting experimental modules.
- `apps/cli` - `journey` command surface and unattended `--ci` contract.
- `apps/studio` - React UI and loopback Fastify API.
- `apps/desktop` - experimental Electron shell and Windows desktop agent.
- `tests/`, `scripts/`, `examples/`, `site/`, `brand/` - fixtures, harnesses,
  examples, website and identity assets.

Data flow: `URL -> Explorer -> Director -> Actor -> Capture -> Motion ->
Compositor -> FFmpeg -> MP4/WebM/GIF + project + manifest`. Frames and motion
metadata are separate so exports can be recomposed without repeating browser
interactions. AI never controls the browser directly; the Actor executes only
validated steps.
