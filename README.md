<div align="center">

<img src=".github/assets/readme-hero.png" alt="Journey - product demos that look directed" width="860" />

Journey turns real websites and web applications into cinematic, repeatable product demonstrations - intelligent planning, real browser interactions and automatic camera direction.

<sub>Deterministic planning needs no AI model; Chromium-only; Windows 11 and WSL2 qualified; experimental desktop agent is Windows-only; scripted input qualified on one Windows 11 desktop, model grounding unqualified; installs from source.</sub>

[![Version](https://img.shields.io/badge/version-v0.3.0-65D6E8?labelColor=0B0F14)](CHANGELOG.md) [![Node LTS](https://img.shields.io/badge/Node-22.13%20%7C%2024%20%7C%2026-5FA04E?logo=node.js&logoColor=white&labelColor=0B0F14)](https://nodejs.org) [![Platform](https://img.shields.io/badge/platform-Windows%2011%20%2B%20WSL2%20Linux-0078D4?labelColor=0B0F14)](docs/product/compatibility.md) [![Local-first](https://img.shields.io/badge/local--first-no%20cloud%20rendering-65D6E8?labelColor=0B0F14)](docs/product/privacy.md) [![License](https://img.shields.io/badge/license-Apache--2.0-65D6E8?labelColor=0B0F14)](LICENSE)

[Try it](#try-it) · [What it does](#what-it-does) · [Why Journey](#why-journey) · [Get started](#get-started) · [Studio](#create-with-studio) · [CLI](#automate-with-the-cli) · [How it works](#how-it-works) · [Documentation](#documentation)

</div>

<!-- Launch video: after the 15-second clip is uploaded to GitHub user-attachments, replace the next image line with this one line, pasting the URL GitHub copies for that attachment: <video src="PASTE_GITHUB_USER_ATTACHMENT_URL" controls></video> -->

![Grafana OSS analytics dashboard being demonstrated by Journey](.github/assets/grafana-highlight.gif)

<p align="center"><sub>Grafana OSS analytics highlight - manually authored steps, recorded and composed locally by Journey.</sub></p>

## Try it

Requires **Node.js 22.13+, 24 or 26** (LTS lines only; 26 recommended), **pnpm 11+**, **Chromium
via Playwright** and **FFmpeg** on `PATH`. Full setup is in [Get started](#get-started).

```sh
git clone https://github.com/AdamEddahmouni/Journey
cd Journey
pnpm install
pnpm build
pnpm --filter @journey/core exec playwright install chromium
pnpm journey generate http://localhost:3000 --yes
```

## What it does

Give Journey a URL - deployed or `localhost` - and optionally an objective like
_"show how customers customize a piece of jewelry"_. Journey inspects the running application,
plans an ordered sequence of meaningful interactions, records them in a real browser with eased
cursor movement, smooth scrolling, click emphasis and camera zoom, then exports video plus a
reusable project file.

- **Directed, not just recorded.** Journey plans the story: which sections matter, in what order,
  where the camera should look and when to slow down.
- **Real, not reconstructed.** Every frame comes from the actual browser rendering.
- **Local-first.** No account, no subscription, no cloud rendering, and nothing is uploaded to
  Journey's authors. Optional browser AI-assisted planning sends the objective and the discovered
  application map to the provider you configure - see [Privacy](docs/product/privacy.md).
- **AI is optional and experimental.** Deterministic planning works with no model at all; an
  OpenAI-compatible provider can improve the story when configured. Provider integration,
  validation, one repair attempt and deterministic fallback are qualified. Local Qwen2.5 7B is
  qualified on one fixture app only (6/6 valid plans on the landing fixture, one recorded);
  smaller 0.5B and 1.5B models did not qualify. See
  [AI qualification](docs/engineering/ai-qualification.md).
- **Safe by default.** A closed action protocol, approved origins for top-level navigation, and
  purchase or destructive actions blocked by default. The containment limits are documented in
  [SECURITY.md](SECURITY.md#containment-boundaries).

## Desktop agent (experimental)

Journey can also drive a desktop application from a natural-language instruction:

```sh
pnpm journey agent "<instruction>"
```

The agent plans and runs desktop steps - pointer, keyboard, window and wait-for actions - under a
safety policy: consequential actions ask for confirmation first, unattended runs refuse them, and
Ctrl+C stops a run. The CLI constructs a Windows adapter. Scripted input passed live
qualification on one Windows 11 desktop, but model grounding is unqualified. macOS and Linux
adapters exist in the engine but are not wired up in the CLI. See the
[desktop agent guide](docs/usage/agent.md) and the
[CLI reference](docs/usage/cli-reference.md) for `journey agent` and its options.

Live model runs require a configured OpenAI-compatible endpoint. They send the instruction,
window application names and titles, action outcomes and desktop screenshots unless `--no-frames`
is passed. `--script` runs without a model. The desktop shell sends frames with no shell toggle;
use the CLI with `--no-frames` when the screen is sensitive. See
[Privacy](docs/product/privacy.md) for details.

## Why Journey

Most tooling for product demos stops at screen recording. Journey goes further:

- **Story.** Bounded discovery of the running app, then a deterministic, goal-focused plan - or
  AI-assisted planning, or fully manual steps.
- **Direction.** Camera framing, eased cursor travel, smooth scroll, click ripples and highlights,
  intelligent zoom, dark or light stage.
- **Repeatability.** A versioned project file, re-export in MP4, WebM or GIF, and a replay path that
  recovers conservatively from delayed targets.

It is a presentation engine, not a general browser automation framework: it never executes
arbitrary JavaScript or shell commands. Browser runs use the closed browser action protocol. The
experimental desktop agent uses a separate closed, typed action set under the policy engine
([ADR 0007](docs/decisions/0007-desktop-agent-os-automation.md)).

## Get started

Requires **Node.js 22.13+, 24 or 26** (LTS lines only; 26 recommended), **pnpm 11+**, **Chromium
via Playwright** and **FFmpeg** (with `ffprobe`) on `PATH`.

```sh
git clone https://github.com/AdamEddahmouni/Journey
cd Journey
pnpm install
pnpm build
pnpm --filter @journey/core exec playwright install chromium
pnpm journey doctor
```

`journey doctor` checks Node.js, Chromium, FFmpeg, `ffprobe` and the optional AI endpoint before you
record anything.

### Record your first demonstration

```sh
# Inspect, plan and save a project
pnpm journey plan http://localhost:3000 --goal "Show the onboarding flow" -o demo.journey.json

# Review it, then record
pnpm journey validate demo.journey.json
pnpm journey preview demo.journey.json
pnpm journey record demo.journey.json --theme dark --pace normal

# Or do all of it in one shot
pnpm journey generate http://localhost:3000 --yes
```

Runs land in `artifacts/runs/<timestamp>-<name>/` with the video, the executed project, raw frames,
the interaction timeline and a manifest.

## Create with Studio

```sh
pnpm journey studio     # http://127.0.0.1:4317
```

![Journey Studio](.github/assets/studio.png)

Studio is Journey's local graphical interface - a React UI over a loopback Fastify API that never
leaves your machine. In Studio you can:

- Plan from a URL, inspect the application map, exclude targets, and edit the plan as steps or
  scenes.
- Edit, duplicate, multi-select and reorder steps; edit the timeline, motion keyframes, assertions
  and scroll behaviour.
- Add structured presentation elements - title and end cards, chapters, captions, lower thirds,
  callouts, highlights and numbered steps - with brand settings and templates.
- Switch presentation presets (16:9 at 1080p or 720p, 1:1 square, 9:16 portrait, 4:5 portrait),
  stage controls and cursor style. The output stage is independent of the browser viewport.
  Presets are not a quality guarantee: on the experimental integration candidate, only
  native 9:16 capture is qualified on named synthetic fixtures; 1:1 and 4:5 are not, and
  portrait-social output from landscape captures is not a usable social clip—see
  [Marketing claims](docs/engineering/marketing-claims.md) (C2, C3, C10).
- Undo and redo editing operations.
- Preview, record with live progress and cancel, play the result, and re-export with MP4, WebM or GIF.
- Import and export project JSON, and save or reopen projects.
- Open recorded agent sessions, project them into schemaVersion 2 desktop projects, edit them and
  re-export the saved steps from stored frames without re-running desktop actions (experimental).

Authorized browser sessions, live presentation and the MCP adapter are currently **CLI-only**:
Studio has no session sign-in, `journey present` or `journey mcp` equivalent.

## Automate with the CLI

The `journey` command is the complete interface. The most useful commands:

| Command                          | What it does                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| `journey plan <url>`             | Discover the app and plan a demonstration to a project file                                  |
| `journey record <project>`       | Record the project in a real browser and export video                                        |
| `journey generate <url>`         | Plan and record in one shot                                                                  |
| `journey preview <project>`      | Run the steps without capturing frames                                                       |
| `journey present <project>`      | Present a validated project live, step by step, under viewer control                         |
| `journey export <run>`           | Re-export a finished run as MP4, WebM or GIF, with theme and pace overrides                  |
| `journey session save/clear`     | Manage local sign-in state for authorized apps (deleting it is not sign-out)                 |
| `journey discover <url>`         | Inspect only: pages, views, sections, transitions and prerequisites                          |
| `journey validate <project>`     | Validate a project before recording                                                          |
| `journey mcp`                    | Serve the optional MCP adapter over stdio                                                    |
| `journey studio`                 | Launch Studio                                                                                |
| `journey doctor [project]`       | Check the environment and optionally validate a project                                      |
| `journey agent "<instruction>"`  | Run an experimental desktop-agent session (Windows CLI adapter; needs a model or `--script`) |
| `journey session project <file>` | Project a recorded agent session into a schemaVersion 2 desktop project                      |
| `journey compose <file>`         | Render an experimental multi-clip composition to MP4                                         |

See the [CLI reference](docs/usage/cli-reference.md) for every command and option.

## How it works

```mermaid
flowchart LR
    U[URL or localhost app] --> E[Explorer<br/>bounded discovery]
    E --> D[Director<br/>deterministic / AI / manual]
    D --> A[Actor<br/>real browser + safety]
    A --> C[Capture<br/>screencast frames + timeline]
    C --> M[Motion + compositor<br/>cursor · zoom · stage]
    M --> F[FFmpeg<br/>MP4 · WebM · GIF]
    F --> O[demo.mp4 + demo.journey.json]
```

The engine lives in `packages/core`, the versioned action and project format in
`packages/protocol`, and the interfaces in `apps/cli` (including live presentation and the MCP
adapter) and `apps/studio`. See the [architecture overview](docs/architecture/overview.md) for the
module breakdown.

## Examples

Three kinds of demonstration, three ways to make one:

- **Automatic planning** - the goal-directed tour of the Journey website below. One objective, a deterministic plan, no model.
- **Editing** - the Studio screenshot above: steps and scenes edited by hand.
- **Manually authored** - the Grafana highlight at the top, a hand-written 10-step sequence against a third-party dashboard.

![A goal-directed automatic tour of the Journey website](.github/assets/demo.gif)

<p align="center"><sub>Automatic planning: "show the product overview and how to install it" interpreted by the deterministic planner.</sub></p>

Project files:

- [`examples/fixture-demo`](examples/fixture-demo/demo.journey.json) - the fixture site, dark theme, normal pace.
- [`examples/landing-page`](examples/landing-page/demo.journey.json) and
  [`examples/form-walkthrough`](examples/form-walkthrough/demo.journey.json) - two more small projects.
- [`examples/showcases/grafana`](examples/showcases/grafana) - the independent third-party showcase:
  the Grafana OSS dashboard, data source and launch script used for the highlight above.
- [`examples/videos`](examples/videos) - recorded MP4s of the fixture landing page in dark and light themes.

The fixture videos show the whole pipeline; the Grafana showcase shows Journey applied to an
application it does not own.

## Documentation

- [Quick start](docs/usage/quick-start.md) - install, first demonstration, signed-in apps
- [Desktop agent (experimental)](docs/usage/agent.md) - Windows desktop sessions and recording
- [CLI reference](docs/usage/cli-reference.md) - every command and option
- [Project format](docs/usage/project-format.md) - schema, actions, scenes, motion
- [Studio guide](docs/usage/studio.md) · [MCP adapter](docs/usage/mcp.md) · [Public API](docs/usage/api.md)
- [Troubleshooting](docs/usage/troubleshooting.md)
- [Privacy](docs/product/privacy.md) · [Compatibility and migration](docs/product/compatibility.md)
- [Architecture](docs/architecture/overview.md) · [Decision records](docs/decisions)
- [v0.3.0 release notes](docs/release/v0.3.0.md) · [All releases](docs/README.md#releases) · [Changelog](CHANGELOG.md) · [Repository status](docs/engineering/status.md)
- [Documentation index](docs/README.md)
- [Brand guidelines](brand/brand.md)

## Compatibility and limitations

Requires **Node.js 22.13+, 24 or 26** (LTS lines only; 26 recommended) and **pnpm 11+**.
Qualified: **Windows 11 (x64)**, and **Linux (x64, WSL2 Ubuntu)** when FFmpeg is available.
macOS, ARM64 and native Linux are not qualified. Browser automation is Chromium-only via
Playwright. Journey demonstrates web applications it can reach over HTTP(S); it is not a hardened
browser sandbox, and consequential actions are blocked by heuristics, not guarantees. The
experimental desktop agent is Windows-only in the CLI, and its model grounding is unqualified.
Read [Compatibility](docs/product/compatibility.md) and the
[containment boundaries](SECURITY.md#containment-boundaries) before demonstrating against an
application that writes state.

This is **v0.3.0** on `main`. v0.2.0 and v0.3.0 are qualified milestones; neither is tagged or
published. The only git tag is `v0.1.0`, and no npm package or GitHub Release has been published
for Journey. Install from source. Unreleased desktop-agent work is on `main` after v0.3.0. The
official release still requires founder approval; see [repository status](docs/engineering/status.md)
and the [release policy](docs/engineering/release-and-maintenance.md).

## Contributing

Ideas, bug reports, documentation improvements and discussion are welcome. Code contributions
are accepted under the Apache-2.0 license; no CLA or DCO is required. See
[CONTRIBUTING.md](CONTRIBUTING.md), [GOVERNANCE.md](GOVERNANCE.md) and the
[engineering standard](docs/engineering/README.md).

## Security

Journey operates real applications, so an accidental click can have real consequences. Report
vulnerabilities privately - never in a public issue - following [SECURITY.md](SECURITY.md).

## License

Journey is © 2026 Adam Eddahmouni and licensed under the
[Apache License 2.0](LICENSE). Attribution notices are in [NOTICE](NOTICE); third-party licensing
notes are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<div align="center">
<br />
<img src="brand/journey-mark.svg" alt="" width="36" />
<br />
<sub>Built with TypeScript, Playwright and FFmpeg.</sub>
</div>
