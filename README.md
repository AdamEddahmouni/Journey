# Journey

An intelligent, local-first presentation engine that transforms real websites and web applications into cinematic, repeatable product demonstrations.

Journey opens your app in a real browser, discovers what is actually there, plans a short presentation, performs the interactions with smooth cursor movement, scrolling, click emphasis and camera zoom, and exports a 1080p MP4 plus a reusable project file.

## MVP features

- **Discover** a deployed URL or localhost app (bounded, read-only, same-origin).
- **Plan** automatically, with an optional AI-assisted planner, or edit steps by hand.
- **Record** real browser interactions - never a reconstruction of the UI.
- **Compose** cinematic motion: eased cursor, smooth scrolling, click feedback, intelligent zoom, dark/light stage presets and adjustable pacing.
- **Export** H.264 MP4 at 1920x1080, 30 fps, with no audio or watermark.
- **Replay** saved projects without AI; re-export with different styling.
- **Studio Lite**: a local web interface for planning, editing, preview, recording, cancellation, playback, export and reopening projects.
- **Safety first**: restricted action protocol, approved origins only, destructive/purchase actions blocked, fresh browser context, loopback-only Studio API with origin and session-token checks.

## Stack

TypeScript · Node.js LTS · pnpm workspaces · Playwright (Chromium) · Zod · Fastify · React + Vite · Tailwind CSS · shadcn/ui conventions · Commander.js · Pino · FFmpeg · Vitest

## Repository layout

```
apps/
  cli/        Journey command-line interface
  studio/     Studio Lite (React UI + loopback Fastify API)
packages/
  core/       Explorer, Director, Actor, Motion, Capture, Replay, Safety
  protocol/   Versioned action and project schema
tests/        Fixtures, integration, e2e and benchmarks
examples/     Example Journey projects
docs/         Product, architecture, decisions and usage docs
```

## Getting started

Requires Node.js 22+, pnpm, and FFmpeg on `PATH` for video export.

```sh
pnpm install
pnpm build
pnpm test
```

### CLI

```sh
pnpm journey --help
pnpm journey doctor

# Inspect and plan a demonstration
pnpm journey plan http://localhost:3000 --goal "Show the main features"

# Record it (writes artifacts/runs/<id>/demo.mp4)
pnpm journey record demo.journey.json --theme dark --pace normal

# Or do both, with approval
pnpm journey generate http://localhost:3000 --yes

# Re-style an existing run without touching the browser
pnpm journey export artifacts/runs/<id> --theme light --pace fast
```

### Studio Lite

```sh
pnpm studio          # Vite dev server for the UI
pnpm journey studio  # builds' server: serves the UI + API at http://127.0.0.1:4317
```

Studio needs the workspace built (`pnpm build`) so it can serve the compiled UI and API.

### Optional AI planning

Journey never requires an account or a model. To enable AI-assisted planning, set an OpenAI-compatible provider:

```sh
JOURNEY_AI_BASE_URL=https://api.openai.com/v1
JOURNEY_AI_API_KEY=...
JOURNEY_AI_MODEL=gpt-4o-mini
```

The model only proposes steps in the same protocol schema as the deterministic planner; every proposal is validated before execution, and any failure falls back to deterministic planning. Page content is treated as untrusted data.

## Useful commands

| Command            | Purpose                            |
| ------------------ | ---------------------------------- |
| `pnpm build`       | Build every workspace package      |
| `pnpm typecheck`   | Type-check every workspace package |
| `pnpm lint`        | Lint the repository                |
| `pnpm format`      | Format with Prettier               |
| `pnpm test`        | Run the Vitest suite               |
| `pnpm journey ...` | Invoke the CLI                     |
| `pnpm studio`      | Start the Studio dev server        |

## Documentation

- [MVP specification](docs/product/mvp-spec.md)
- [Release notes v0.1.0](docs/release/v0.1.0.md)
- [Architecture overview](docs/architecture/overview.md)
- [Decision records](docs/decisions/)
- [Usage](docs/usage/quick-start.md)

## License

Undecided. The repository is private during initial development; no public distribution license has been selected yet. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for dependency licensing notes.
