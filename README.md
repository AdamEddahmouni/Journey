# Journey

<div align="center">

<img src=".github/assets/readme-hero.png" alt="Journey — Product demos as code" width="860" />

**Record a real browser walkthrough. Save the steps. Replay it when your app changes.**

[Website](https://adameddahmouni.github.io/Journey/) · [Compare](https://adameddahmouni.github.io/Journey/compare.html) · [Set up and run](#get-started) · [Studio](#create-with-studio) · [CLI](#automate-with-the-cli) · [Documentation](#documentation)

[![Signal dashboard switching between 7, 30 and 90 days](.github/assets/signal.gif)](site/assets/demo.mp4)

<sub>Signal · Manually authored steps · Synthetic data · Recorded in Chromium with Journey · Opening load trimmed</sub>

[Watch MP4](site/assets/demo.mp4) · [Inspect the project](site/signal/demo.journey.json) · [Open the sample app](https://adameddahmouni.github.io/Journey/signal/) · [Journey × Blood](#journey--blood)

</div>

## Why Journey

- **Record what changed.** Keep a walkthrough in your repository, rerun it against a new build and review steps that need a new target.
- **Adjust the edit.** Reuse the captured frames to change the theme or pace and export MP4, WebM or GIF locally.
- **Choose who plans.** Use default planning without a model, author steps yourself, or connect an optional experimental AI provider.

Available from [npm](https://www.npmjs.com/package/journey-demo/v/0.3.0) or from source. Browser recording uses Chromium on [tested Windows 11 and WSL2 environments](docs/product/compatibility.md).
See [milestone and release status](docs/engineering/status.md) and the [Apache 2.0 license](LICENSE).

## Get started

Source milestone [![Version](https://img.shields.io/badge/version-v0.4.0-65D6E8?labelColor=0B0F14)](docs/engineering/status.md) [![Coverage](https://github.com/AdamEddahmouni/Journey/actions/workflows/coverage.yml/badge.svg)](https://github.com/AdamEddahmouni/Journey/actions/workflows/coverage.yml)

Requires **Node.js 22.13+, 24 or 26** (26 recommended), **Chromium via Playwright** and **FFmpeg** (with `ffprobe`) on `PATH` for recording and video export.

### Install from npm

[![npm version](https://img.shields.io/badge/npm-0.3.0-65D6E8?labelColor=0B0F14)](https://www.npmjs.com/package/journey-demo/v/0.3.0)

```sh
npm install -g journey-demo@0.3.0
npx --yes playwright@1.66.1 install chromium
journey doctor
journey studio
```

Try the CLI without a global installation using `npx journey-demo@0.3.0 --help`. The npm
package includes Studio. Package installation and Studio smoke tests [passed on Windows, Linux and macOS](https://github.com/AdamEddahmouni/Journey/actions/runs/52242814507). Full recording compatibility is documented separately.

### Build from source

Requires **pnpm 11+**. The commands below use the repository checkout. With the npm installation,
replace `pnpm journey` with `journey`. The bundled Signal sample requires the checkout.

```sh
# From the root of this checkout or extracted source archive
pnpm install
pnpm build
pnpm --filter @journey/core exec playwright install chromium
pnpm journey doctor
```

`journey doctor` checks Node.js, Chromium, FFmpeg, `ffprobe` and the optional AI endpoint before you
record anything.

## Try it

After setup, serve the bundled Signal dashboard from the repository root in terminal one.

```sh
node scripts/serve-fixtures.mjs site 4173
```

In a second terminal at the same repository root, record the eight saved steps.

```sh
pnpm journey record site/signal/demo.journey.json --pace fast
```

Open the newest folder in `artifacts/runs/` and check the audience chart as the range switches from 7 to 30 to 90 days and back. Stop the server with Ctrl+C.
The recording above used the same HTML supplied directly to Chromium in an offline test harness. Its initial loading frames were trimmed.

### Record your own application

Replace the example URL below with an app you control. Use disposable data and review the proposed actions before recording.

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

Studio is Journey's local graphical interface - a React UI served by a loopback Fastify API. Optional AI planning can send data to your configured provider. In Studio you can:

- Plan from a URL, inspect the application map, exclude targets, and edit the plan as steps or
  scenes.
- Edit, duplicate, multi-select and reorder steps; edit the timeline, motion keyframes, assertions
  and scroll behaviour.
- Add structured presentation elements - title and end cards, chapters, captions, lower thirds,
  callouts, highlights and numbered steps - with brand settings and templates.
- Switch presentation presets (16:9 at 1080p or 720p, 1:1 square, 9:16 portrait, 4:5 portrait),
  mobile device presets (iPhone, Pixel, iPad mini) with an optional device frame, stage
  controls and cursor style. The output stage is independent of the application viewport.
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
| `journey demo`                   | Record and export the bundled Signal sample demonstration in one command                     |
| `journey record <project>`       | Record the project in a real browser and export video (`--device <preset>` for mobile)       |
| `journey generate <url>`         | Plan and record in one shot                                                                  |
| `journey batch <config> --watch` | Record projects in parallel, or re-record on debounced file changes                          |
| `journey auth save/status`       | Sign in with OAuth/2FA locally and check session expiry without printing secrets             |
| `journey device list`            | List mobile viewport presets for social and app-store demos                                  |
| `journey localize <project>`     | Record a locale matrix with localized caption sidecars                                       |
| `journey drift <project>`        | Save a visual baseline or fail CI when a fresh recording drifts                              |
| `journey share <run>`            | Export a static self-hosted player and iframe embed snippet (no tracking)                    |
| `journey brand import <source>`  | Import a brand kit from a URL, JSON file or manual flags into a project                      |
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
- **Execution safeguards.** A closed action protocol, approved origins for top-level navigation, and
  purchase or destructive actions blocked by default. The containment limits are documented in
  [SECURITY.md](SECURITY.md#containment-boundaries).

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

## Journey × Blood

<table>
  <tr>
    <td width="50%">
      <a href="site/assets/title.jpg"
        ><img
          src="site/assets/title.jpg"
          alt="Cream Journey lettering over bold black Blood type, separated by a cyan dotted path."
          width="400"
      /></a><br />
      <sub><strong>01 / Crossing</strong></sub>
    </td>
    <td width="50%">
      <a href="site/assets/two-engines.jpg"
        ><img
          src="site/assets/two-engines.jpg"
          alt="Tall black letters on cyan and red letters on black read Two engines. One journey."
          width="400"
      /></a><br />
      <sub><strong>02 / Two engines. One journey.</strong></sub>
    </td>
  </tr>
  <tr>
    <td>
      <a href="site/assets/orbit.jpg"
        ><img
          src="site/assets/orbit.jpg"
          alt="Cyan Journey and red Blood flank a glowing ring with a white X."
          width="400"
      /></a><br />
      <sub><strong>03 / Orbit</strong></sub>
    </td>
    <td>
      <a href="site/assets/move.jpg"
        ><img
          src="site/assets/move.jpg"
          alt="A curved cyan trail crosses a black and red field and ends at a white cursor above Journey × Blood."
          width="400"
      /></a><br />
      <sub><strong>04 / Make it move.</strong></sub>
    </td>
  </tr>
</table>

Four studies of a cursor in motion—follow the cyan dots through split type, a red orbit, and a final
leap across the page. [**Watch the 15-second campaign film in the collection**](https://adameddahmouni.github.io/Journey/collection.html) (silent MP4): saved steps light up as Journey switches between three views of the Signal dashboard.

**Blood Browser** is an experimental engine still in development ([#119](https://github.com/AdamEddahmouni/Journey/pull/119)). It isn't part of the current release, which records with Chromium.

<sub>Journey recorded Signal in Chromium using a manually written project and synthetic data. Bloodshot rendered the opening dotted arc; the step highlights, typography and closing animation were added with Canvas and FFmpeg. Campaign artwork supplied by the project owner, separate from Journey's browser recordings.</sub>

## Examples

Three kinds of demonstration, three ways to make one:

- **Automatic planning** - the goal-directed tour of an earlier Journey website below. One objective, a deterministic plan, no model.
- **Editing** - the Studio screenshot above: steps and scenes edited by hand.
- **Manually authored** - [the Grafana highlight](.github/assets/grafana-highlight.gif), a hand-written 10-step sequence against a third-party dashboard.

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

## Documentation

- [Quick start](docs/usage/quick-start.md) - install, first demonstration, signed-in apps
- [Authenticated and OAuth flows](docs/usage/authenticated-flows.md) - local sign-in, 2FA pause/resume, expiry checks and CI reuse
- [Templates gallery](docs/usage/templates.md) - the five built-in presentation templates and how to contribute one
- [Recipes](docs/usage/recipes.md) - Next.js, Rails, Django, Shopify and CI drift pipelines
- [Comparison with Loom, Screen Studio, Arcade and Storylane](https://adameddahmouni.github.io/Journey/compare.html)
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

Requires **Node.js 22.13+, 24 or 26** (26 recommended). Source builds also need **pnpm 11+**.
Qualified: **Windows 11 (x64)**, and **Linux (x64, WSL2 Ubuntu)** when FFmpeg is available.
macOS, ARM64 and native Linux are not qualified. Browser automation is Chromium-only via
Playwright. Journey demonstrates web applications it can reach over HTTP(S); it is not a hardened
browser sandbox, and consequential actions are blocked by heuristics, not guarantees. The
experimental desktop agent is Windows-only in the CLI, and its model grounding is unqualified.
Read [Compatibility](docs/product/compatibility.md) and the
[containment boundaries](SECURITY.md#containment-boundaries) before demonstrating against an
application that writes state.

The first npm distribution, [`journey-demo@0.3.0`](https://www.npmjs.com/package/journey-demo/v/0.3.0), was published on December 28, 2026 from the qualified December 28 checkout. It includes desktop-agent work added after the December 18 milestone. See the [repository status](docs/engineering/status.md) and [release policy](docs/engineering/release-and-maintenance.md) for separate npm, tag and GitHub Release records.

## Community

Questions, ideas and demos belong in [GitHub Discussions](https://github.com/AdamEddahmouni/Journey/discussions). See [SUPPORT.md](SUPPORT.md) for which category to use and when to open an issue instead. You can support Journey through [GitHub Sponsors](https://github.com/sponsors/AdamEddahmouni). See the [roadmap](docs/product/roadmap.md) and [repository status](docs/engineering/status.md) for the current direction.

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
