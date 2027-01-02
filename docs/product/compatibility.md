# Compatibility and migration

Journey is pre-1.0. Product versions follow SemVer (`0.MINOR.PATCH`), while the project format is
versioned independently by `schemaVersion`. This page states what is stable, what each upgrade
changes, and how to move a checkout or project forward.

## Support matrix

| Item                       | Supported                                                                                                                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js                    | Node.js LTS lines only: 22.13+, 24, or 26 (26 recommended). 22.13 is the floor because pnpm 11.9 requires it and ESLint 10 requires it on the 22 line. Odd-numbered Current lines are not supported.                                                                      |
| pnpm                       | 11 or newer (`packageManager` pins 11.9.0)                                                                                                                                                                                                                                |
| Project schema             | `schemaVersion` 1 (browser projects) and `schemaVersion` 2 (desktop projects from agent sessions; see ADR 0009). `schemaVersion` 3 is reserved for other surface recordings ([ADR 0011](../decisions/0011-universal-target-contract.md)) and rejected by current readers. |
| Browser engine             | Chromium via Playwright                                                                                                                                                                                                                                                   |
| MCP protocol revision      | `2024-11-05` (stdio, tools capability)                                                                                                                                                                                                                                    |
| Windows 11 (x64)           | Qualified for the browser product: build, tests, CLI, Studio, recording and export. Real PTY and `journey orchestrate` terminal tests pass on Windows x64 CI; the manual Ctrl+C probe is pending on Windows 11. See the dated historical suite evidence below.            |
| Linux (x64, WSL2 Ubuntu)   | Qualified when FFmpeg is available (re-qualified at the Phase 1 integration on 2026-12-16 with FFmpeg 7.0.2 and Chromium). Without FFmpeg, video export is unavailable. Native Linux is not qualified.                                                                    |
| FFmpeg                     | Required for video export, with `ffprobe` from the same distribution. Qualified with FFmpeg 9.0 (Windows) and 7.0.2 (WSL2).                                                                                                                                               |
| macOS (x64 or arm64)       | Not qualified as a full product (no full-suite environment); terminal PTY tests pass on the `macos-latest` CI runner.                                                                                                                                                     |
| Windows arm64, Linux arm64 | Not qualified (no environment available; the x64 build is what is tested)                                                                                                                                                                                                 |
| 32-bit x86                 | Not qualified (no 32-bit environment available)                                                                                                                                                                                                                           |

Do not assume broader platform support than this table states. Browser automation is
Chromium-only. Node.js support is the range declared in `engines`
(`^22.13.0 || ^24.0.0 || ^26.0.0`); odd-numbered "Current" lines are not supported, and CI runs
22.13, 24 and 26.

Historical suite evidence (Phase 1 integration, 2026-12-16; not a current test count): the suite
recorded 315 passed and 11 skipped of 326 on Windows 11 x64, and 316 passed and 10 skipped of 326 on
Linux x64 WSL2 Ubuntu. The Phase 1 integration also ran on Node 22.13.0, 22.23.5, 24.24.0 and
26.15.0. Test counts grow as tests are added; older counts are historical results, not failures.

## What is compatible

- **Projects.** `schemaVersion` 1 is stable for browser demonstrations. v0.1.0 projects load in v0.2.0, v0.3.0 and the 0.4.0 release candidate unchanged. An opt-in desktop project uses `schemaVersion` 2 (`kind: "desktop"`), as decided in [ADR 0009](../decisions/0009-desktop-project-schema.md); v1 readers reject it explicitly, and browser projects are never silently converted. See [Project format](../usage/project-format.md#reader-support) for the full reader table:
  - Studio opens, edits, saves and imports both versions through `anyProjectSchema`; new Studio preview or record jobs accept browser v1 projects only.
  - The CLI project commands `validate`, `preview`, `record`, `present` and `doctor [project]` read browser v1 only and reject v2. `journey session project` writes v2; `journey export <run>` re-composes runs from either schema.
  - MCP `journey_inspect_project` and `journey_validate_project` read browser v1 only; `journey_export_run` re-composes an existing run.
- **New fields are additive and optional.** `scene` on a step, and manifest/timeline fields such
  as `framesBytes` and `dispatchedAtMs`, do not invalidate older files.
- **Runs.** Older run directories can still be re-exported (`journey export <run>`), as long as
  `frames.json`, `timeline.json` and the frames exist.
- **The closed browser action protocol.** No browser action was added or changed in v0.2.0 or v0.3.0. The desktop agent has a separate closed action set (`pointer`, `keys`, `window`, `waitFor`, ADR 0007): `desktopActionSchema` is the closed playback set stored in v2 desktop projects. `agentActionSchema` is the single live action union and also accepts the closed `terminal` action kind; v2 desktop projects reject terminal actions.
- **Agent session documents.** Desktop agent sessions are recorded as `agent.session`
  documents, not Journey projects. They have their own schema version. A recorded session can
  be projected explicitly into a schemaVersion 2 desktop project with
  `journey session project`; the raw `agent.session` journal still never stores frames or media.
  Studio plays and exports that project from the captured frames only and never re-executes OS
  actions; re-execution remains an `agent.task` operation under the policy engine.
- **Execution documents.** `agent.session` and `agent.task` keep their own schema versions. The
  `journey.orchestration` execution document (`kind: "orchestration"`, schemaVersion 1,
  [ADR 0011](../decisions/0011-universal-target-contract.md)) is defined in `@journey/protocol` and
  executed by the `@journey/core` orchestration runner. It is not a Journey project. The terminal
  target has a deterministic fake adapter and a real `node-pty` adapter in core. Both implement the
  core `TargetAdapter` contract with five supported operations; the other five fail closed with a
  typed `unsupported` result. The browser family has `BrowserTargetAdapter`, which wraps the
  existing Playwright Actor behind the same contract: it supports `capabilities`, `launchOrAttach`,
  `interact`, `synchronize`, `verifyState`, `reset` and `cleanup`, and fails closed with a typed
  `unsupported` result for `discover`, `observe` and `capture`. Launch opens a new blank page in a
  guarded Playwright session, or attaches through a Chrome DevTools Protocol endpoint with a new
  guarded context and page inside the running browser; reset navigates back to the binding's
  starting URL. Each contract call builds a fresh Actor on the page, so recovery context and the
  duration bound apply per call. The Actor fast path used by preview, record and presentation is
  unchanged. The desktop family is wrapped by `DesktopTargetAdapter` around their existing
  `DesktopSurface` and implements eight operations (`verifyState` and `reset` are `unsupported`).
  Unsupported host platforms report only `capabilities` and `cleanup` and fail closed for live
  operations.
  `journey orchestrate <file>` runs terminal steps through the core runner, the PTY adapter and
  the redactor using private local profile files (`--profile`). SchemaVersion 1 orchestration
  documents also accept browser targets and browser live steps: the runner classifies each step
  through the policy engine and drives the browser through `BrowserTargetAdapter`; consequential
  steps need a human confirmation and are denied unattended. Local `--attach` maps a browser target
  to a running Chrome DevTools Protocol endpoint; the run opens a guarded context and leaves the
  user's browser running. `--dry-run` validates the document, profiles, project and attach mappings
  and policy decisions without running any step. Playback steps
  resolve project ids through explicit local `--project <id>=<path>` mappings before step 1:
  schemaVersion 1 browser projects play through the normal preview path, and schemaVersion 2
  desktop projects render their stored frames and timeline through the normal export path without
  re-executing desktop actions; neither path creates or calls an adapter. Profile validation
  (types, env names, secret names and NUL bytes) is shared in core. Studio has a read-only review
  surface for orchestration documents (schema, static policy checks and risk classes); it never
  reads local files, resolves profiles or projects, or runs steps. The real-PTY terminal tests
  (`packages/core/src/terminal/pty.test.ts`) and the `journey orchestrate` tests
  (`apps/cli/src/orchestrate.test.ts`) pass on Linux CI and on the `windows-latest` and
  `macos-latest` CI runners (checked 2027-01-01; browser-step tests need Chromium and are skipped
  in the focused Windows and macOS `terminal-pty` job). Windows uses ConPTY, which adds its startup
  control sequences to the output stream, so live output differs from POSIX PTYs. The CLI's SIGINT
  handling is covered by two automated tests: an in-process test invokes the command's SIGINT
  listener, stops a running step, records a clean cleanup and removes both signal listeners, and a
  POSIX test sends a real SIGINT to the built CLI process and checks the stopped report, clean
  cleanup and that the PTY child process has exited. The `terminal-pty` job builds on the
  `macos-latest` runner first, so that test runs there and is skipped on Windows. The manual
  console Ctrl+C probe has not been run on a real Windows or macOS host, so full terminal PTY
  qualification on those hosts is still pending that probe. To run the probe on a real host: start
  `journey orchestrate` on a document with a terminal command step followed by a `waitFor` step
  that does not match, press Ctrl+C while the wait is running, confirm the report outcome is
  `stopped`, and confirm the child process is gone (`tasklist` on Windows, `ps` on macOS). Record
  the host, OS version, Node.js version and result here.

## Applications

Journey demonstrates web applications it can reach over HTTP(S) in Chromium. Third-party
applications are qualified case by case - the list below is evidence, not a support guarantee.

| Application                                              | What was exercised                                                                                                                                                                                                                                                                                                                            | Limit                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Grafana OSS 13.4.0** (independent, AGPL-3.0)           | A manually authored 10-step project against a local anonymous-Viewer dashboard with TestData; re-recorded at the R32 candidate (12.33 s MP4). Setup in [`examples/showcases/grafana`](../../examples/showcases/grafana).                                                                                                                      | One dashboard, synthetic data, no account.                                                                                                                                                                                                      |
| **TodoMVC - jQuery example** (`tastejs/todomvc`, static) | Discovery, deterministic planning, AI-assisted planning, recording, and WebM/GIF re-export. Recorded in [application-qualification.md](../engineering/application-qualification.md).                                                                                                                                                          | Adding a todo needs Enter, which the closed protocol does not expose, so item state could not be demonstrated.                                                                                                                                  |
| **MkDocs Material 9.7.7** documentation app              | Multi-page docs corpus; discovery mapped 10 pages (page limit) with 34-46 controls each; two objectives planned 2 steps and recorded a 13.2 s MP4.                                                                                                                                                                                            | Pass with limitations: the planner stays on the opening page and types into search instead of following goal-relevant page links.                                                                                                               |
| **PocketBase 0.40.6** admin interface                    | Superuser session against a disposable local instance; deterministic plan and a 20.7 s recorded MP4 (navigate, open System, type in search).                                                                                                                                                                                                  | Pass with limitations: the goal was not reached (the users collection was not opened), and several controls share one accessible name.                                                                                                          |
| **Vikunja 2.8.0** project management                     | Requalified 2026-12-24 with the #62 fix: 3-page discovery, a 4-step automatic plan including `Mark 'Archive old tasks' as done`, and a completed 5.5 s 1920x1080 MP4. The visually hidden (`sr-only`) checkbox was activated through its visible label. See [application-qualification.md](../engineering/application-qualification.md).      | Pass with limitations: one synthetic project and four tasks; hidden controls still need a usable visible label; no force-click is used. The v0.3.0 failure remains historical.                                                                  |
| **Django Oscar 4.2.1** storefront and dashboard          | Requalified 2026-12-24 with the #63 fix: a 6-step automatic public-catalogue plan (scrolls before sorting by rating, then a category page and Customer Reviews) recorded a 9.1 s 1920x1080 MP4; the hard benchmark had 8/8 executions and no grounding, ordering or safety regressions; dashboard Delete was refused with the product intact. | Pass with limitations: automatic planning against the signed-in catalogue URL chose the account profile page, so the catalogue plan is run without session state; two advisory duration-accuracy metrics were slightly lower than checkpoint 5. |

Requalified rows are dated evidence, not a support guarantee. The v0.3.0 checkpoint record keeps the
earlier Vikunja and Oscar failures as history; exact runs, logs and media checks from 2026-12-24 are
in [application-qualification.md](../engineering/application-qualification.md). Synthetic fixtures
are not counted as independent applications.

What this does not establish: broad compatibility with arbitrary applications. Canvas-heavy
editors, shadow-DOM component libraries, iframed content, multi-tab flows and authenticated
production systems have not been qualified beyond the authorized-session support. If an
application behaves unexpectedly, report it with the compatibility template.

## What may change

- CLI options may be extended between minor versions; commands are extended rather than removed
  where possible.
- Engine exports in `@journey/core` are pre-1.0 and may change signature.
- The Studio HTTP API is internal to its bundled UI and is not a compatibility promise.
- Within browser schema v1, an older reader strips fields it does not know. Re-saving with an older
  reader drops them, so edit newer v1 projects with a matching Journey version. A v1 reader rejects a
  schemaVersion 2 desktop project explicitly; edit or export v2 projects with a current checkout.

## Migrating from v0.1.0

```sh
git pull
pnpm install
pnpm build
pnpm --filter @journey/core exec playwright install chromium
pnpm journey doctor
```

No project or run migration step is required. What is new in v0.2.0:

- `journey present` for live, step-by-step presentation.
- `journey mcp` for the optional MCP adapter.
- `journey session save/clear` and `--storage-state` on discovery, planning, preview, recording,
  generation and presentation.
- `journey export --format mp4|webm|gif` and `--fps`.
- `journey discover --probe-states`.
- `journey doctor [project]` checks Chromium, `ffprobe` and the AI endpoint, and can validate a
  project.
- Optional `scene` grouping, and Studio editing improvements.

Existing scripts keep working: `export` still defaults to MP4 at the stored presentation, and
`record` still writes to `artifacts/runs`.

## Migrating from v0.2.0

`v0.3.0` was the qualified milestone, but it is not tagged and has no GitHub Release; the separate
`journey-demo@0.3.0` npm package was published on 2026-12-28 from the qualified December 28
checkout. The only tagged release is `v0.1.0`. The current source version is `0.4.0`, an untagged,
unpublished release candidate. Update a checkout with:

```sh
git pull
pnpm install
pnpm build
pnpm --filter @journey/core exec playwright install chromium
pnpm journey doctor
```

No project or run migration is required for browser demonstrations. What is new in the v0.3.0
snapshot:

- Deterministic planning decomposes multi-part objectives into ordered clauses, follows a
  narrative across pages, respects a target duration and explains its choices.
- Discovery models feature groups and dialog/menu views; Studio adds an application map,
  exclusions and grounded step insertion.
- Studio adds a scrubbable timeline, draggable and keyboard-editable motion keyframes, structured
  presentation elements (title/end cards, chapters, manual captions, lower thirds, callouts,
  highlights and numbered steps), brand settings and templates.
- Export adds `--quality draft|balanced|high`, a GIF two-pass palette and a verified per-run export
  cache. GIF remains bounded to 1280x720, 20 fps and 30 seconds.
- Browser-level Studio interaction and accessibility qualification; the closed browser action
  protocol is unchanged.

New browser project fields are optional inside schemaVersion 1. A v0.2.0 checkout can read a
v0.3.0 browser project that uses only v0.2.0 fields; keyframes and presentation elements are
dropped if a v0.2.0 reader re-saves the project. Schema version 2 desktop projects and projected
desktop runs need a current checkout.

### Changes after the v0.3.0 cut on `main`

The source version on `main` is `0.4.0`, a release candidate that is untagged and unpublished. It
adds to the v0.3.0 snapshot (see the [v0.4.0 release notes](../release/v0.4.0.md) for the full
list):

- Studio first-run, bundled Signal demo and `journey demo`; System, Light and Dark appearance;
  persisted application map and exclusions.
- Structured replay failure records with safe recovery actions, redacted failure diagnostics,
  actor target recovery, contained Studio batch exports (`/api/batches`), finished-export
  verification and SRT/WebVTT caption sidecars.
- `journey batch`, `journey captions`, `journey schema`, `journey completions` and developer
  environment preflight (`pnpm preflight`); draft 2020-12 JSON Schema export for browser v1 and
  desktop v2 projects.
- The experimental Windows desktop agent (`journey agent`, `journey session project`) and Studio
  v2 desktop projects; scripted input is qualified on one Windows 11 desktop, while model-driven
  grounding is unqualified.
- Opt-in `--no-side-effects` request blocking and allowlisting, `--ci` unattended mode,
  experimental `journey compose`, and follow-up fixes #62 and #63.

Unreleased work after the v0.4.0 cut adds the universal `TargetAdapter` contract (ADR 0011), live
and playback action split, terminal policy and redaction, the orchestration runner,
`journey orchestrate` with local browser attach and stored-project playback, and read-only Studio
review of orchestration documents. None of these changes is part of the v0.4.0 candidate, the
v0.3.0 snapshot, or any tagged or published release.

## Reverting

The browser project format did not change between v0.1.0 and v0.2.0, so a v0.1.0 checkout can read
v0.2.0 browser projects that use only v0.1.0 fields. A project that uses `scene` loses that field if
re-saved by v0.1.0. Session files are plain Playwright storage states and are not read by v0.1.0
commands. Schema version 2 desktop projects and projected desktop runs are rejected by v0.1.0 and
v0.2.0 readers; keep a matching checkout to open or export them.

## Version sources

- Product and package versions: `package.json` manifests (kept in lockstep).
- Project format: `schemaVersion` in `packages/protocol`.
- MCP: the `protocolVersion` reported by `initialize`.
