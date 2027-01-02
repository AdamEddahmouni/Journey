# Roadmap

Journey is pre-1.0. This page separates the current state on `main`, release history and next work.
It states direction without dates or promises.

The latest [repository status](../engineering/status.md) is generated from the workspace manifests
and [`docs/releases.json`](../releases.json). The [release and maintenance policy](../engineering/release-and-maintenance.md)
defines when a milestone becomes a tagged release.

## Current state on `main`

- **Source version:** `0.4.0`, a release candidate. It is untagged and unpublished; see the
  [release notes](../release/v0.4.0.md) and [repository status](../engineering/status.md).
- **Published package:** `journey-demo@0.3.0` on npm (2026-12-28), from the qualified December 28
  checkout; it includes desktop-agent work added after the v0.3.0 milestone.
- **Only tagged release:** `v0.1.0`.
- **Unreleased work:** the universal target contract and orchestration documents after the v0.4.0
  cut (ADR 0011).

### Browser demonstrations (v0.3.0)

- Bounded, read-only discovery of running web applications, with sections, views, feature groups,
  transitions and control prerequisites. State probing is opt-in (`discover --probe-states`).
- Deterministic, goal-focused planning with multi-part objective clauses, page value scoring,
  prerequisite ordering, multi-page narrative, duration targeting and explanations.
- Optional AI-assisted planning over an OpenAI-compatible endpoint, and fully manual step authoring.
  Provider integration, validation, repair and deterministic fallback are qualified. Plan quality
  with a real model is qualified only for Qwen2.5 7B on one fixture app.
- Real-browser execution of the closed browser action set with approved-origin navigation
  containment, consequential-action blocking, local authorized sessions and bounded target recovery.
- Studio: planning, application map and exclusions, grounded step insertion, step and group editing,
  scenes, undo/redo, scrubbable timeline, motion keyframes, structured presentation elements
  (title/end cards, chapters, manual captions, lower thirds, callouts, highlights and numbered
  steps), brand settings, templates, preview, record with progress and cancel, playback, re-export,
  and project import/export.
- Motion and output: camera direction, eased cursor travel, click feedback, dark/light stages,
  presentation presets, MP4 (H.264), WebM (VP9) and GIF export. GIF is bounded to 1280x720, 20 fps
  and 30 seconds. Export supports quality profiles, two-pass GIF palettes and a verified per-run
  cache.
- Live presentation (`journey present`), optional MCP adapter (`journey mcp`), diagnostics
  (`journey doctor`) and browser-level Studio interaction and accessibility qualification.

### v0.4.0 release candidate

The 0.4.0 candidate is untagged and unpublished. It builds on the v0.3.0 browser product with:

- Studio first-run: a start screen with the bundled Signal demo, URL recording, saved discovery
  and run resume; System, Light and Dark appearance; persisted application map and exclusions;
  rate limits for Studio routes, filesystem routes and bundled assets.
- One-command `journey demo` for bundled demo recording, with `--serve` for the bundled sample.
- Reliable recording and recovery: structured replay failure records with safe recovery actions,
  redacted failure diagnostics, actor target recovery by region and heading, a contained Studio
  batch export API (`/api/batches`), finished-export verification and SRT/WebVTT caption
  sidecars.
- Batch recording (`journey batch`), caption export (`journey captions`), JSON Schema export
  (`journey schema`), shell completions (`journey completions`) and developer environment preflight
  (`pnpm preflight`).
- Opt-in `--no-side-effects` request blocking and `--allow-request` entries on browser commands,
  unattended `--ci` mode with one JSON document on stdout and classified exit codes, and
  experimental `journey compose` for a separate multi-clip composition document (ADR 0006 is
  still proposed; there is no Studio composition surface).
- Follow-up fixes including hidden controls activated through their visible label (#62) and
  state-dependent plan targets (#63).

### Unreleased work after the v0.4.0 cut

- The universal `TargetAdapter` contract (ADR 0011) with browser, terminal and desktop families;
  terminal policy, redaction and the orchestration runner behind `journey orchestrate`, including
  local browser attach, playback of stored projects and read-only Studio review of orchestration
  documents.

### Desktop agent (experimental, Unreleased)

- A separate desktop path uses a typed action set (`pointer`, `keys`, `window`, `waitFor`) under a
  policy engine with confirmation for consequential actions. It does not drive the browser.
- The CLI constructs the Windows adapter. macOS and Linux adapters exist in the engine but are not
  wired in the CLI. The Electron shell in `apps/desktop` adds an overlay, control window, tray,
  global shortcut, record toggle, an Agent sessions panel and an embedded Studio window.
- The scripted Windows input path is qualified on one Windows 11 desktop (five tasks, policy
  allow/deny, stop controls). Real-model grounding and model-driven tasks are **not qualified**:
  both local models tested on 2026-12-24 failed the production grounding prompt and the five-task
  gate.
- M3 has live fixture evidence: `journey agent --record`, `journey session project`, MP4/WebM/GIF
  projection export, and the Electron control window's record toggle, embedded Studio Open in
  Studio, edit, save into the source run and re-export passed. The shell run used a scripted local
  endpoint, not a real model. Other Studio paths have fake-desktop and synthetic-frame evidence.
- Playback and export of a projected schemaVersion 2 desktop project use stored frames and timeline
  only; they never re-execute pointer, keyboard or window actions.
- Known limits: one screen capture path is qualified on one Windows 11 configuration; dual-display
  mixed-DPI capture and overlay monitor-follow are unqualified; Windows Graphics Capture is
  deferred. The policy is a mitigation, not a sandbox.

### Application evidence

Compatibility with third-party applications is established case by case. The
[compatibility page](compatibility.md) records the exact limits; these results are dated evidence,
not a support guarantee.

- **Grafana OSS 13.4.0:** manually authored 10-step dashboard walkthrough, synthetic data, no
  account.
- **TodoMVC (jQuery example):** discovery, planning, recording and WebM/GIF re-export; adding a todo
  needs Enter, which the browser action set does not expose.
- **MkDocs Material 9.7.7:** multi-page discovery and two recorded plans; the planner stayed on the
  opening page and typed into search instead of following goal-relevant links.
- **PocketBase 0.40.6:** deterministic plan and recording against a disposable admin instance; the
  stated goal was not reached and several controls shared one accessible name.
- **Vikunja 2.8.0:** requalified on 2026-12-24 after #62; a 3-page discovery, 4-step plan and 5.5 s
  recording, including a visually hidden checkbox activated through its visible label.
- **Django Oscar 4.2.1:** requalified on 2026-12-24 after #63; a 6-step public-catalogue plan and
  9.1 s recording, with destructive dashboard actions refused. The hard benchmark passed 8/8
  executions; the signed-in catalogue plan was not used because automatic planning chose the
  account profile page.

### Known limits

- macOS, Windows arm64, Linux arm64 and 32-bit x86 are not qualified. Linux x64 WSL2 Ubuntu is
  qualified when FFmpeg is available; native Linux is not qualified.
- Browser automation is Chromium only.
- Replay of a live site is not pixel-identical to the original recording.
- Discovery is bounded (10 pages, depth 2 and 60 seconds by default).
- Consequential-action blocking is a heuristic, not a sandbox guarantee.
- Hidden controls need a usable visible label; Journey does not force-click a control the user
  cannot see.
- Application coverage is evidence from a small set of applications, not broad compatibility.
- Real-model AI quality is limited: Qwen2.5 7B qualified on one browser fixture, and desktop model
  grounding is unqualified.

## Release history

The generated [release table](../README.md#releases) and [repository status](../engineering/status.md) are
the single source for version dates, tag state and publication state. `v0.1.0` is the only tagged
release and there are no GitHub Releases. The `journey-demo@0.3.0` npm package was published on
2026-12-28 from the qualified December 28 checkout. The source version is the untagged,
unpublished `0.4.0` release candidate; changes after its cut are in
[CHANGELOG.md](../../CHANGELOG.md) under `[Unreleased]`.

## Next work

Tracked in the issue tracker; nothing below is scheduled or promised.

- Cross-run export caching and incremental compositing.
- Multi-clip composition (#9): experimental `journey compose` exists; ADR 0006 is proposed and
  Studio has no composition surface.
- More independent application categories (#49) and continued browser hardening.
- Desktop agent program: broader OS qualification, display configurations, voice, skill packs and
  reliable model grounding. The proposed release mapping is below; implementation has progressed
  ahead of it, and no release is committed.
- Broader real-model AI qualification beyond Qwen2.5 7B on the landing fixture and the unqualified
  desktop grounding baseline.

### Proposed desktop program mapping

These version labels are proposals from the
[desktop agent master plan](../engineering/agent-master-plan.md), not commitments.

| Release | Milestone | Outcome                                                            |
| ------- | --------- | ------------------------------------------------------------------ |
| v0.4.0  | M1        | Desktop foundation: protocol, policy, loop, Windows surface, shell |
| v0.5.0  | M2        | Real-time loop and voice                                           |
| v0.6.0  | M3        | One application: Studio inside the shell, session to demo          |
| v0.7.0  | M4        | All operating systems qualified as hardware allows                 |
| v0.8.0  | M5        | Automations, skill packs, agent-native integrations                |
| v0.9.0+ | M6        | Multi-session sharing and an optional hosted tier                  |

## Possible future directions

These are ideas tracked in the issue tracker, not commitments:

- Audio narration, music and automatic captions. Manual caption overlays already exist as
  structured presentation elements.
- Additional export targets, such as an interactive HTML walkthrough.
- Platform breadth beyond the desktop program's qualified tiers (arm64, 32-bit, native Linux
  capture details).
- Richer discovery and planning for more application shapes, as qualification evidence allows.

The v0.1.0 MVP scope and its original post-release list are in the
[MVP specification](mvp-spec.md), kept as a historical contract.
