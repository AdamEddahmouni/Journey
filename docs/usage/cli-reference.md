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

| Command                     | Purpose                                                    |
| --------------------------- | ---------------------------------------------------------- |
| `init`                      | Write a minimal draft project                              |
| `demo`                      | Record the bundled Signal sample in one command            |
| `discover <url>`            | Inspect an application and print its map                   |
| `plan <url>`                | Generate a demonstration sequence into a project file      |
| `validate <file>`           | Validate a project against the protocol and semantic rules |
| `preview <file>`            | Execute a project in a visible browser without recording   |
| `record <file>`             | Execute, capture and export a demonstration                |
| `export <run>`              | Re-compose an existing run into MP4, WebM or GIF           |
| `drift <subcommand>`        | Baseline, compare, accept or roll back demo drift          |
| `compose <file>`            | Render a multi-clip composition document (experimental)    |
| `generate <url>`            | Plan, confirm, then record in one step                     |
| `present <file>`            | Present a project step by step in a real browser           |
| `mcp`                       | Serve bounded Journey operations over MCP stdio            |
| `studio`                    | Launch Studio                                              |
| `agent <instruction>`       | Run a bounded desktop agent session (experimental)         |
| `doctor [project]`          | Diagnose dependencies and optionally validate a project    |
| `session save <url>`        | Sign in and save authorized browser session state          |
| `session clear <file>`      | Delete a saved session file (does not sign out the app)    |
| `session project <session>` | Project a recorded desktop session into a v2 project/run   |

The project commands `init`, `plan`, `generate`, `validate`, `preview`, `record`, `present` and
`doctor [project]` read or write browser schema version 1 only. `session project` writes desktop
schema version 2. Studio accepts both versions. See
[Project format](project-format.md#reader-support).

## CI mode (`--ci`)

`--ci` switches one invocation to an unattended contract:

- **stdin is never read.** `generate` records without asking (as with `--yes`), `present` advances
  automatically, and the agent runs unattended, refusing consequential actions instead of asking.
  Commands that need a human - `session save`, and the long-running `mcp` and `studio` servers -
  are refused with exit code 2.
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

| Field           | Meaning                                               |
| --------------- | ----------------------------------------------------- |
| `schemaVersion` | Document format version, currently `1`                |
| `command`       | Command that ran (`session save` for nested commands) |
| `ok`            | Whether the command succeeded                         |
| `exitCode`      | The process exit code, repeated for consumers         |
| `error.kind`    | `validation`, `safety` or `runtime`                   |
| `error.message` | The same message written to stderr                    |
| `result`        | Command payload (below); may be partial on failure    |

Result payloads:

| Command           | `result`                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `init`            | `out`, `name`, `steps`                                                                                     |
| `demo`            | `runDir`, `videoPath`, `durationMs`, `frameCount`, `output`, `recoveries`, `demo` (URL, port)              |
| `discover`        | The discovery result (`startUrl`, `pages`)                                                                 |
| `plan`            | `out`, `planner`, `steps`, `notes`                                                                         |
| `validate`        | `valid`, `issues`, `project` summary                                                                       |
| `preview`         | `events` (count), `recoveries`, `guard` (when enabled)                                                     |
| `record`          | `runDir`, `videoPath`, `durationMs`, `frameCount`, `output`, `recoveries`, `guard` (when enabled)          |
| `export`          | `output`                                                                                                   |
| `compose`         | `outputPath`, `frames`, `durationMs`                                                                       |
| `generate`        | `plan`, `run` (`null` when nothing was recorded)                                                           |
| `present`         | `completed`, `executed`, `total`, `stopped`, `failure`                                                     |
| `agent`           | `session` (the `agent.session` document), `out`                                                            |
| `doctor`          | `ok`, `checks` (with `capability` and `status`), `capabilities`, `fixes` (when requested)                  |
| `drift baseline`  | `baselineDir`, `digest`, `steps`, `frames`, `masks`                                                        |
| `drift compare`   | `comparison`, `reportPath` (`null` when no `--report`)                                                     |
| `drift accept`    | `baselineDir`, `digest`, `previousDigest`, `classification`, `code`, `reviewer`, `backupDir`, `reportPath` |
| `drift rollback`  | `baselineDir`, `digest`, `replacedDigest`                                                                  |
| `session clear`   | `removed`                                                                                                  |
| `session project` | `runDir`, `project`, `steps`, `frames`, `redaction`, `warnings`                                            |

For capture and export, `--out` (and the Studio output path) must resolve inside the current
working directory, the user's home directory or the OS temp directory. Preflight rejects other
locations with a clear message before any run directory is created.

Artifact paths (`out`, `runDir`, `videoPath`, `output`, the agent's `out` and `removed`) are
absolute paths on the machine that ran the command, so an upload step can consume them without
globbing. The roots are stable too: `record`/`generate`/`demo` write under `--out` (default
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

Records the bundled Signal sample in one command: it starts a temporary loopback server for the
compact synthetic dashboard, points the eight saved steps at it, records in headless Chromium,
exports an MP4, stops the server and prints the run and video paths. It needs no existing app
server and works from the npm package or a source checkout. The fixture is bundled with the CLI
(`cli/demo/signal` in the package) and stays within a 20 KiB budget.

| Option            | Default          | Meaning                                 |
| ----------------- | ---------------- | --------------------------------------- |
| `-o, --out <dir>` | `artifacts/runs` | Runs directory                          |
| `--pace <pace>`   | `fast`           | `fast`, `normal` or `slow`              |
| `--theme <theme>` | project theme    | `light` or `dark`                       |
| `--headed`        | off              | Show the browser while recording        |
| `--no-export`     | off              | Capture only; do not compose a video    |
| `--port <port>`   | a free port      | Local port for the sample app (1-65535) |

The server binds `127.0.0.1` on an ephemeral port unless `--port` is given, so it does not
collide with a running app. It always stops when the recording finishes, fails or is cancelled
with Ctrl+C. Under `--ci` the command runs unattended and reports `runDir`, `videoPath` and
`demo` (the temporary URL and port) in the JSON result. The first run needs Chromium and FFmpeg;
`journey doctor` checks both.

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
  (`planNarrativeDeterministic`, or `journey plan --json`).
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

| Option                          | Default          | Meaning                                               |
| ------------------------------- | ---------------- | ----------------------------------------------------- |
| `-o, --out <dir>`               | `artifacts/runs` | Runs directory                                        |
| `--no-export`                   | off              | Capture only; export stays on by default              |
| `--theme <theme>`               | project theme    | `light` or `dark`                                     |
| `--pace <pace>`                 | `normal`         | `fast`, `normal` or `slow`                            |
| `--headed`                      | off              | Show the browser while recording (otherwise headless) |
| `--allow-consequential-actions` | off              | Permit clicks the safety policy blocks by default     |
| `--storage-state <file>`        | none             | Authorized session state for a signed-in app          |
| `--no-side-effects`             | off              | Block state-changing requests and stop fail-closed    |
| `--allow-request <entry>`       | none             | Allow one state-changing request (repeatable)         |

The command prints the run directory and video path, plus every target recovery it made. A blocked
request ends the run fail-closed: the manifest records `status: "failed"`, `failureStage:
"guard"` and the redacted `guard` report, and the command exits with code 3. Ctrl+C
cancels through the engine's normal path: the browser closes, the encoder stops, and the run
manifest records `cancelled` instead of leaving a half-written run.

### Replay recovery

Target resolution is conservative and bounded (5 seconds by default):

1. It prefers an exact accessible name, so a substring sibling cannot steal the action.
2. If the target is missing, it waits for a delayed application to render it.
3. Only then does it accept one uniquely equivalent control: same role, near-identical accessible
   name. An ambiguous match fails explicitly instead of guessing.

Every recovery is printed and stored in `run.json` under `recoveries` (`delayed` or
`equivalent-identity`, with the requested and recovered target). Recovery never changes the
intended identity of a step; if the application changed too much, update the step target.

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

Exports are content-addressed and cached per run: an identical export (same timeline, frames,
project presentation, overlays, branding and settings) copies the verified artifact instead of
encoding again, and `--no-cache` forces a fresh encode. A corrupt or missing cached artifact is a
miss, never wrong output. GIF's `--gif-palette auto` uses the one-pass filter graph for short clips
and a bounded two-pass palette when the raw frames would exceed 512 MiB; both produce identical
bytes (measured), the two-pass path just uses far less memory.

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

It does not accept `--json` or `--no-export`. Under `--ci` it records without asking, exactly like
`--yes`.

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

## `doctor [project]`

```text
journey doctor [project]
```

Checks the environment and prints `PASS`, `FAIL` or `SKIP` for each item, grouped by capability,
with a fix hint on failure:

- **Runtime** - Node.js LTS lines only: 22.13+, 24, or 26 (26 recommended).
- **Recording (Chromium)** - the Chromium build this Playwright version expects. A different
  cached build is reported as a version mismatch.
- **Video export (FFmpeg)** - FFmpeg and `ffprobe` on `PATH`.
- **Optional AI planner** - the configured endpoint when `JOURNEY_AI_*` is set (a malformed URL
  fails). When unset it is shown as `SKIP` and does not affect the local recorder.
- **Project** - when a project path is given, the project's schema and semantic validation.

A `Capabilities:` line summarizes each group as ready, needs attention or not configured, so an
absent optional provider never obscures a usable local recorder. The command exits with code 1
if any required check fails.

| Option    | Default | Meaning                                                               |
| --------- | ------- | --------------------------------------------------------------------- |
| `--fix`   | off     | Preview repairs for supported dependencies; changes nothing by itself |
| `--apply` | off     | With `--fix`: run the supported repairs; never elevates privileges    |

`journey doctor --fix` is a preview: it lists the automatic repair and manual recovery steps and
changes nothing. `journey doctor --fix --apply` runs only supported repairs - currently installing
the missing Playwright Chromium build with the bundled Playwright CLI as the current user (never
with `sudo`). Unsupported items (FFmpeg, Node.js, a malformed AI endpoint) are listed as manual
steps. Under `--ci`, `--fix` stays a preview unless `--apply` is also passed. `--apply` without
`--fix` is refused with exit code 2.

Before recording or exporting, Journey runs the same readiness checks (Chromium, FFmpeg/ffprobe
versions, writable output and at least 512 MB free disk) and fails with a clear message before
creating a run directory or starting an encoder.

## `drift`

Compares a candidate run with a reviewed baseline by semantic step and settled state,
classifies every difference with a stable code (`drift.pass`, `drift.cosmetic-difference`,
`drift.target-loss`, `drift.wrong-outcome`, `drift.environmental-mismatch`) and records who
accepted or rolled back a baseline. Exit code is `0` when the comparison passes, `1` when drift
is detected or a run/baseline file is unusable, and `2` for invalid options or mask syntax. See
[the drift section of the roadmap](../product/roadmap.md) for the workflow.

### `drift baseline <run>`

```text
journey drift baseline <run> [options]
```

Creates a baseline directory from a completed run (`run.json`, `demo.journey.json`,
`timeline.json`, `frames.json`, `frames/`). It refuses to overwrite an existing baseline;
replacements go through `drift accept`.

| Option                   | Default          | Meaning                                                      |
| ------------------------ | ---------------- | ------------------------------------------------------------ |
| `--out <dir>`            | `drift-baseline` | Baseline directory to create                                 |
| `--app-revision <value>` | none             | Application revision the run demonstrated                    |
| `--fonts <list>`         | none             | Comma-separated fonts used for the run                       |
| `--engine <name>`        | none             | Browser or engine identity, for example `chromium 161`       |
| `--seed <value>`         | none             | Synthetic fixture seed the run used                          |
| `--mask <spec>`          | none             | Reviewed mask `id:reason:x,y,width,height[:ratio]` (repeats) |
| `--json`                 | off              | Print the baseline result as JSON                            |

### `drift compare <run>`

```text
journey drift compare <run> [options]
```

Compares a candidate run with the baseline, masks reviewed regions before comparing pixels and
reports missing or added steps separately. `--mask` accepts `id:reason:x,y,width,height[:ratio]`
and is repeatable; the total masked area is capped at 20% of the frame.

| Option                    | Default          | Meaning                                                         |
| ------------------------- | ---------------- | --------------------------------------------------------------- |
| `--baseline <dir>`        | `drift-baseline` | Baseline directory                                              |
| `--report <dir>`          | none             | Write a local self-contained HTML report into this directory    |
| `--outcomes <file>`       | none             | Optional per-step outcome sidecar (JSON array or `{ steps }`)   |
| `--mask <spec>`           | none             | Extra reviewed mask (repeatable; see `drift baseline`)          |
| `--cosmetic <ratio>`      | `0.001`          | Changed-pixel ratio above which a step is a cosmetic difference |
| `--wrong-outcome <ratio>` | `0.2`            | Changed-pixel ratio above which a step is a wrong outcome       |
| `--json`                  | off              | Print the comparison and report path as JSON                    |

### `drift accept <run>`

```text
journey drift accept <run> [options]
```

Accepts the candidate run as the new baseline. Requires a named reviewer; the comparison against
the previous baseline is recorded in `review.json`, the previous baseline is kept under
`backup/previous` for rollback, and the HTML report (when requested) is written before the
replacement so it shows the real diff.

| Option                   | Default          | Meaning                                                  |
| ------------------------ | ---------------- | -------------------------------------------------------- |
| `--baseline <dir>`       | `drift-baseline` | Baseline directory                                       |
| `--reviewer <name>`      | required         | Reviewer accepting the baseline                          |
| `--note <text>`          | none             | Review note recorded with the acceptance                 |
| `--report <dir>`         | none             | Write the pre-acceptance diff report into this directory |
| `--app-revision <value>` | none             | Application revision the run demonstrated                |
| `--fonts <list>`         | none             | Comma-separated fonts used for the run                   |
| `--engine <name>`        | none             | Browser or engine identity                               |
| `--seed <value>`         | none             | Synthetic fixture seed the run used                      |
| `--mask <spec>`          | none             | Extra reviewed mask (repeatable; see `drift baseline`)   |
| `--json`                 | off              | Print the acceptance result as JSON                      |

### `drift rollback`

```text
journey drift rollback [options]
```

Restores the baseline preserved by the last acceptance and records the rollback in `review.json`.

| Option              | Default          | Meaning                                |
| ------------------- | ---------------- | -------------------------------------- |
| `--baseline <dir>`  | `drift-baseline` | Baseline directory                     |
| `--reviewer <name>` | none             | Reviewer recording the rollback        |
| `--note <text>`     | none             | Review note recorded with the rollback |
| `--json`            | off              | Print the rollback result as JSON      |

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
relevant, any target recoveries, and the redacted `guard` report when `--no-side-effects` was
enabled. A run recorded with `--no-export` ends as `captured`;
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
