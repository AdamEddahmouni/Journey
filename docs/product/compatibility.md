# Compatibility and migration

Journey is pre-1.0. Product versions follow SemVer (`0.MINOR.PATCH`), while the project format is
versioned independently by `schemaVersion`. This page states what is stable, what each upgrade
changes, and how to move a checkout or project forward.

## Support matrix

| Item                       | Supported                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js                    | LTS lines only: 22.13+, 24 or 26 (26 recommended). 22.13 is the floor because pnpm 11.9 requires it and ESLint 10 requires it on the 22 line. Odd-numbered Current lines are not supported. |
| pnpm                       | 11 or newer (`packageManager` pins 11.9.0)                                                                                                                                                  |
| Project schema             | `schemaVersion` 1 (browser projects) and `schemaVersion` 2 (desktop projects from agent sessions; see ADR 0009)                                                                             |
| Browser engine             | Chromium via Playwright                                                                                                                                                                     |
| MCP protocol revision      | `2024-11-05` (stdio, tools capability)                                                                                                                                                      |
| Windows 11 (x64)           | Qualified: build, tests, CLI, Studio, recording and export. Latest full run at the Phase 1 integration: 315 passed, 11 skipped of 326                                                       |
| Linux (x64, WSL2 Ubuntu)   | Re-qualified at the Phase 1 integration (2026-12-16, FFmpeg 7.0.2 and Chromium): 316 passed, 10 skipped of 326. Without FFmpeg, video export is unavailable. Native Linux is not qualified. |
| FFmpeg                     | Required for video export, with `ffprobe` from the same distribution. Qualified with FFmpeg 9.0 (Windows) and 7.0.2 (WSL2).                                                                 |
| macOS (x64 or arm64)       | Not qualified (no environment available)                                                                                                                                                    |
| Windows arm64, Linux arm64 | Not qualified (no environment available; the x64 build is what is tested)                                                                                                                   |
| 32-bit x86                 | Not qualified (no 32-bit environment available)                                                                                                                                             |

Do not assume broader platform support than this table states. Browser automation is
Chromium-only. Node.js support is the range declared in `engines`
(`^22.13.0 || ^24.0.0 || ^26.0.0`); odd-numbered "Current" lines are not supported, and CI runs
22.13, 24 and 26. At the Phase 1 integration the suite was re-executed on 22.13.0, 22.23.5, 24.24.0
and 26.15.0 with identical results (315 passed, 11 skipped each).
Test counts grow as tests are added: the R19 Linux count is preserved as a historical result,
and a lower older count is not a failure.

## What is compatible

- **Projects.** `schemaVersion` 1 is stable for browser demonstrations. v0.1.0 projects load in v0.2.0 unchanged. An opt-in desktop project uses `schemaVersion` 2 (`kind: "desktop"`), as decided in [ADR 0009](../decisions/0009-desktop-project-schema.md); v1 readers reject it explicitly, and browser projects are never silently converted.
- **New fields are additive and optional.** `scene` on a step, and manifest/timeline fields such
  as `framesBytes` and `dispatchedAtMs`, do not invalidate older files.
- **Runs.** Older run directories can still be re-exported (`journey export <run>`), as long as
  `frames.json`, `timeline.json` and the frames exist.
- **The closed action protocol.** No action was added or changed in v0.2.0.
- **Agent session documents.** Desktop agent sessions are recorded as `agent.session`
  documents, not Journey projects. They have their own schema version. A recorded session can
  be projected explicitly into a schemaVersion 2 desktop project with
  `journey session project`; the raw `agent.session` journal still never stores frames or media.
  Studio plays and exports that project from the captured frames only and never re-executes OS
  actions; re-execution remains an `agent.task` operation under the policy engine.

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
- A reader older than a project strips fields it does not know. Re-saving with an older reader
  drops them, so edit newer projects with a matching Journey version.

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

## Reverting

The project format did not change, so a v0.1.0 checkout can read v0.2.0 projects that use only
v0.1.0 fields. A project that uses `scene` loses that field if re-saved by v0.1.0. Session files
are plain Playwright storage states and are not read by v0.1.0 commands.

## Version sources

- Product and package versions: `package.json` manifests (kept in lockstep).
- Project format: `schemaVersion` in `packages/protocol`.
- MCP: the `protocolVersion` reported by `initialize`.
