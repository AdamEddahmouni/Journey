# Compatibility and migration

Journey is pre-1.0. Product versions follow SemVer (`0.MINOR.PATCH`), while the project format is
versioned independently by `schemaVersion`. This page states what is stable, what each upgrade
changes, and how to move a checkout or project forward.

## Support matrix

| Item                       | Supported                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js                    | LTS lines only: 22.13+, 24 or 26 (26 recommended). 22.13 is the floor because pnpm 11.9 requires it and ESLint 10 requires it on the 22 line. Odd-numbered Current lines are not supported. |
| pnpm                       | 11 or newer (`packageManager` pins 11.9.0)                                                                                                                                                  |
| Project schema             | `schemaVersion` 1                                                                                                                                                                           |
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

- **Projects.** `schemaVersion` 1 is stable. v0.1.0 projects load in v0.2.0 unchanged.
- **New fields are additive and optional.** `scene` on a step, and manifest/timeline fields such
  as `framesBytes` and `dispatchedAtMs`, do not invalidate older files.
- **Runs.** Older run directories can still be re-exported (`journey export <run>`), as long as
  `frames.json`, `timeline.json` and the frames exist.
- **The closed action protocol.** No action was added or changed in v0.2.0.
- **Agent session documents.** Desktop agent sessions are recorded as `agent.session`
  documents, not Journey projects. They have their own schema version and never enter
  `demo.journey.json`: the project schema stays at `schemaVersion` 1 while only browser steps
  exist. Desktop actions enter a project only when a session is converted into a demonstration,
  with an explicit schema version decision and a migration note.

## Applications

Journey demonstrates web applications it can reach over HTTP(S) in Chromium. Third-party
applications are qualified case by case - the list below is evidence, not a support guarantee.

| Application                                              | What was exercised                                                                                                                                                                                                       | Limit                                                                                                                                                                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Grafana OSS 13.4.0** (independent, AGPL-3.0)           | A manually authored 10-step project against a local anonymous-Viewer dashboard with TestData; re-recorded at the R32 candidate (12.33 s MP4). Setup in [`examples/showcases/grafana`](../../examples/showcases/grafana). | One dashboard, synthetic data, no account.                                                                                                                                                                         |
| **TodoMVC - jQuery example** (`tastejs/todomvc`, static) | Discovery, deterministic planning, AI-assisted planning, recording, and WebM/GIF re-export. Recorded in [application-qualification.md](../engineering/application-qualification.md).                                     | Adding a todo needs Enter, which the closed protocol does not expose, so item state could not be demonstrated.                                                                                                     |
| **MkDocs Material 9.7.7** documentation app              | Multi-page docs corpus; discovery mapped 10 pages (page limit) with 34-46 controls each; two objectives planned 2 steps and recorded a 13.2 s MP4.                                                                       | Pass with limitations: the planner stays on the opening page and types into search instead of following goal-relevant page links.                                                                                  |
| **PocketBase 0.40.6** admin interface                    | Superuser session against a disposable local instance; deterministic plan and a 20.7 s recorded MP4 (navigate, open System, type in search).                                                                             | Pass with limitations: the goal was not reached (the users collection was not opened), and several controls share one accessible name.                                                                             |
| **Vikunja 2.8.0** project management                     | Disposable local account with a seeded project and four tasks; discovery covered 3 pages (38-94 controls each), the plan targeted a task checkbox, a Labels link and Notifications.                                      | Fail for automatic execution: the plan marked a visually hidden (`sr-only`) checkbox that Chromium refuses to click, so the run failed after 73 frames with no video. The partial run and its error are preserved. |
| **Django Oscar 4.2.1** storefront and dashboard          | Seeded SQLite catalogue (82 books); a 7-step automatic plan; a manual product -> basket flow recorded as an MP4; the dashboard delete control was refused by the safety policy with the product intact.                  | Pass with limitations: the automatic plan failed when an earlier sort removed a later target from the page.                                                                                                        |

These v0.3.0 rows are evidence for the checkpoint, not a support guarantee; the exact runs,
versions and resource numbers are in the v0.3.0 checkpoint record. Synthetic fixtures are not
counted as independent applications.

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
