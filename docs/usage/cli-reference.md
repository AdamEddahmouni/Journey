# CLI reference

The `journey` command is the primary interface. From a repository checkout run it as
`pnpm journey <command>`; a built CLI can also be invoked as `journey` when its `bin` is linked.

```sh
node apps/cli/dist/bin.js --help
pnpm journey --version
```

Command options follow the subcommand, for example `journey plan <url> --goal "..."`. Every
command supports `-h, --help`.

`--ci` is a global option that makes an invocation safe to run unattended and machine-readable:
`journey --ci <command>` (it is also accepted after the command). See [CI mode](#ci-mode---ci).

## Global options

These flags work on the root command and after a subcommand. In option tables, `off` and `on`
show whether a flag is active by default.

| Option          | Default | Meaning                                                            |
| --------------- | ------- | ------------------------------------------------------------------ |
| `--ci`          | off     | CI mode: never prompt, emit one JSON document, classify exit codes |
| `-h, --help`    | off     | Print help for the CLI or a command                                |
| `-V, --version` | off     | Print the Journey version                                          |

## Commands at a glance

| Command                     | Purpose                                                                 |
| --------------------------- | ----------------------------------------------------------------------- |
| `init`                      | Write a minimal draft project                                           |
| `demo`                      | Record and export the bundled Signal sample (`--serve` serves it)       |
| `discover <url>`            | Inspect an application and print its map                                |
| `plan <url>`                | Generate a demonstration sequence into a project file                   |
| `validate <file>`           | Validate a project against the protocol and semantic rules              |
| `preview <file>`            | Execute a project in a visible browser without recording                |
| `record <file>`             | Execute, capture and export a demonstration                             |
| `device list`               | List mobile device presets and recommended stages                       |
| `batch <config>`            | Record several projects from a JSON batch config                        |
| `localize <project>`        | Record one project across locales with localized caption sidecars       |
| `drift [project]`           | Save a visual baseline or detect demo drift for CI                      |
| `export <run>`              | Re-compose an existing run into MP4, WebM or GIF                        |
| `share <run>`               | Export a static self-hosted player and iframe embed snippet             |
| `brand import <source>`     | Import a brand kit from a URL, JSON file or manual flags into a project |
| `verify <file>`             | Decode a finished video and verify its shape and timing                 |
| `schema`                    | Print the JSON Schema for a project format                              |
| `captions <input>`          | Export SRT or WebVTT captions from a run or composition                 |
| `completions <shell>`       | Print or write a bash, zsh or fish completion script                    |
| `compose <file>`            | Render a multi-clip composition document (experimental)                 |
| `generate <url>`            | Plan, confirm, then record in one step                                  |
| `present <file>`            | Present a project step by step in a real browser                        |
| `mcp`                       | Serve bounded Journey operations over MCP stdio                         |
| `studio`                    | Launch Studio                                                           |
| `agent <instruction>`       | Run a bounded desktop agent session (experimental)                      |
| `orchestrate <file>`        | Run terminal, browser and playback steps from an orchestration document |
| `doctor [project]`          | Diagnose dependencies and optionally validate a project                 |
| `auth save <url>`           | Sign in, complete OAuth/2FA, and save session state locally             |
| `auth status <session>`     | Inspect cookie expiry without printing session secrets                  |
| `session save <url>`        | Sign in and save authorized browser session state                       |
| `session clear <file>`      | Delete a saved session file (does not sign out the app)                 |
| `session project <session>` | Project a recorded desktop session into a v2 project/run                |

The project commands `init`, `plan`, `generate`, `validate`, `preview`, `record`, `present` and
`doctor [project]` read or write browser schema version 1 only. `session project` writes desktop
schema version 2. Studio accepts both versions. See
[Project format](project-format.md#reader-support).

## CI mode (`--ci`)

`--ci` switches one invocation to an unattended contract:

- **stdin is never read.** `generate` records without asking (as with `--yes`), `present` advances
  automatically, and the agent runs unattended, refusing consequential actions instead of asking.
  Commands that need a human - `session save`, `auth save`, and the long-running `mcp` and `studio`
  servers and `demo --serve` - are refused with exit code 2. The default `journey demo` recording
  mode supports `--ci`.
- **stdout carries exactly one JSON document** (below). Progress, notes and error messages move to
  stderr, so a pipeline can parse stdout blindly. `--json` output is folded into the document
  instead of printed separately.
- **The exit code classifies the outcome** - see [Exit codes](#exit-codes).

Help and version are not commands: they still print their text and exit 0.

### JSON document

Every command writes one document to stdout. On success:

```json
{
  "schemaVersion": 1,
  "command": "validate",
  "ok": true,
  "exitCode": 0,
  "result": {
    "valid": true,
    "issues": [],
    "project": { "name": "Demo", "target": "http://localhost:3000", "steps": 2 }
  }
}
```

On failure the same envelope has `ok: false`, an `error` and the classified `exitCode`. A command
that produced partial output (validation issues, doctor checks, a presentation outcome) includes
it under `result`:

```json
{
  "schemaVersion": 1,
  "command": "validate",
  "ok": false,
  "exitCode": 3,
  "error": { "kind": "safety", "message": "The plan is not valid: ..." },
  "result": {
    "valid": false,
    "issues": [{ "code": "consequential-action", "severity": "error", "message": "..." }],
    "project": { "name": "Demo", "target": "http://localhost:3000", "steps": 2 }
  }
}
```

| Field           | Meaning                                                                            |
| --------------- | ---------------------------------------------------------------------------------- |
| `schemaVersion` | Document format version, currently `1`                                             |
| `command`       | Command that ran (`session save` for nested commands)                              |
| `ok`            | Whether the command succeeded                                                      |
| `exitCode`      | The process exit code, repeated for consumers                                      |
| `error.kind`    | `validation`, `safety` or `runtime`                                                |
| `error.message` | The same message written to stderr                                                 |
| `error.code`    | Optional stable code when the failure carries one (for example `AMBIGUOUS_TARGET`) |
| `result`        | Command payload (below); may be partial on failure                                 |

Result payloads:

| Command           | `result`                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `init`            | `out`, `name`, `steps`                                                                                                           |
| `discover`        | The discovery result (`startUrl`, `pages`)                                                                                       |
| `plan`            | `out`, `planner`, `steps`, `notes`                                                                                               |
| `validate`        | `valid`, `issues`, `project` summary                                                                                             |
| `preview`         | `events` (count), `recoveries`, `guard` (when enabled)                                                                           |
| `record`          | `runDir`, `videoPath`, `durationMs`, `frameCount`, `output`, `recoveries`, `guard` (when enabled)                                |
| `demo`            | The `record` result plus `demo` (`fixture`, `url`, `port`)                                                                       |
| `device list`     | `presets` (built-in device presets and their viewports/stages)                                                                   |
| `batch`           | `plan`, `concurrency`, `total` with `--plan`; otherwise the full batch report; with `--watch`, the watch summary and last report |
| `auth save`       | `out`, `url` (origin only), `credentialsStored: false`                                                                           |
| `auth status`     | Session inspection report (`status`, cookie/domain/origin counts, earliest expiry, `secretsIncluded: false`)                     |
| `localize`        | Locale matrix summary (`schemaVersion`, `project`, `locales` entries)                                                            |
| `drift`           | Baseline manifest (`mode`, `baseline`, `manifest`) with `--save-baseline`; otherwise the drift report plus `report` path         |
| `export`          | `output`                                                                                                                         |
| `share`           | `outputDir`, `playerPath`, `snippetPath`, `manifestPath`, video/poster/captions paths, `embedSnippet`, `files`, `manifest`       |
| `brand import`    | `project`, `source`, `brand`, `rights`, `warnings`, `rightsReminder`                                                             |
| `verify`          | The verification report (see `verify <file>`)                                                                                    |
| `schema`          | `output` (with `--out`), `version`, `bytes`                                                                                      |
| `captions`        | `output`, `format`, `cues` (count)                                                                                               |
| `completions`     | `output` (with `--out`), `shell`, `bytes`                                                                                        |
| `compose`         | `outputPath`, `frames`, `durationMs`                                                                                             |
| `generate`        | `plan`, `run` (`null` when nothing was recorded)                                                                                 |
| `present`         | `completed`, `executed`, `total`, `stopped`, `failure`                                                                           |
| `agent`           | `session` (the `agent.session` document), `out`                                                                                  |
| `orchestrate`     | Run report: `orchestrationId`, `outcome`, `steps`, `playbacks`, `terminals`                                                      |
| `doctor`          | `ok`, `checks`                                                                                                                   |
| `session clear`   | `removed`                                                                                                                        |
| `session project` | `runDir`, `project`, `steps`, `frames`, `redaction`, `warnings`                                                                  |

Artifact paths (`out`, `runDir`, `videoPath`, `output`, the agent's `out`, `playbacks[].video` and
`removed`) are absolute paths on the machine that ran the command, so an upload step can consume
them without globbing. The roots are stable too: `record`/`generate` write under `--out` (default
`artifacts/runs`) and saved sessions under `artifacts/sessions`.

## `init`

```text
journey init [options]
```

Writes a schema-valid draft containing one `navigate` step and one 1 s `wait`.

| Option             | Default                 | Meaning            |
| ------------------ | ----------------------- | ------------------ |
| `-o, --out <file>` | `demo.journey.json`     | Output file        |
| `--url <url>`      | `http://localhost:3000` | Target application |
| `--name <name>`    | `Product demonstration` | Project name       |

## `demo`

```text
journey demo [options]
```

Records and exports the bundled Signal sample from the CLI package (`cli/demo/signal` in the npm
package) with no app server, API key or cloud account. Journey starts a temporary server on
`127.0.0.1`, points the bundled project at it, records the real browser interactions, exports an
MP4, saves the reusable project in the run directory, prints the run and video paths, and stops
the server when the run ends, fails or is cancelled. The server chooses a free port unless `--port`
is given. `/` and `/signal` redirect to `/signal/`; the sample page is at `/signal/` and its project
file is at `/signal/demo.journey.json`. The fixture stays within a 20 KiB budget.

Use `--serve` to run only the sample server, print its URL, open the browser and keep running until
Ctrl+C. In the default record mode, `--ci` is supported and writes one JSON document. The saved
project points at the loopback URL of the temporary server; the command prints the
`journey demo --serve --port <port>` command that brings the sample back on the same URL for a
later re-record.

| Option            | Default          | Meaning                                                  |
| ----------------- | ---------------- | -------------------------------------------------------- |
| `-o, --out <dir>` | `artifacts/runs` | Runs directory that receives the recorded run            |
| `--pace <pace>`   | `fast`           | `fast`, `normal` or `slow`                               |
| `--theme <theme>` | project theme    | `light` or `dark`                                        |
| `--headed`        | off              | Show the browser while recording                         |
| `--no-export`     | off              | Capture only; do not compose a video                     |
| `--port <port>`   | a free port      | Local port for the sample (0-65535; 0 picks a free port) |
| `--serve`         | off              | Serve the sample only and keep running until Ctrl+C      |
| `--no-open`       | off              | With `--serve`, do not open the browser                  |

`demo --serve --ci` is refused with exit code 2 because the serve mode is long-running.

## `discover <url>`

```text
journey discover [options] <url>
```

Runs bounded, read-only discovery and prints pages, headings, element counts (including sensitive
controls), and, when present, views and transitions. It never submits forms or follows links that
look consequential.

| Option                    | Default | Meaning                                                                |
| ------------------------- | ------- | ---------------------------------------------------------------------- |
| `--json`                  | off     | Print the raw discovery result instead of the summary                  |
| `--probe-states`          | off     | Activate up to four safe view controls per page to observe transitions |
| `--max-pages <count>`     | `10`    | Maximum pages to discover                                              |
| `--max-depth <depth>`     | `2`     | Maximum link depth to discover                                         |
| `--discovery-timeout <s>` | `60`    | Discovery budget in seconds                                            |
| `--storage-state <file>`  | none    | Authorized session state for a signed-in application                   |
| `--no-side-effects`       | off     | Block state-changing requests and stop fail-closed (see below)         |
| `--allow-request <entry>` | none    | Allow one state-changing request (repeatable; see below)               |

Discovery is bounded to 10 pages, depth 2 and 60 seconds by default; the three budget options
lower or raise those bounds for larger or smaller applications. State probing is opt-in:
without `--probe-states`, views and transitions are read from the DOM (declared), not activated.
Probing clicks only safe view controls, skips potentially destructive labels, and reloads the page
to restore its default state afterwards.

Each discovered page reports its `depth` and `parentUrl`: the page that linked it (null for the
start page). That hierarchy is what the planner uses to choose a related page. When a budget stops
discovery early (the page limit, the discovery timeout or the depth limit), the summary names the
exact limit and prints a retry hint with a larger value (for example `--max-pages 20`);
`diagnostics.limits` and `diagnostics.stopReason` in `--json` output record the bounds and the
reason.

## `plan <url>`

```text
journey plan [options] <url>
```

Discovers the application, plans a sequence and writes a complete project file.

| Option                    | Default                 | Meaning                                                                   |
| ------------------------- | ----------------------- | ------------------------------------------------------------------------- |
| `-o, --out <file>`        | `demo.journey.json`     | Output project file                                                       |
| `--name <name>`           | `Product demonstration` | Project name                                                              |
| `--goal <goal>`           | none                    | Demonstration objective, e.g. "Show the onboarding flow"                  |
| `--planner <mode>`        | `automatic`             | `automatic`, `ai` (experimental) or `manual`                              |
| `--max-steps <count>`     | `16`                    | Maximum generated steps (manual plans keep their own length)              |
| `--target-duration <s>`   | none                    | Rough demonstration length; scales how much of each page is toured        |
| `--exclude <target>`      | none                    | Serialized step target to leave out (repeatable; Studio's map makes them) |
| `--steps <file>`          | none                    | Manual mode: a project file or a JSON array of steps                      |
| `--max-pages <count>`     | `10`                    | Maximum pages to discover                                                 |
| `--max-depth <depth>`     | `2`                     | Maximum link depth to discover                                            |
| `--discovery-timeout <s>` | `60`                    | Discovery budget in seconds                                               |
| `--storage-state <file>`  | none                    | Authorized session state for a signed-in application                      |
| `--no-side-effects`       | off                     | Block state-changing requests and stop fail-closed (see below)            |
| `--allow-request <entry>` | none                    | Allow one state-changing request (repeatable; see below)                  |
| `--json`                  | off                     | Print the plan, notes and narrative diagnostics as one JSON document      |

Planning modes:

- **automatic** - deterministic, no model. The goal narrows which page sections are toured; the
  planner demonstrates tabs, forms, selects, checkboxes and radios with synthetic values, switches
  one view, walks a coherent narrative through up to three discovered pages, and paces late
  content. It has no minimum length. Candidate controls are scored on visibility, novelty, content
  value and risk, with stable tie breaks by objective clause, document position and accessible
  name. The narrative is exposed as structured scenes and scoring decisions
  (`planNarrativeDeterministic`, or `journey plan --json`). With a goal,
  `narrative.diagnostics.goals` lists each matched goal control as `satisfied-before`,
  `executed`, `excluded` or `not-planned`; executed goals name their `stepIds`, and
  `prerequisiteChains` lists the ordered prerequisite steps activated before a target.
- **ai** (experimental) - one bounded request to an OpenAI-compatible provider, validated through
  the same plan boundary, with at most one repair request and a deterministic fallback. The CLI
  prints what leaves the machine before planning. Requires `JOURNEY_AI_*` (see below). The
  integration, validation, repair and fallback are qualified. Plan quality with a real model is
  qualified only for Qwen2.5 7B on one fixture app; see
  [AI qualification](../engineering/ai-qualification.md).
- **manual** - uses the steps you supply, validates them, and needs no browser or model.

`--max-steps` only applies to generated plans. `--steps` accepts a full project (only its steps are
used) or a bare JSON array; an invalid step is reported by position. When discovery stops at the
page limit, the discovery timeout or the depth limit, the plan notes name the limit and suggest a
larger `--max-pages`, `--discovery-timeout` or `--max-depth` value. With `--json` the file is
still written; the JSON document goes to stdout and the file note to stderr.

Planning reports local `timings` in `--json` output, the CI document and `generate`: `discoveryMs`
(time spent discovering inside the call, `0` when an existing discovery is reused), `planningMs`
(planning after discovery, including an AI request) and `planTotalMs` (the whole call). Each phase
is measured separately and stays on this machine.

## `validate <file>`

```text
journey validate <file>
```

Reads browser schema version 1 projects only; a schema version 2 desktop project is rejected here
and is opened in Studio instead. Parses the project, then runs semantic validation: initial
navigation, approved origins, unique ids, ARIA roles, consequential or sensitive targets, declared
duration and redundant actions.
Errors print as `FAIL`, warnings as `WARN`. The command exits with code 2 when an error exists, or
3 when the only errors are safety refusals (see [Exit codes](#exit-codes)).

## `preview <file>`

```text
journey preview [options] <file>
```

Executes the project in a browser without capturing anything.

| Option                          | Meaning |
| ------------------------------- | ------- |
| Option                          | Default | Meaning                                              |
| ------------------------------- | ------- | ---------------------------------------------------- |
| `--headless`                    | off     | Run without a visible browser                        |
| `--allow-consequential-actions` | off     | Permit clicks the safety policy blocks by default    |
| `--storage-state <file>`        | none    | Authorized session state for a signed-in application |
| `--no-side-effects`             | off     | Block state-changing requests and stop fail-closed   |
| `--allow-request <entry>`       | none    | Allow one state-changing request (repeatable)        |

An invalid project is refused before a browser starts. With `--no-side-effects`, a blocked
request exits with code 3 (`error.kind: "safety"`); a successful preview's JSON `result` includes
the guard report.

## `record <file>`

```text
journey record [options] <file>
```

Executes the project, captures frames and the interaction timeline, and composes a video.

| Option                          | Default          | Meaning                                                                  |
| ------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| `-o, --out <dir>`               | `artifacts/runs` | Runs directory                                                           |
| `--no-export`                   | off              | Capture only; export stays on by default                                 |
| `--theme <theme>`               | project theme    | `light` or `dark`                                                        |
| `--pace <pace>`                 | `normal`         | `fast`, `normal` or `slow`                                               |
| `--headed`                      | off              | Show the browser while recording (otherwise headless)                    |
| `--allow-consequential-actions` | off              | Permit clicks the safety policy blocks by default                        |
| `--storage-state <file>`        | none             | Authorized session state for a signed-in app                             |
| `--no-side-effects`             | off              | Block state-changing requests and stop fail-closed                       |
| `--allow-request <entry>`       | none             | Allow one state-changing request (repeatable)                            |
| `--device <preset>`             | project device   | Emulate `iphone-15`, `pixel-8` or `ipad-mini` and set its portrait stage |
| `--device-frame`                | off              | Draw an optional device bezel around the recording                       |

`record` and `generate` also accept `--device <preset>` (emulate `iphone-15`, `pixel-8` or
`ipad-mini` and set its portrait stage) and `--device-frame` (draw a device bezel around the
recording; needs a device preset from the flag or from `presentation.device`).

`--device <preset>` records with the preset's viewport, device pixel ratio, mobile flag and touch
support, and sets the presentation to the preset's recommended stage (phones use 1080x1920).
The captured timeline and manifest record the actual viewport. `--device-frame` draws an optional
bezel and speaker/notch overlay on the exported video; it requires a device preset either from
`--device` or from `presentation.device` in the project. Without `--device` or `--device-frame`
the project is unchanged and records with whatever `presentation.device` (or the default
1920x1080 desktop look) specifies. See also [`device list`](#device-list) and
[project presentation settings](project-format.md#presentation-elements).

The command prints the run directory, video path, a local timing line and every target recovery it
made. A blocked request ends the run fail-closed: the manifest records `status: "failed"`, `failureStage:
"guard"` and the redacted `guard` report, and the command exits with code 3. Ctrl+C
cancels through the engine's normal path: the browser closes, the encoder stops, and the run
manifest records `cancelled` instead of leaving a half-written run.

### Replay recovery

Target resolution is conservative and bounded (5 seconds by default):

1. It prefers an exact accessible name, so a substring sibling cannot steal the action.
2. If the target is missing, it waits for a delayed application to render it.
3. If several controls match, it re-resolves by region and heading context: it accepts the
   candidate only when exactly one is in the same labeled landmark (`dialog`, `form`, `main`,
   `nav` and similar) or has the same nearest heading as the previous resolved target. This
   handles re-rendered nodes with duplicate names and records `region-context`. The remembered
   context is cleared on navigation and when a click changes the visible view (for example opens
   a dialog or switches a tab). If no unique candidate remains, the step fails with the typed
   `AmbiguousTargetError` (`code: AMBIGUOUS_TARGET`) and lists the candidates. The message starts
   with `Run stopped: ambiguous target ...`: the run is terminated and is not a resumable pause.
   In CI mode the CLI exits with code 1 and `error.kind: "runtime"` with
   `error.code: "AMBIGUOUS_TARGET"`; live presentation reports the failed step instead of guessing. Earlier releases surfaced Playwright's `strict mode violation`
   message for the same terminal failure.
4. Only then does it accept one uniquely equivalent control: same role or label, near-identical
   accessible name, using region and heading context when several controls are equivalent. An
   ambiguous match fails explicitly instead of guessing.

Every recovery is printed and stored in `run.json` under `recoveries` (`delayed`,
`equivalent-identity` or `region-context`, with the requested and recovered target). Recovery
never changes the intended identity of a step; if the application changed too much or the
candidates remain ambiguous, update the step target.

### No-side-effects mode

`--no-side-effects` blocks state-changing requests to the application's approved origins and stops
the run at the first unallowlisted request. It works on `discover`, `plan`, `preview`, `record`,
`present` and `generate`, and is off by default.

- Methods other than `GET`, `HEAD` and `OPTIONS` are blocked, including `POST`, `PUT`, `PATCH` and
  `DELETE`. Requests with resource type `ping` (such as `navigator.sendBeacon`) are blocked even when
  their method is safe.
- `--allow-request "METHOD origin/path"` allows one endpoint and is repeatable. The method is
  case-insensitive; `*` in the path matches any text. Patterns must be absolute `http(s)` URLs and
  must not contain credentials, a query string or a fragment. Validation errors do not echo the raw
  entry, so secrets cannot leak through a malformed value.
- Allowlisted requests are fetched with redirects disabled. A 307/308 redirect from an allowlisted
  request fails closed and records the redirect target as the blocked request; 301/302/303
  redirects keep ordinary browser semantics.
- A blocked request aborts before reaching the server, sets the run's abort signal and fails the run
  with `SideEffectBlockedError` (CLI exit code 3, including under `--ci`).
- Guard reports contain only method, origin and path. Query strings, request bodies and headers are
  never recorded. `preview` returns the report in `result.guard`; `record` writes it to `run.json`
  under `guard` (`policy`, `outcome`, `blockedRequests`, `allowlistedRequests`), with
  `failureStage: "guard"` on failure.
- Authenticated applications may refresh an access token with a non-safe request on load. Allow
  that endpoint explicitly when a real state change should be demonstrated.

Example:

```sh
journey preview project.journey.json --no-side-effects \
  --allow-request "POST http://127.0.0.1:8127/api/v2/user/token/refresh" \
  --allow-request "PATCH http://127.0.0.1:8127/api/v2/tasks/*"
```

This is a request heuristic in Chromium, not a sandbox. See [SECURITY.md](../../SECURITY.md) for
the limits, including allowed safe methods that can have side effects, WebSockets and state that
was already changed.

A control that is in the page but visually hidden - the sr-only checkbox pattern - is activated
through its visible label instead, and the activation is reported in the progress output. When no
visible label exists, or the control is disabled or hidden from the user, the step fails with a
hidden-control error naming the reason instead of a click timeout. Journey never forces a click on
an element the user cannot see.

## `device list`

```text
journey device list
```

Lists the built-in mobile emulation presets used by `--device` on `record` and `generate` and by
the Studio device controls.

| Preset                  | Viewport | Device pixel ratio | Recommended stage | Touch |
| ----------------------- | -------- | ------------------ | ----------------- | ----- |
| iPhone 15 (`iphone-15`) | 393x852  | 3x                 | 1080x1920         | yes   |
| Pixel 8 (`pixel-8`)     | 412x915  | 2.625x             | 1080x1920         | yes   |
| iPad mini (`ipad-mini`) | 744x1133 | 2x                 | 1080x1640         | yes   |

All presets record with a mobile viewport and touch enabled. In CI mode the result contains
`presets`, each with `id`, `label`, `viewport`, `deviceScaleFactor`, `isMobile`, `hasTouch` and
`stage`.

## `batch <config>`

```text
journey batch [options] <config>
```

Records several browser projects from one JSON batch config. A failing project does not stop the
rest; each item gets its own run directory, and the final summary counts completed, failed and
skipped projects. Ctrl+C aborts running recordings and skips items not yet started. Relative paths
in the config resolve against the config file's directory.

```json
{
  "schemaVersion": 1,
  "concurrency": 2,
  "out": "artifacts/runs",
  "projects": [
    { "id": "onboarding", "project": "projects/onboarding.journey.json" },
    { "project": "projects/checkout.journey.json", "out": "runs/checkout" }
  ]
}
```

Projects are browser v1 projects. `id` is optional (defaults to `project-1`, `project-2`, ...),
must be unique, and uses letters, digits, `-` and `_`. `out` may be set at config and item level;
item values win. The config accepts at most 100 projects.

| Option              | Default             | Meaning                                             |
| ------------------- | ------------------- | --------------------------------------------------- |
| `--concurrency <n>` | config value or `1` | Maximum parallel recordings (integer from 1 to 16)  |
| `--report <file>`   | none                | Write the JSON batch report (parents created)       |
| `--no-export`       | off                 | Capture only; do not compose videos                 |
| `--plan`            | off                 | Print the resolved plan and paths without recording |
| `--watch`           | off                 | Watch inputs and re-record after debounced changes  |
| `--debounce <ms>`   | `300`               | Watch debounce in milliseconds (50-10000)           |

Watch mode: add `--watch` to record the batch, then keep watching the config and every referenced
project file. Changes are debounced with `--debounce <ms>` (50-10000, default `300`), a batch never
overlaps itself, and at most one rerun is queued for the latest change. Changing the config reloads
it and updates the watched files; report files and output directories are ignored. Ctrl+C stops
watching cleanly and prints the final summary. `--watch` cannot be combined with `--plan`.

The report is deterministic input order, not completion order: `schemaVersion`, `createdAt`,
`finishedAt`, `elapsedMs`, `concurrency`, `total`, `completed`, `failed`, `skipped`, and
`items` (each with `index`, `id`, `projectPath`, `outputDir`, `status`,
`elapsedMs`, the recording result as `value`, and `error` when failed or skipped). The command
exits with a runtime failure (1) when any item failed or was skipped, and still writes the report
and CI result payload.

## `localize <project>`

```text
journey localize [options] <project>
```

Records one validated browser schema v1 project once per locale. Each locale gets a validated
clone of the project (the input file is never mutated) and its own run under
`<out>/<locale>/`. The Playwright browser context receives the canonical locale tag, caption
elements are replaced from the optional translation map, and every completed run receives
`captions.srt` and `captions.vtt` sidecars written from the localized project.

| Option                     | Default                          | Meaning                                                        |
| -------------------------- | -------------------------------- | -------------------------------------------------------------- |
| `--locales <list>`         | required                         | Comma-separated locale tags, for example `en,fr-FR` (up to 20) |
| `--captions <locale=file>` | none                             | Caption translation JSON for one locale (repeatable)           |
| `-o, --out <dir>`          | `artifacts/locales`              | Output directory, one subdirectory per locale                  |
| `--no-export`              | off                              | Capture only; do not compose videos                            |
| `--report <file>`          | `<out>/localization-report.json` | Write the JSON summary here                                    |
| `--json`                   | off                              | Print the summary JSON to stdout outside `--ci`                |

Locale tags accept a language plus optional script, region and variant (`fr_fr` normalizes to
`fr-FR`, `zh-hans-cn` to `zh-Hans-CN`); extensions and private-use tags are rejected. Empty,
duplicate or more than 20 locales are validation errors.

A translation file is a JSON object mapping caption element ids to localized text, up to 64 KiB,
200 entries and 200 characters per text. Non-blank strings without control characters are
required. Missing ids keep the original caption text and are reported in `missingCaptionIds`;
ids that match no caption are reported in `extraCaptionIds`; both add warnings. Example:

```json
{
  "tpl-onboarding-caption-1": "Suivez chaque étape.",
  "intro-caption": "Choisissez un filtre."
}
```

The deterministic summary has `schemaVersion` (`1`), `project` (project name) and `locales` in
input order. Each locale entry has `locale`, `status` (`completed`, `failed` or `skipped`),
`runDir`, `video`, `frames`, `captions` (`srt`, `vtt`, `cues`), `localizedCaptionIds`,
`missingCaptionIds`, `extraCaptionIds`, `warnings` and `error` when it failed. A locale failure
does not stop later locales; cancellation marks the remaining locales `skipped`. If any locale is
not `completed`, the command reports a runtime failure (exit code 1) after writing the report and
CI result payload.

## `drift [project]`

```text
journey drift [options] [project]
```

Saves a visual baseline or compares a fresh (or existing) recording against one. In baseline mode
the project is recorded with capture only and stored as a validated baseline directory; baseline
mode also accepts `--run <dir>` to save an existing run. In check mode a project is recorded and
compared with the baseline, or `--run <dir>` supplies the current run. The comparison combines
structural timeline/presentation/motion/action checks with timed frame samples, and writes a
deterministic JSON report plus three-panel diff PNGs for the most-changed sampled frames. Frame
decoding requires FFmpeg.

| Option                     | Default           | Meaning                                                                  |
| -------------------------- | ----------------- | ------------------------------------------------------------------------ |
| `--save-baseline <dir>`    | none              | Record the project (or save `--run`) into a baseline directory           |
| `--baseline <dir>`         | none              | Baseline directory to compare against                                    |
| `--run <dir>`              | none              | Use an existing run for the baseline or as the current run               |
| `--out <dir>`              | `artifacts/drift` | Report directory                                                         |
| `--threshold <mean>`       | `0.005`           | Maximum mean normalized channel difference for an unchanged sample (0-1) |
| `--max-changed-frames <n>` | `0`               | Changed sampled frames allowed before drift is detected                  |
| `--samples <n>`            | `12`              | Timed frame samples across the common duration (2-60)                    |
| `--max-images <n>`         | `5`               | Maximum diff PNGs to write (0-20)                                        |
| `--replace`                | off               | Replace an existing baseline (with `--save-baseline`)                    |
| `--json`                   | off               | Print the drift report JSON outside `--ci`                               |

`--save-baseline` and `--baseline` are mutually exclusive setup modes; one is required. Baseline
overwrite is refused unless `--replace` is given, protecting directories that were not created as
a baseline. Validation and setup errors exit with code 2.

The drift report has `schemaVersion` (`1`), `drifted`, `threshold`, `maxChangedFrames`,
`framesCompared`, `changedFrames`, `meanDifference`, `maxDifference`, `maxDifferenceAtMs`,
`issues`, `samples` (each with `index`, `tMs`, `baselineFrame`, `currentFrame`, `meanAbsDiff`,
`changedPixels`, `changed`, `diffImage`) and `images`. The CLI result adds the report file path as
`report`. A detected drift reports `ok: false` and exits with code 1 (also in `--ci`); no drift
exits 0. Timeline timing jitter within `max(500 ms, 5%)` is ignored; presentation, viewport,
motion or action changes are reported as issues. See [Recipes](recipes.md#ci-pipeline-github-actions)
for a CI baseline workflow.

## `export <run>`

```text
journey export [options] <run>
```

Re-composes a recorded run from its stored frames and timeline, without repeating browser
interactions.

| Option                 | Default      | Meaning                                                 |
| ---------------------- | ------------ | ------------------------------------------------------- |
| `--theme <theme>`      | stored theme | `light` or `dark`                                       |
| `--pace <pace>`        | `normal`     | `fast`, `normal` or `slow`                              |
| `--size <WxH>`         | stored stage | Output size override, e.g. `1280x720`                   |
| `--format <format>`    | `mp4`        | `mp4`, `webm` or `gif`                                  |
| `--fps <fps>`          | stored fps   | Output frame rate override (integer >= 1)               |
| `--quality <quality>`  | `balanced`   | `draft`, `balanced` or `high`                           |
| `--gif-palette <mode>` | `auto`       | GIF palette: `auto`, `single-pass` or `two-pass`        |
| `--no-cache`           | off          | Re-encode instead of reusing an identical cached export |
| `-o, --out <file>`     | auto-named   | Output video file                                       |

Without `-o`, the export is written inside the run directory as `export-<timestamp>.<format>`. An
output extension that conflicts with `--format` is refused. MP4 (H.264) is the primary qualified
format; WebM is VP9; GIF is bounded to 1280x720, 20 fps and 30 seconds, and its 10 ms frame delay
quantizes timing. See [Export formats](#export-formats).

`--quality` trades time for detail without changing the presentation: `draft` uses the fastest
x264 preset (crf 26) for iteration, `balanced` is the previous default (medium, crf 18) and
`high` uses the slow preset (crf 16) for the final output. For WebM the same three levels map to
VP9 crf 38/32/26 and a faster or slower `cpu-used`.

`journey export` reports local `timings` in the printout and CI document, and updates `run.json`
when the output stays inside the run directory; an external `-o` path reports only in the CLI
output: `cacheMs` (cache digest, lookup, verification and copy on a hit), `cacheHit`, `rebuildMs`
(compositor validation, frame order, layout and motion plans; replaced by the Studio step-edit
`rebuildMs` when a projected desktop project is saved), `renderMs` (canvas frame
generation: image decode, drawing and pixel read), `encodeMs` (writing raw frames to FFmpeg,
including encoder backpressure, then the final flush and close) and `exportMs` (through the video
being ready; it excludes the manifest write and callback). A two-pass GIF export sums `renderMs`
and `encodeMs` across both passes. A cache hit reports zero `rebuildMs`, `renderMs` and `encodeMs`
because no compose work happens.

Exports are content-addressed and cached per run: an identical export (same timeline, frames,
project presentation, overlays, branding and settings) copies the verified artifact instead of
encoding again, and `--no-cache` forces a fresh encode. A corrupt or missing cached artifact is a
miss, never wrong output. GIF's `--gif-palette auto` uses the one-pass filter graph for short clips
and a bounded two-pass palette when the raw frames would exceed 512 MiB; both produce identical
bytes (measured), the two-pass path just uses far less memory.

## `share <run>`

```text
journey share [options] <run>
```

Exports a completed browser schema v1 run as a static, self-hosted demo player. The output folder
contains a plain HTML player, the recorded video (or GIF), a poster frame when available,
caption sidecars when available, an iframe embed snippet and a checksum manifest. Nothing is
uploaded, no analytics or tracking is added and the player makes no external network requests;
host the folder on any static file server.

| Option            | Default          | Meaning                                          |
| ----------------- | ---------------- | ------------------------------------------------ |
| `-o, --out <dir>` | required         | Output directory for the static player           |
| `--title <title>` | the project name | Player title shown in the page and embed snippet |
| `--json`          | off              | Print the share report JSON outside `--ci`       |

The run manifest and video path are validated, including real-path containment inside the run
directory; missing or unsafe files and failed or desktop runs are refused with exit code 2.
`index.html` uses a restrictive content security policy and no scripts. Its `lang` attribute and
caption track `srclang` use the run's recorded locale (default `en`), and the iframe snippet
uses the project's stage aspect ratio (for example `9/16` for a portrait device run). `snippet.txt`
contains an iframe embed snippet with a relative player address. `share.json` (schema version 1) records
`runId`, `title`, `player`, `video`, optional `poster` and `captions`, `embedSnippet` and `files`
with relative path, byte count and SHA-256 for each copied file. The CLI result lists `outputDir`,
`playerPath`, `snippetPath`, `manifestPath`, `videoFile`, optional `posterFile` and `captionsFile`,
the embed snippet, files and manifest.

## `brand import <source>`

```text
journey brand import [options] <source>
```

Imports a brand kit into a browser schema v1 project's `presentation.brand`, which the compositor
applies to elements, title cards, captions and the persistent logo mark in Studio and CLI
exports. `<source>` can be an `http(s)` URL, a path to a JSON brand/profile/design-token file, or
the literal `manual` with override flags. The updated project is validated with `projectSchema`
and written to `--out` or back to `--project`.

| Option                   | Default        | Meaning                                                              |
| ------------------------ | -------------- | -------------------------------------------------------------------- |
| `--project <file>`       | required       | Journey project file to update                                       |
| `-o, --out <file>`       | `--project`    | Write the updated project to this file                               |
| `--name <name>`          | imported value | Override brand name                                                  |
| `--accent <hex>`         | imported value | Override accent colour (six-digit hex, for example `#38bdf8`)        |
| `--font <font>`          | imported value | Override font: `system`, `serif` or `mono`                           |
| `--logo-text <text>`     | imported value | Override logo text                                                   |
| `--logo-image <file>`    | imported value | Override logo image file (PNG, JPEG or WebP, validated and embedded) |
| `--rights-holder <text>` | none           | Name the rights holder                                               |
| `--rights-confirmed`     | off            | Confirm you have the right to use the brand mark                     |
| `--json`                 | off            | Print the import report JSON outside `--ci`                          |

URL import accepts explicit public `http(s)` URLs only (loopback, private and link-local hosts
are rejected), reads bounded HTML without executing scripts, validates every redirect hop with
the same policy and extracts safe metadata and style hints (site name/title, `theme-color`, icons
and font/colour hints). Candidate logo images must be on the page's site and are downloaded with
bounds, checked as PNG/JPEG/WebP and embedded as a data URL; SVG, off-site logo URLs and
credentials in URLs are rejected, and query strings are redacted from reports and messages. JSON import accepts Journey brand profiles, plain or wrapped
brand objects, Figma variables exports and design-token JSON shapes; it does not use the Figma
API or store a Figma token, so export the variables/tokens to JSON first. Manual import uses the
flags above with `manual` as the source.

If the import carries rights metadata without `--rights-confirmed`, or manual flags are used,
the report includes `rightsReminder`. The result contains `project`, `source`, `brand`, `rights`,
`warnings` and `rightsReminder`. Confirm you have the right to use the mark before recording or
publishing; Studio's local brand profile also stores a saved profile only when rights are
confirmed.

## `captions <input>`

```text
journey captions [options] <input>
```

Writes an SRT or WebVTT sidecar from the project's `caption` presentation elements on the final
export timeline. `<input>` is a run directory or a composition document. For a run, end-anchored
captions resolve against the exported run length (timeline plus the final hold). For a composition,
run-clip captions are mapped through trims, transitions and start offsets, then clamped to the clip
range. Card titles are not captions. The sidecar is written next to the input as `captions.<format>`
(or `<composition-name>.<format>`) unless `-o` is given.

| Option              | Default    | Meaning                                           |
| ------------------- | ---------- | ------------------------------------------------- |
| `--format <format>` | inferred   | `srt` or `vtt`; inferred from `--out`, else `srt` |
| `-o, --out <file>`  | auto-named | Output caption file                               |

An output extension that conflicts with `--format` is refused. Cues are ordered by start time and
clamped to the composition length; overlay captions that overlap stay separate cues. WebVTT cue
text escapes `&`, `<` and `>`. Empty cue lists write an empty SRT or a valid `WEBVTT` header.

## `verify <file>`

```text
journey verify [options] <file>
```

Decodes a finished export with FFmpeg and checks what the file actually contains: container and
codec, dimensions, frame rate, decoded frame count, duration, first and last frame timestamps,
frame gaps and a full decode. Expectations are optional, but the file must be a Journey video
output: MP4 with H.264, WebM with VP9 or GIF. Still images and unknown containers fail.

| Option                 | Default | Meaning                                    |
| ---------------------- | ------- | ------------------------------------------ |
| `--format <format>`    | none    | Expected container: `mp4`, `webm` or `gif` |
| `--width <pixels>`     | none    | Expected video width                       |
| `--height <pixels>`    | none    | Expected video height                      |
| `--fps <fps>`          | none    | Expected output frame rate                 |
| `--duration <seconds>` | none    | Expected media length in seconds           |
| `--frames <count>`     | none    | Expected decoded frame count               |
| `--json`               | off     | Print the verification report as JSON      |

A clean run exits 0. Any mismatch, unreadable container, decode error or frame gap is listed as
an issue, the report is still printed, and the command exits 1. A gap is a wait between decoded
frames longer than 1.5 regular frame intervals; the reported gap is the extra wait beyond one
interval. The duration check allows one frame interval plus 10 ms of rounding (GIF allows 100 ms
because frame delays are stored in centiseconds), and a missing duration fails when a duration
is expected. The last-frame check allows half a frame interval plus 5 ms. FFmpeg and FFprobe
must be on PATH.

## `schema`

```text
journey schema [options]
```

Prints a JSON Schema (draft 2020-12) for a Journey project document, generated from the same Zod
schema the readers use. `--schema-version 1` covers browser projects and `--schema-version 2` covers desktop
projects. The schema describes structure and field bounds; cross-field rules such as unique step
ids and reachable targets are checked by `journey validate`. Without `--out` the schema is
written to stdout, so `--ci` requires `--out`.

| Option                       | Default | Meaning                                      |
| ---------------------------- | ------- | -------------------------------------------- |
| `--schema-version <version>` | `1`     | Project schema version: `1` or `2`           |
| `-o, --out <file>`           | stdout  | Write the schema to a file (parents created) |

## `completions <shell>`

```text
journey completions [options] <shell>
```

Prints a completion script for `bash`, `zsh` or `fish`, generated from the current command tree so
it stays in step with available commands, subcommands and options. Scripts only contain command
names and option flags; they do not read project data or contact the network. Without `--out` the
script is written to stdout, so `--ci` requires `--out`.

| Option             | Default | Meaning                                      |
| ------------------ | ------- | -------------------------------------------- |
| `-o, --out <file>` | stdout  | Write the script to a file (parents created) |

```bash
journey completions bash --out ~/.local/share/bash-completion/completions/journey
journey completions zsh --out ~/.zsh/completions/_journey
journey completions fish --out ~/.config/fish/completions/journey.fish
```

## `compose <file>`

```text
journey compose [options] <file>
```

Experimental multi-clip composition (ADR 0006): reads a versioned composition document - ordered
run clips, trims, fades and cards - and renders it to one MP4. It is not a Journey project and is
not part of the release surface; the document format may change without a major version.

| Option             | Default           | Meaning           |
| ------------------ | ----------------- | ----------------- |
| `-o, --out <file>` | `composition.mp4` | Output video file |

A composition names its stage, theme and clips. A run clip points at an existing run directory
(relative to the working directory or absolute) and is trimmed on the source clock with half-open
ranges. A `fade` transition overlaps the previous clip's tail by its duration. Missing assets,
invalid ranges and duplicate clip ids are named errors, never a silently shorter video.

## `generate <url>`

```text
journey generate [options] <url>
```

Plans a demonstration, prints it, asks for confirmation, then records it.

| Option                          | Default                   | Meaning                                                      |
| ------------------------------- | ------------------------- | ------------------------------------------------------------ |
| `--goal <goal>`                 | none                      | Demonstration objective, e.g. "Show the onboarding flow"     |
| `--planner <mode>`              | `automatic`               | `automatic`, `ai` (experimental) or `manual`                 |
| `--max-steps <count>`           | `16`                      | Maximum generated steps (manual plans keep their own length) |
| `--target-duration <s>`         | none                      | Rough demonstration length; scales page budgets              |
| `--exclude <target>`            | none                      | Serialized step target to leave out (repeatable)             |
| `--steps <file>`                | none                      | Manual mode: a project file or a JSON array of steps         |
| `--max-pages <count>`           | `10`                      | Maximum pages to discover                                    |
| `--max-depth <depth>`           | `2`                       | Maximum link depth to discover                               |
| `--discovery-timeout <s>`       | `60`                      | Discovery budget in seconds                                  |
| `--no-side-effects`             | off                       | Block state-changing requests and stop fail-closed           |
| `--allow-request <entry>`       | none                      | Allow one state-changing request (repeatable)                |
| `--storage-state <file>`        | none                      | Authorized session state for a signed-in application         |
| `--theme <theme>`               | project theme             | `light` or `dark`                                            |
| `--pace <pace>`                 | `normal`                  | `fast`, `normal` or `slow`                                   |
| `--headed`                      | off                       | Show the browser while recording (otherwise headless)        |
| `--allow-consequential-actions` | off                       | Permit clicks the safety policy blocks by default            |
| `--name <name>`                 | `Generated demonstration` | Project name                                                 |
| `-o, --out <dir>`               | `artifacts/runs`          | Runs directory                                               |
| `--yes`                         | off                       | Record without asking for confirmation                       |
| `--device <preset>`             | project device            | Emulate a mobile device viewport and set its portrait stage  |
| `--device-frame`                | off                       | Draw an optional device bezel around the recording           |

`generate` also accepts the `--device <preset>` and `--device-frame` options described under
[`record`](#record-file), applied to the generated project before recording. It does not accept
`--json` or `--no-export`. Under `--ci` it records without asking, exactly like `--yes`.

## `present <file>`

```text
journey present [options] <file>
```

Presents a project step by step in a real browser, using the same Actor and safety policy as a
recording. Each step runs only when the viewer asks, and a step is never paused mid-action.

| Option                          | Meaning |
| ------------------------------- | ------- |
| Option                          | Default | Meaning                                            |
| ------------------------------- | ------- | -------------------------------------------------- |
| `--headless`                    | off     | Run without a visible browser                      |
| `--allow-consequential-actions` | off     | Permit clicks the safety policy blocks by default  |
| `--storage-state <file>`        | none    | Authorized session state for a signed-in app       |
| `--no-side-effects`             | off     | Block state-changing requests and stop fail-closed |
| `--allow-request <entry>`       | none    | Allow one state-changing request (repeatable)      |

On an interactive terminal the prompt is `Enter = next · p = pause · q = stop`. When stdin is not
a TTY (for example in a pipe), steps advance automatically with a short delay; under `--ci` they
advance immediately and nothing is ever asked. A failed step asks whether to continue; the
command exits with code 1 if any step failed, even when you continue.

## `mcp`

```text
journey mcp
```

Starts the optional Model Context Protocol adapter on stdio. Stdout carries the JSON-RPC protocol;
human notices go to stderr. The adapter exposes four bounded tools: `journey_inspect_project`,
`journey_validate_project`, `journey_plan` and `journey_export_run`. See [MCP adapter](mcp.md).
stdin is the request channel, so `mcp --ci` is refused with exit code 2.

## `studio`

```text
journey studio [options]
```

Starts Studio, the local web UI and API.

| Option          | Default | Meaning                 |
| --------------- | ------- | ----------------------- |
| `--port <port>` | `4317`  | Local Studio port       |
| `--no-open`     | off     | Do not open the browser |

The server binds to loopback. Ctrl+C stops it. It is long-running, so `studio --ci` is refused
with exit code 2. See [Studio guide](studio.md).

## `agent <instruction>`

```text
journey agent <instruction> [options]
```

Runs one bounded desktop agent session (experimental) and prints the journal, or writes it to a
file. Every proposed action is validated against the protocol and classified by the policy before
anything happens; consequential actions ask for confirmation, and an unattended run refuses them.
`--ci` always runs unattended: it never confirms, so consequential actions are refused. Under
`--ci`, `--json`'s document is folded into the CI envelope instead of printed separately.

| Option              | Default | Meaning                                               |
| ------------------- | ------- | ----------------------------------------------------- |
| `--max-actions <n>` | `10`    | Hard bound on dispatched actions                      |
| `--script <file>`   | -       | JSON array of proposed actions instead of a model     |
| `--fake`            | off     | Run against the in-memory fake desktop                |
| `--no-frames`       | off     | Do not capture or send screen frames to the model     |
| `--record <dir>`    | off     | Save opt-in frames and timeline into a runs directory |
| `--out <file>`      | -       | Write the `agent.session` journal                     |
| `--json`            | off     | Print the session document instead of a summary       |

Without `--script`, the session needs a model: the same `JOURNEY_AI_*` OpenAI-compatible endpoint
the planner uses. Unless `--no-frames` is passed, each proposal sends a screenshot of the desktop.
That model also locates an element in an extra screenshot when accessibility grounding cannot
resolve it; `--no-frames` disables that fallback too. A screenshot shows whatever is on screen and
leaves the machine; a click that no accessibility tree verifies needs confirmation and is denied
when unattended. `--fake --script` exercises the loop and the policy with no model and no real
desktop. See [agent session documents](../product/compatibility.md).

## `orchestrate <file>`

```text
journey orchestrate <file> [options]
```

Runs a `journey.orchestration` execution document through the core orchestration runner. Terminal
steps use the real PTY (pseudo-terminal) adapter and the terminal redactor; browser live steps use
the browser target adapter behind the Playwright Actor; playback steps play stored projects
through their normal playback path. The document is not a Journey project and holds no program
paths, environment values, secrets, project paths or media
([ADR 0011](../decisions/0011-universal-target-contract.md)).

Live progress is printed as the run proceeds: a `step <id> (<type>)` line when each step starts,
then escaped redacted output lines indented under the step with two spaces and a pipe:

```text
step cmd-secret (terminal)
  | token=***
```

With `--json`, live lines go to stderr so stdout carries only the report; under `--ci`, stdout
carries only the CI envelope.

### Terminal steps

Each terminal target names a private local profile. Pass each profile as its own JSON file with
`--profile`. A file holds `id`, `program`, `cwd`, and optionally `args`, `env`, `secretEnv`,
`home`, `temp` and `allowUnattendedCommands`. Validation is shared with the core PTY adapter and
runs before step 1: unknown fields, wrong types, launch fields that are missing or blank, invalid
environment names, invalid secret names and NUL bytes are input errors (exit code 2) that name
only the field, never a value. `secretEnv` lists local environment variable names: the adapter
reads their values at launch, passes them to the child and masks them in output. Keep profile
files local and never commit them.

The policy engine runs before every step. Under `--ci` or with a piped stdin, the run is
unattended: a `command` step runs only when it exactly matches the target's allowlist and the
profile sets `allowUnattendedCommands: true`. In an interactive terminal, consequential input
(`Enter`, `Ctrl+C` and similar keys) asks for confirmation. Child output is redacted with counts
by category and step id, never values. Human output shows control characters from child output as
escaped text; the JSON report keeps the redacted stream. `waitFor` matches literal text in the
redacted stream, and the redactor holds a trailing word until whitespace, a newline or stream end:
end wait text at a line break or add trailing whitespace.

### Browser live steps

A browser target declares `id`, `family: "browser"` and a starting `url` without credentials. Its
origin is the only origin live navigation may reach. A browser step carries `type: "browser"`, its
owner `target` and one action from the closed browser action set (`navigate`, `click`, `hover`,
`scroll`, `type`, `select`, `wait`, `focus`, `assert`) without its own id; the step id supplies it.
Navigating to another origin is rejected when the document is parsed.

The policy engine classifies every browser step before dispatch. Normal navigation, waiting,
assertions, hovering, scrolling and focusing run unattended. A click, type or select that looks
consequential needs confirmation in an interactive terminal and is refused unattended. Typing into
a sensitive field is always refused. Confirmed steps run through the Actor; wait steps use
`synchronize` and assert steps use `verifyState`. In an interactive terminal the browser opens a
visible window unless `--headless` is passed; under `--ci` or piped stdin it is headless. A real
browser is needed for live browser steps; no terminal profile is needed for them. With
`--attach <targetId>=<cdpEndpoint>`, a browser target connects through the Chrome DevTools
Protocol to a browser the user already has open instead of launching a new one: the run opens a
new guarded context and cleanup leaves that browser running. The endpoint is local input and
never enters the document or the report.

### Playback steps

A playback step references a stored project by `id` and `schemaVersion`; it never carries a path.
Map each referenced id to a local path with a repeatable `--project <id>=<path>` option. Mapping
is explicit and local: an unmapped id, a missing file, an invalid project or a schemaVersion
mismatch is an input error before step 1. Playback never creates or calls a terminal adapter.

- **schemaVersion 1 browser project.** Map the id to the browser project JSON file. Playback
  runs the project through the normal preview path (`previewProject`): the Actor executes the
  closed browser script under the normal plan validation and safety policy. Consequential actions
  are refused unless `--allow-consequential-actions` is passed. Under `--ci`, with a piped stdin
  or with `--headless`, the browser is headless; an interactive terminal opens a visible browser
  unless `--headless` is passed.
- **schemaVersion 2 desktop project.** Map the id to the desktop run directory, or to the
  `demo.journey.json` file inside it. The directory must hold `demo.journey.json`, `frames.json`
  and `timeline.json`. Playback uses captured media only: the stored frames and timeline are
  rendered to `playback.mp4` in that run directory with the normal export path (`exportRun`),
  like `journey export`. This creates or replaces that video and updates `run.json` when present,
  as `journey export` does; the stored project, frames and timeline are not changed, and recorded
  desktop actions are never re-executed. This step needs FFmpeg, and the rendered video path is in
  the report.

Played projects are listed in the report's `playbacks` array. Studio has a read-only
Orchestration documents panel and `POST /api/orchestrations/plan` for schema and static policy
review; it never reads local files, resolves profiles or projects, or runs steps. Real-PTY terminal
tests and `journey orchestrate` terminal tests pass on Linux, Windows x64 and macOS CI runners; the
manual Ctrl+C probe on Windows and macOS is still pending. See
[Compatibility and migration](../product/compatibility.md).

With `--dry-run`, the command validates the document, profiles, `--project` and `--attach` mappings
and policy decisions without playing projects, connecting to a browser, starting a terminal or
browser, creating adapters or asking for confirmation. Steps that would run stay `skipped` with a `Dry run: ...` detail; steps policy
would deny are recorded as `refused` and exit with code 3.

| Option                              | Default | Meaning                                                                                                |
| ----------------------------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| `--profile <file>`                  | -       | Private local terminal profile JSON file (repeatable)                                                  |
| `--project <id>=<path>`             | -       | Local browser project file or desktop run directory for a playback id (repeatable)                     |
| `--attach <targetId>=<cdpEndpoint>` | -       | Attach a browser target to a running Chrome DevTools Protocol endpoint (repeatable)                    |
| `--headless`                        | off     | Hide browser windows for playback and live browser steps (always headless under `--ci` or piped stdin) |
| `--allow-consequential-actions`     | off     | Allow consequential actions in browser playback projects (never affects live step policy)              |
| `--dry-run`                         | off     | Validate inputs and plan policy decisions without running any step                                     |
| `--out <file>`                      | -       | Write the JSON run report to a file (parent directories are created)                                   |
| `--json`                            | off     | Print the run report document instead of the summary                                                   |

The report carries `orchestrationId`, `outcome`, `steps` (status, bounded detail and policy
decision for live terminal and browser steps), `playbacks` and one `terminals` entry per started
target with the redacted output tail and the redaction report. A run refused only by policy denials exits with
code 3; a failed step, declined confirmation or cleanup failure exits with code 1; invalid input
exits with code 2. See [Exit codes](#exit-codes).

## `doctor [project]`

```text
journey doctor [project]
```

Checks the environment and prints `PASS` or `FAIL` for each item, with a fix hint on failure:

- Node.js LTS lines only: 22.13+, 24, or 26 (26 recommended).
- FFmpeg on `PATH`.
- `ffprobe` on `PATH`.
- Chromium for Playwright.
- The configured AI endpoint, when `JOURNEY_AI_*` is set (a malformed URL fails).
- When a project path is given, the project's schema and semantic validation.

The command exits with code 1 if any check fails.

## `auth save <url>`

```text
journey auth save <url> [options]
```

Opens a visible dedicated Chromium window, lets you complete sign-in yourself - OAuth consent,
manual 2FA or admin approval - and saves the browser session state after you press Enter. It is
refused under `--ci` with exit code 2. See [Authenticated and OAuth flows](authenticated-flows.md)
for the full OAuth, 2FA, expiry and CI workflow.

| Option             | Default                           | Meaning                            |
| ------------------ | --------------------------------- | ---------------------------------- |
| `-o, --out <file>` | `artifacts/sessions/session.json` | Session file (owner-only on POSIX) |

## `auth status <session>`

```text
journey auth status <session> [options]
```

Inspects a saved session file's expiry metadata without ever printing cookie names or values,
localStorage keys or values, or query strings. Expired or expiring-soon cookies are diagnostic
(exit 0); a missing or malformed file is a usage error (exit 2).

| Option                   | Default | Meaning                                                  |
| ------------------------ | ------- | -------------------------------------------------------- |
| `--within-hours <hours>` | `24`    | Warn when a cookie expires within this many hours        |
| `--domain <host>`        | all     | Limit cookies and origins to this host or its subdomains |
| `--json`                 | off     | Print the inspection report as JSON                      |

The session file grants access like a password. Keep it local, never commit it, and never write
its contents into a project file. Deleting it (or `session clear`) removes Journey's copy only;
sign out in the application to revoke its session.

## `session save <url>` / `session clear <file>`

```text
journey session save <url> [options]
journey session clear <file>
```

### `session save <url>`

`save` opens a dedicated browser window, lets you sign in yourself, and writes the browser
context's storage state after you press Enter. The URL must be `http` or `https`. It needs a
human, so it is refused under `--ci` with exit code 2: save the session once, then pass the file
with `--storage-state`.

| Option             | Default                           | Meaning      |
| ------------------ | --------------------------------- | ------------ |
| `-o, --out <file>` | `artifacts/sessions/session.json` | Session file |

The file is written atomically, owner-only (`0600`) on POSIX; on Windows it inherits its directory's
ACL. The file holds cookies and local storage, so treat it as a password: keep it local, never
commit it, and delete it when done. Journey never reads your personal browser profile, never writes
session state into a project, and never sends it to an AI provider. Recordings made while signed in
can contain personal data in their frames and exports - review them before sharing. See
[Demonstrating a signed-in application](quick-start.md#demonstrating-a-signed-in-application).

### `session clear <file>`

`clear` deletes the file, which revokes Journey's use of the saved state. It does not sign out the
application or invalidate the credentials the file contains: sign out there (or end the session in
its account settings) to revoke it.

## `session project <session>`

```text
journey session project <session> [options]
```

Projects a validated `agent.session` journal plus its opt-in recording into a schemaVersion 2
desktop project and a run directory. It uses executed entries only, trims long idle gaps, maps
grounding bounds to normalized focus regions and carries the redaction report. See
[ADR 0009](../decisions/0009-desktop-project-schema.md).

| Option              | Default                                        | Meaning                                                  |
| ------------------- | ---------------------------------------------- | -------------------------------------------------------- |
| `--recording <dir>` | folder of the session file                     | Recording directory produced by `journey agent --record` |
| `-o, --out <file>`  | `artifacts/projects/<session id>.journey.json` | Project file to write                                    |
| `--run-dir <dir>`   | `artifacts/runs`                               | Runs directory for the projected run                     |
| `--name <name>`     | session instruction or default                 | Project name override                                    |

The projected run can be re-exported with `journey export <run>` to MP4, WebM or GIF without
recording or dispatching desktop actions again. Studio opens the v2 project with its captured
frames and timeline only. Use `journey agent --record <dir>` to create the recording first; without
it, frames are not stored.

## Environment variables

| Variable                         | Meaning                                                       |
| -------------------------------- | ------------------------------------------------------------- |
| `JOURNEY_AI_BASE_URL`            | OpenAI-compatible base URL, e.g. `https://api.openai.com/v1`  |
| `JOURNEY_AI_API_KEY`             | Provider API key                                              |
| `JOURNEY_AI_MODEL`               | Model name, e.g. `gpt-4o-mini`                                |
| `JOURNEY_AI_ALLOW_INSECURE_HTTP` | Set to `1` to allow plaintext HTTP to a non-loopback endpoint |
| `JOURNEY_AI_TIMEOUT_MS`          | Request timeout in milliseconds (default `30000`)             |
| `JOURNEY_AI_MAX_TOKENS`          | Maximum generated tokens (default `2000`)                     |

All three of `BASE_URL`, `API_KEY` and `MODEL` must be set for AI planning. Otherwise Journey uses
the deterministic planner and says so. A local endpoint is used the same way; the CLI reports
whether the endpoint is local or remote. Remote endpoints must use HTTPS - plaintext HTTP is
accepted only for loopback (`localhost`, `127.0.0.0/8`, `::1`) unless
`JOURNEY_AI_ALLOW_INSECURE_HTTP=1` is set explicitly; with that override the request and the API
key are sent unencrypted. AI planning sends the objective and the discovered application map to
that endpoint - see [Privacy and data handling](../product/privacy.md) for the exact contents.

## Exit codes

Every command, with or without `--ci`, exits with one of:

| Code | Meaning                                                                                                                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success.                                                                                                                                             |
| `1`  | Runtime failure: the run started but the browser, engine, encoder, model or environment failed; also an unexpected error.                            |
| `2`  | Validation error: bad usage, unreadable or invalid project/steps/script file, unsupported option value, or a command that cannot run under `--ci`.   |
| `3`  | Safety refusal: the safety policy blocked the plan or action (unapproved origin, or a consequential action without `--allow-consequential-actions`). |

A plan blocked only by the safety policy is a safety refusal; a plan with any other error is a
validation error. In CI mode the same code also appears in the JSON document. Errors print a
message without a stack trace.

Ctrl+C during `record` or `export` aborts through the cancellation path: the command exits with
runtime failure code 1 and leaves a truthful manifest. A second Ctrl+C terminates the process as
usual; a process killed by a signal keeps the shell's own code (130 for SIGINT).

## Artifacts

```text
artifacts/
  runs/<timestamp>-<name>/
    demo.journey.json   the exact project that was executed
    frames/             raw screencast JPEGs
    frames.json         frame timestamps
    timeline.json       interactions, cursor targets, scrolls, dispatch times
    demo.mp4            composed export (or the requested format)
    run.json            manifest
  projects/             Studio-saved projects (<id>.journey.json)
  sessions/             saved session state (default location)
```

In CI, every artifact path is also reported in the JSON document, so an upload step does not
need to glob the timestamped directory.

`run.json` records the status (`completed`, `captured`, `failed` or `cancelled`), capture and media
duration, output size/fps/frame count, stored frame bytes, the failure stage and error when
relevant, any target recoveries, the redacted `guard` report when `--no-side-effects` was
enabled, and local `timings` when measured: `launchMs`, `captureMs`, `rebuildMs`, `renderMs`,
`encodeMs`, `cacheMs`, `cacheHit` and `exportMs`. After an export, `rebuildMs` is compositor
setup; after Studio saves edits to a projected desktop run, `rebuildMs` is that step-edit run
rebuild before artifacts are written. Recording fills `launchMs`, `captureMs` and the export phases; a
later `journey export` updates only the export phases and keeps the capture values, and only
when the output stays inside the run directory. Timings are local wall-clock measurements in
whole milliseconds; they are not a performance score and are never sent anywhere. A run recorded with `--no-export` ends as `captured`;
`completed` always means the requested video exists. A failed or cancelled export never replaces
an earlier valid video.

## Export formats

| Format | Codec | Notes                                                                          |
| ------ | ----- | ------------------------------------------------------------------------------ |
| `mp4`  | H.264 | Primary qualified format; 1920x1080 at 30 fps by default                       |
| `webm` | VP9   | Local playback and editing; verified with ffprobe and full decodes             |
| `gif`  | GIF   | Limited to 1280x720, 20 fps and 30 seconds; 10 ms frame delay quantizes timing |

All exports are silent (no audio). The stage footer carries a small "Made with Journey"
attribution; no other watermark is added. The stage is the project's
`presentation` size unless `--size` overrides it; the browser viewport is always 1920x1080 and is
scaled into the stage.
