<div align="center">

<img src="brand/journey-lockup.svg" alt="Journey" width="340" />

### Cinematic product demonstrations, generated locally.

Turn any website or localhost app into a polished demo video - with a real browser,
a planned story, and smooth motion. 1920x1080 at 30 fps by default.

[![Node 22+](https://img.shields.io/badge/Node-22%2B-5FA04E?logo=node.js&logoColor=white&labelColor=0B0F14)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white&labelColor=0B0F14)](https://www.typescriptlang.org)
[![Playwright](https://img.shields.io/badge/Playwright-Chromium-2EAD33?logo=playwright&logoColor=white&labelColor=0B0F14)](https://playwright.dev)
[![Version](https://img.shields.io/badge/version-v0.2.0--rc.1-65D6E8?labelColor=0B0F14)](CHANGELOG.md)
[![Website](https://img.shields.io/badge/website-live-65D6E8?labelColor=0B0F14)](https://adameddahmouni.github.io/journey/)
[![Platform](https://img.shields.io/badge/Platform-Windows%2011%20%2B%20WSL2%20Linux-0078D4?logo=windows&logoColor=white&labelColor=0B0F14)](docs/product/compatibility.md)

</div>

![Journey Studio](.github/assets/studio.png)

<br />

## What it does

Give Journey a URL - deployed or `localhost` - and optionally an objective like
_"show how customers customize a piece of jewelry"_. It inspects the running application,
plans an ordered sequence of meaningful interactions, records them in a real browser with
eased cursor movement, smooth scrolling, click emphasis and camera zoom, then exports a
video (MP4 by default, or WebM/GIF) at the project's presentation size plus a reusable
project file.

- **Real, not reconstructed.** Footage comes from the actual browser rendering.
- **Local-first.** No account, no subscription, no cloud rendering. Your app and your data stay on your machine.
- **Repeatable.** The project captures the exact steps; re-record or re-style without redoing the work.
- **Optional AI.** Deterministic planning works with no model at all; an OpenAI-compatible provider can improve the story when configured.
- **Safe by design.** A closed action protocol, approved origins only, and purchase/destructive actions blocked by default.

## See it move

![Journey demo](.github/assets/demo.gif)

More examples - dark and light, fast and normal pacing - in [`examples/videos`](examples/videos).

## Features

| Area       | What you get                                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery  | Bounded, read-only crawl of same-origin pages (10 pages / depth 2 / 60 s by default), with sections, views, transitions and prerequisites; opt-in state probing                        |
| Planning   | Automatic (goal-focused, deterministic), AI-assisted (optional), or fully manual step editing                                                                                          |
| Execution  | Playwright + Chromium; semantic targeting by role, label, heading, test id, text or CSS; conservative target recovery                                                                  |
| Motion     | Eased cursor, smooth scroll, click ripples and highlights, intelligent zoom, dark/light stage                                                                                          |
| Pacing     | Fast / normal / slow profiles; per-step motion overrides                                                                                                                               |
| Output     | H.264 MP4 at the project's presentation size (1920x1080 default), 30 fps default, no audio, a small "Made with Journey" stage footer; WebM/GIF re-export; reusable `demo.journey.json` |
| Sessions   | Authorized sign-in state for signed-in apps, stored locally and revocable                                                                                                              |
| Interfaces | `journey` CLI, Studio Lite (local web UI), live `journey present`, and an optional MCP adapter                                                                                         |
| Safety     | Closed action set, origin allow-list, destructive-action blocking, loopback API with session token                                                                                     |

## Quick start

Requires **Node.js 22+**, **pnpm 11+**, and **FFmpeg** on `PATH`.

```sh
git clone https://github.com/AdamEddahmouni/journey
cd journey
pnpm install
pnpm build
pnpm --filter @journey/core exec playwright install chromium
pnpm journey doctor
```

### Record a demonstration

```sh
# Inspect and plan
pnpm journey plan http://localhost:3000 --goal "Show the onboarding flow" -o demo.journey.json

# Review, then record
pnpm journey validate demo.journey.json
pnpm journey preview demo.journey.json
pnpm journey record demo.journey.json --theme dark --pace normal

# One-shot
pnpm journey generate http://localhost:3000 --yes
```

Runs land in `artifacts/runs/<timestamp>-<name>/` with the MP4, the executed project,
raw frames, the interaction timeline and a manifest.

### Studio Lite

```sh
pnpm journey studio     # http://127.0.0.1:4317
```

Plan from a URL, edit the sequence, preview, record with live progress and cancellation,
play the result, re-export and save/reopen projects.

### Optional AI planning

```sh
JOURNEY_AI_BASE_URL=https://api.openai.com/v1
JOURNEY_AI_API_KEY=...
JOURNEY_AI_MODEL=gpt-4o-mini
```

Without these, Journey uses the deterministic planner. AI proposals go through the same
schema validation as everything else - the model never touches the browser.

## How it works

```mermaid
flowchart LR
    U[URL or localhost app] --> E[Explorer<br/>bounded discovery]
    E --> D[Director<br/>automatic / AI / manual]
    D --> A[Actor<br/>real browser + safety]
    A --> C[Capture<br/>screencast frames + timeline]
    C --> M[Motion + compositor<br/>cursor · zoom · stage]
    M --> F[FFmpeg<br/>stage-sized MP4 · WebM · GIF]
    F --> O[demo.mp4 + demo.journey.json]
```

The engine lives in `packages/core`, the versioned action format in `packages/protocol`,
and the interfaces in `apps/cli` (including live presentation and the MCP adapter) and
`apps/studio`. See [docs/architecture](docs/architecture/overview.md) for the module breakdown.

## Documentation

- [Quick start](docs/usage/quick-start.md) - install, first demonstration, signed-in apps
- [CLI reference](docs/usage/cli-reference.md) - every command and option
- [Project format](docs/usage/project-format.md) - schema, actions, scenes, motion
- [Studio guide](docs/usage/studio.md) · [MCP adapter](docs/usage/mcp.md) · [Public API](docs/usage/api.md)
- [Troubleshooting](docs/usage/troubleshooting.md)
- [Privacy](docs/product/privacy.md) · [Compatibility and migration](docs/product/compatibility.md)
- [Architecture](docs/architecture/overview.md) · [Decision records](docs/decisions)
- [v0.1.0 release notes](docs/release/v0.1.0.md) - historical first release
- [v0.2.0-rc candidate notes](docs/release/v0.2.0-rc.md) - unpublished release candidate (not a release)
- [MVP specification](docs/product/mvp-spec.md) - historical v0.1.0 product contract
- [Brand guidelines](brand/brand.md)

Contributing and the engineering standard: [CONTRIBUTING.md](CONTRIBUTING.md) ·
[docs/engineering](docs/engineering/README.md).

## Development

```sh
pnpm verify        # everything CI runs: build, lint, format check, typecheck, tests
pnpm build         # build all workspace packages
pnpm typecheck     # strict TypeScript across the workspace
pnpm lint          # ESLint
pnpm test          # Vitest (unit, integration, Studio API)
pnpm format        # Prettier
pnpm record:e2e    # full recording pipeline (needs Chromium + FFmpeg, about a minute)
```

Contributor setup, conventions and the review process are in [CONTRIBUTING.md](CONTRIBUTING.md); the
engineering standard lives in [docs/engineering](docs/engineering/README.md).

## License

No public distribution license has been selected yet; the repository is private during
initial development. Third-party licensing notes are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<div align="center">
<br />
<img src="brand/journey-mark.svg" alt="" width="36" />
<br />
<sub>Built with TypeScript, Playwright and FFmpeg.</sub>
</div>
