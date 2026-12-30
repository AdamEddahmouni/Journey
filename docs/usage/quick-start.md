# Quick start

## Requirements

- Node.js LTS lines only: 22.13+, 24, or 26 (26 recommended)
- pnpm 11 or newer (source builds only)
- FFmpeg with `ffprobe` on `PATH` (needed for video export; `journey doctor` checks both)
- Chromium for Playwright (install commands below)

Windows 11 (x64) is qualified. Linux (x64, WSL2 Ubuntu) is qualified when FFmpeg is available;
without it, video export cannot run. macOS and ARM64 are not qualified. See
[Compatibility and migration](../product/compatibility.md).

## Install from npm

```sh
npm install -g journey-demo@0.3.0
npx --yes playwright@1.66.1 install chromium
journey doctor
journey studio
```

The [published package](https://www.npmjs.com/package/journey-demo/v/0.3.0) includes the CLI and Studio. The package install and Studio smoke test passed on Windows, Linux and macOS. The recording qualification above still applies. When using npm, replace `pnpm journey` with `journey` in the examples below.

## Install and build from source

```sh
git clone https://github.com/AdamEddahmouni/Journey
cd Journey
pnpm install
pnpm build
pnpm --filter @journey/core exec playwright install chromium
pnpm journey doctor
```

`journey doctor` checks Node.js, FFmpeg, `ffprobe`, Chromium and the optional AI endpoint. Pass a
project file (`journey doctor demo.journey.json`) to validate it too.

## Try the bundled sample

```sh
journey demo
```

`journey demo` records and exports the bundled Signal sample in one command. It starts a temporary
local server, records real browser interactions, saves the reusable project and writes an MP4, then
stops the server and prints the run and video paths. Use `journey demo --serve` to open the bundled
sample in the browser instead (add `--no-open` to only print the URL and `--port <port>` to pick a
port; stop it with Ctrl+C). Use `pnpm journey demo` in a source checkout.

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

# Present it live, step by step, in a browser
pnpm journey present demo.journey.json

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

A run recorded with `--no-export` ends as `captured` (frames and timeline, no video); `completed`
always means the requested video exists. A failed or cancelled export never replaces an earlier
valid video. The full command and option list is in the [CLI reference](cli-reference.md).

## Re-style and re-export an existing run

No browser is needed: the run's frames and timeline are re-composed.

```sh
pnpm journey export artifacts/runs/<run-id> --theme light --pace fast
pnpm journey export artifacts/runs/<run-id> --size 1280x720
pnpm journey export artifacts/runs/<run-id> --format webm
pnpm journey export artifacts/runs/<run-id> --format gif --size 960x540 --fps 15
```

MP4 (H.264) is the primary qualified format. WebM is VP9. GIF is a limited presentation format:
it is bounded to 1280x720, 20 fps and 30 seconds, and its 10 ms frame delay quantizes timing. All
exports are silent. The stage footer carries a small "Made with Journey" attribution; no other watermark is
added.

## Demonstrating a signed-in application

```sh
# Opens a dedicated browser: sign in yourself, then press Enter.
pnpm journey session save http://localhost:3000 -o artifacts/sessions/app.json

# Use the saved state for discovery, planning, preview, recording or presentation.
pnpm journey plan http://localhost:3000 --storage-state artifacts/sessions/app.json -o demo.journey.json
pnpm journey record demo.journey.json --storage-state artifacts/sessions/app.json

# Remove Journey's local copy. This does not sign out the application.
pnpm journey session clear artifacts/sessions/app.json
```

The session file holds cookies and local storage, so it is a secret: keep it local, never commit
it, and delete it when done. Deleting it (or `session clear`) only removes Journey's copy; the
application's session remains valid until you sign out there or it expires. To revoke access, sign
out of the application - or end the session in its account settings - and then delete the file.
Journey never reads your personal browser profile, never writes session state into a project file,
and never sends it to an AI provider.

A recording made while signed in shows whatever the application showed. Its frames, screenshots
and exported video can contain personal data, so review them before sharing. See
[Privacy and data handling](../product/privacy.md).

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

`--steps` accepts a full project file or a bare JSON array of steps. `preview` and `record`
refuse an invalid project before a browser starts. The project format, actions and targets are
documented in [Project format](project-format.md).

## Use Studio

```sh
pnpm build
pnpm journey studio     # serves the UI + API at http://127.0.0.1:4317
```

Or develop the UI with hot reload:

```sh
pnpm journey studio    # API on http://127.0.0.1:4317
pnpm studio            # Vite dev UI on http://localhost:5173, proxying /api to the API
```

Studio can plan from a URL, edit the step list and scenes, adjust presentation settings,
preview, record with live progress and cancellation, play the result, re-export, and save/reopen
projects. See the [Studio guide](studio.md).

## Optional AI planning (experimental)

Set an OpenAI-compatible endpoint or a named cloud provider before planning with `--planner ai`
or the AI planner in Studio. See [AI providers and API keys](ai-providers.md) for the supported
provider ids, standard API key variables, endpoints, limits and privacy rules. The provider
integration, plan validation, one repair attempt and deterministic fallback are qualified. Plan
quality with a real model is qualified only for Qwen2.5 7B on one fixture app; other models and
applications are not qualified. See [AI qualification](../engineering/ai-qualification.md).

```sh
# POSIX shell (bash/zsh, including WSL2), generic OpenAI-compatible endpoint
export JOURNEY_AI_BASE_URL=https://api.example.com/v1
export JOURNEY_AI_API_KEY=...
export JOURNEY_AI_MODEL=model-name

# Named cloud provider: standard key variable plus model
export JOURNEY_AI_PROVIDER=openai
export OPENAI_API_KEY=...
export JOURNEY_AI_MODEL=gpt-6.3-astra
```

```powershell
# Windows PowerShell
$env:JOURNEY_AI_BASE_URL = 'https://api.example.com/v1'
$env:JOURNEY_AI_API_KEY = '...'
$env:JOURNEY_AI_MODEL = 'model-name'

# Named cloud provider: standard key variable plus model
$env:JOURNEY_AI_PROVIDER = 'openai'
$env:OPENAI_API_KEY = '...'
$env:JOURNEY_AI_MODEL = 'gpt-6.3-astra'
```

A remote endpoint must use HTTPS; plaintext HTTP is allowed only for a loopback endpoint (or with
the explicit `JOURNEY_AI_ALLOW_INSECURE_HTTP=1` override). A cloud API key in your environment
does not select a provider unless `JOURNEY_AI_PROVIDER` names one. Two optional variables tune
slow models: `JOURNEY_AI_TIMEOUT_MS` (request timeout, default 30000) and
`JOURNEY_AI_MAX_TOKENS` (maximum generated tokens, default 2000).

Without these variables, Journey uses the deterministic planner and says so. AI proposals go
through the same schema validation as everything else - the model never touches the browser.
The objective and the discovered application map are sent; see
[Privacy and data handling](../product/privacy.md) for the exact contents and who receives them.

## MCP adapter

`journey mcp` serves four bounded operations (inspect, validate, plan, export) over MCP stdio,
for clients that support MCP. Journey works fully without it. See the [MCP adapter](mcp.md).

## Example project

`examples/landing-page/demo.journey.json` shows the project format. Point it at your app and run
`journey validate` first.

## Next steps

- [CLI reference](cli-reference.md) - every command and option
- [Project format](project-format.md) - schema, actions, scenes, motion
- [Studio guide](studio.md)
- [Troubleshooting](troubleshooting.md)
- [Architecture](../architecture/overview.md)
