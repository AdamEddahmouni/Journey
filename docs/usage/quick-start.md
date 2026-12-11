# Quick start

## Requirements

- Node.js 22 or newer
- pnpm 11 or newer
- FFmpeg on `PATH` (needed for video export; `journey doctor` checks it)
- Chromium for Playwright: `pnpm --filter @journey/core exec playwright install chromium`

## Install and build

```sh
pnpm install
pnpm build
```

## Use the CLI

```sh
pnpm journey --help
pnpm journey doctor

# 1. Plan a demonstration from a running app
pnpm journey plan http://localhost:3000 --goal "Show the onboarding flow" -o demo.journey.json

# 2. Validate and preview it
pnpm journey validate demo.journey.json
pnpm journey preview demo.journey.json

# 3. Record and export
pnpm journey record demo.journey.json --theme dark --pace normal

# Re-style an existing run without re-running the browser
pnpm journey export artifacts/runs/<run-id> --theme light --pace fast

# Re-export at another size (the project's presentation size is the default)
pnpm journey export artifacts/runs/<run-id> --size 1280x720

# Other local formats (MP4 is the primary qualified format)
pnpm journey export artifacts/runs/<run-id> --format webm
pnpm journey export artifacts/runs/<run-id> --format gif --size 960x540 --fps 15

# One-shot: plan + confirm + record
pnpm journey generate http://localhost:3000 --yes
```

Artifacts land in `artifacts/runs/<timestamp>-<name>/`:

```
demo.journey.json   the exact project that was executed
frames/             raw screencast JPEGs
frames.json         frame timestamps
timeline.json       interactions, cursor targets, scrolls
demo.mp4            composed export at the project's presentation size
run.json            manifest: status (completed | captured | failed | cancelled),
                    capture and media duration, output size/fps/frame count
```

A run recorded with `--no-export` ends as `captured` (frames and timeline, no
video); `completed` always means the requested video exists. A failed or
cancelled export never replaces an earlier valid video.

Exports are H.264 MP4 by default; `--format webm` (VP9) and `--format gif` are
also supported locally. GIF is a limited presentation format: it is bounded to
1280x720 at 20 fps or lower, and its 10 ms frame delay quantizes timing.

## Demonstrating a signed-in application

```sh
# Opens a dedicated browser: sign in yourself, then press Enter.
pnpm journey session save http://localhost:3000 -o artifacts/sessions/app.json

# Use the saved state for discovery, planning, preview or recording.
pnpm journey plan http://localhost:3000 --storage-state artifacts/sessions/app.json -o demo.journey.json
pnpm journey record demo.journey.json --storage-state artifacts/sessions/app.json

# Revoke the session by deleting its file.
pnpm journey session clear artifacts/sessions/app.json
```

The session file holds cookies and local storage, so it is a secret: keep it
local and never commit it. Journey never reads your personal browser profile,
never writes session state into a project file, and never sends it to an AI
provider.

## Manual planning

Manual planning works on the project file, so it needs no AI and no browser:

```sh
# Start from a draft, then edit the steps array by hand or in Studio
pnpm journey init -o my-demo.journey.json --url http://localhost:3000

# A draft may be incomplete. Validate explains what is missing.
pnpm journey validate my-demo.journey.json

# Feed the edited sequence back through the shared planner boundary
pnpm journey plan http://localhost:3000 --planner manual --steps my-demo.journey.json -o planned.journey.json

pnpm journey preview planned.journey.json
```

`--steps` accepts a full project file or a bare JSON array of steps. `preview` and
`record` refuse an invalid project before a browser starts.

## Use Studio Lite

```sh
pnpm build
pnpm journey studio     # serves the UI + API at http://127.0.0.1:4317
```

Or develop the UI with hot reload:

```sh
pnpm journey studio    # API on http://127.0.0.1:4317
pnpm studio            # Vite dev UI on http://localhost:5173, proxying /api to the API
```

Studio can plan from a URL, edit the step list, preview, record with live progress and cancellation, play back the result, re-export, and save/reopen projects.

## Optional AI planning

Set an OpenAI-compatible provider before planning with `--planner ai` or the AI planner in Studio:

```sh
JOURNEY_AI_BASE_URL=https://api.openai.com/v1
JOURNEY_AI_API_KEY=...
JOURNEY_AI_MODEL=gpt-4o-mini
```

Without these variables, Journey falls back to the deterministic planner and says so.

## Example project

`examples/landing-page/demo.journey.json` shows the project format. Point it at your app and run `journey validate` first.
