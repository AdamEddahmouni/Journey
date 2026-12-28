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
| `discover <url>`            | Inspect an application and print its map                   |
| `batch <spec>`              | Export stored runs from a declarative batch specification  |
| `plan <url>`                | Generate a demonstration sequence into a project file      |
| `diagnose <project>`        | Presentation geometry, pacing and framing diagnostics      |
| `assess <project>`          | Read-only scene freshness and regeneration scope report    |
| `regenerate <plan>`         | Execute an approved plan: recapture changed scenes only    |
| `validate <file>`           | Validate a project against the protocol and semantic rules |
| `preview <file>`            | Execute a project in a visible browser without recording   |
| `record <file>`             | Execute, capture and export a demonstration                |
| `export <run>`              | Re-compose an existing run into MP4, WebM or GIF           |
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

The project commands `init`, `plan`, `assess`, `generate`, `validate`, `preview`, `record`,
`present` and `doctor [project]` read or write browser schema version 1 only. `session project` writes desktop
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

| Command           | `result`                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| `init`            | `out`, `name`, `steps`                                                                              |
| `discover`        | The discovery result (`startUrl`, `pages`)                                                          |
| `batch`           | The batch manifest (`status`, output counts, per-job and per-output results)                        |
| `plan`            | `out`, `planner`, `steps`, `notes`                                                                  |
| `diagnose`        | Versioned presentation diagnostics report with summary, findings, evidence and not-evaluated checks |
| `assess`          | Read-only scene freshness report (provenance, application, dependencies, scenes, summary)           |
| `regenerate`      | `planDigest`, `outputRunDir`, `outputPath`, reused/recaptured scenes, timeline and validation facts |
| `validate`        | `valid`, `issues`, `project` summary                                                                |
| `preview`         | `events` (count), `recoveries`, `guard` (when enabled)                                              |
| `record`          | `runDir`, `videoPath`, `durationMs`, `frameCount`, `output`, `recoveries`, `guard` (when enabled)   |
| `export`          | `output`, `compose` (frame counts, reuse, timings, workers; absent on a cache hit)                  |
| `compose`         | `outputPath`, `frames`, `durationMs`                                                                |
| `generate`        | `plan`, `run` (`null` when nothing was recorded)                                                    |
| `present`         | `completed`, `executed`, `total`, `stopped`, `failure`                                              |
| `agent`           | `session` (the `agent.session` document), `out`                                                     |
| `doctor`          | `ok`, `checks`                                                                                      |
| `session clear`   | `removed`                                                                                           |
| `session project` | `runDir`, `project`, `steps`, `frames`, `redaction`, `warnings`                                     |

Artifact paths (`out`, `runDir`, `videoPath`, `output`, the agent's `out` and `removed`) are
absolute paths on the machine that ran the command, so an upload step can consume them without
globbing. The roots are stable too: `record`/`generate` write under `--out` (default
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

## `discover <url>`

```text
journey discover [options] <url>
```

Runs bounded, read-only discovery and prints pages, headings, element counts (including sensitive
controls), and, when present, views and transitions. It never submits forms or follows links that
look consequential.

| Option                     | Default                 | Meaning                                                                |
| -------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `--json`                   | off                     | Print the raw discovery result instead of the summary                  |
| `--goal <goal>`            | none                    | Application objective; orders discovery toward relevant pages          |
| `--probe-states`           | off                     | Activate up to four safe view controls per page to observe transitions |
| `--max-pages <count>`      | `10`                    | Maximum pages to discover                                              |
| `--max-depth <depth>`      | `2`                     | Maximum link depth to discover                                         |
| `--discovery-timeout <s>`  | `60`                    | Discovery budget in seconds                                            |
| `--concurrency <count>`    | `1`                     | Parallel read-only pages to read at once (1-4; see below)              |
| `--navigation-timeout <s>` | `15`                    | Per-page navigation timeout in seconds                                 |
| `--storage-state <file>`   | none                    | Authorized session state for a signed-in application                   |
| `--discovery-cache <dir>`  | none                    | Reuse fresh discovered page maps from this local directory             |
| `--refresh-discovery`      | off                     | Ignore cached pages for this run (fresh pages are still cached)        |
| `--clear-discovery-cache`  | off                     | Delete the `--discovery-cache` directory before this run               |
| `--no-side-effects`        | off                     | Block state-changing requests and stop fail-closed (see below)         |
| `--allow-request <entry>`  | none                    | Allow one state-changing request (repeatable; see below)               |
| `--engine <engine>`        | `chromium`              | Browser engine (experimental, ADR 0011)                                |
| `--blood-cdp-url <url>`    | `http://127.0.0.1:9222` | Blood Browser CDP discovery URL                                        |

Discovery is bounded to 10 pages, depth 2 and 60 seconds by default; the three budget options
lower or raise those bounds for larger or smaller applications. State probing is opt-in:
without `--probe-states`, views and transitions are read from the DOM (declared), not activated.
Probing clicks only safe view controls, skips potentially destructive labels, and reloads the page
to restore its default state afterwards. `--concurrency` runs passive reads of cache
misses in 1-4 isolated browser contexts inside one guarded browser and commits results in
frontier order; `--storage-state`, `--probe-states`, a headed browser, a non-Chromium engine or a
worker startup failure fall back to the sequential path, and cache v4 entries stay readable and
writable. `--navigation-timeout` bounds each page on its own clock (a failed or slow page only
skips that page). See the parallel discovery section in
[Project Velocity benchmarks](../engineering/project-velocity-benchmarks.md) for methodology and
limits.

`--goal` makes discovery objective-aware without changing its safety bounds: safe frontier links
are ranked by transparent term matches in link labels and URL paths, so the page budget is spent
on relevant pages first. The result reports objective coverage (matched and missing terms) and
content fingerprints of visited pages; duplicate-content pages are grouped. Discovery never
parallelizes state-changing actions.

Each discovered page reports its `depth` and `parentUrl`: the page that linked it (null for the
start page). That hierarchy is what the planner uses to choose a related page.

## `plan <url>`

```text
journey plan [options] <url>
```

Discovers the application, plans a sequence and writes a complete project file.

| Option                     | Default                 | Meaning                                                                                      |
| -------------------------- | ----------------------- | -------------------------------------------------------------------------------------------- |
| `-o, --out <file>`         | `demo.journey.json`     | Output project file                                                                          |
| `--name <name>`            | `Product demonstration` | Project name                                                                                 |
| `--goal <goal>`            | none                    | Demonstration objective, e.g. "Show the onboarding flow"                                     |
| `--objective-profile <id>` | none                    | Versioned objective profile (see [Objective profiles](../engineering/objective-profiles.md)) |
| `--planner <mode>`         | `automatic`             | `automatic`, `ai` (experimental) or `manual`                                                 |
| `--max-steps <count>`      | `16`                    | Maximum generated steps (manual plans keep their own length)                                 |
| `--target-duration <s>`    | none                    | Rough demonstration length; scales how much of each page is toured                           |
| `--exclude <target>`       | none                    | Serialized step target to leave out (repeatable; Studio's map makes them)                    |
| `--steps <file>`           | none                    | Manual mode: a project file or a JSON array of steps                                         |
| `--max-pages <count>`      | `10`                    | Maximum pages to discover                                                                    |
| `--max-depth <depth>`      | `2`                     | Maximum link depth to discover                                                               |
| `--discovery-timeout <s>`  | `60`                    | Discovery budget in seconds                                                                  |
| `--storage-state <file>`   | none                    | Authorized session state for a signed-in application                                         |
| `--discovery-cache <dir>`  | none                    | Reuse fresh discovered page maps from this local directory                                   |
| `--refresh-discovery`      | off                     | Ignore cached pages for this run (fresh pages are still cached)                              |
| `--clear-discovery-cache`  | off                     | Delete the `--discovery-cache` directory before this run                                     |
| `--no-side-effects`        | off                     | Block state-changing requests and stop fail-closed (see below)                               |
| `--allow-request <entry>`  | none                    | Allow one state-changing request (repeatable; see below)                                     |
| `--engine <engine>`        | `chromium`              | Browser engine (experimental, ADR 0011)                                                      |
| `--blood-cdp-url <url>`    | `http://127.0.0.1:9222` | Blood Browser CDP discovery URL                                                              |
| `--json`                   | off                     | Print the plan, notes and narrative diagnostics as one JSON document                         |

Planning modes:

- **automatic** - deterministic, no model. The goal narrows which page sections are toured; the
  planner demonstrates tabs, forms, selects, checkboxes and radios with synthetic values, switches
  one view, walks a coherent narrative through up to three discovered pages, and paces late
  content. It has no minimum length. The narrative is exposed as structured scenes and scoring
  decisions (`planNarrativeDeterministic`, or `journey plan --json`). Automatic planning also
  builds the versioned workflow graph from discovery: safe form fields and one inferred forward
  control (Continue/Next/Apply/Save and continue) can close a form scene, and selected safe page
  actions can be clicked. Sensitive, non-targetable and unreachable controls are never planned;
  `--json` includes a compact `workflow` summary and `narrative.diagnostics.workflow`.
- **ai** (experimental) - one bounded request to an OpenAI-compatible provider, validated through
  the same plan boundary, with at most one repair request and a deterministic fallback. The CLI
  prints what leaves the machine before planning. Requires `JOURNEY_AI_*` (see below). The
  integration, validation, repair and fallback are qualified. Plan quality with a real model is
  qualified only for Qwen2.5 7B on one fixture app; see
  [AI qualification](../engineering/ai-qualification.md).
- **manual** - uses the steps you supply, validates them, and needs no browser or model.

`--max-steps` only applies to generated plans. `--steps` accepts a full project (only its steps are
used) or a bare JSON array; an invalid step is reported by position. With `--json` the file is
still written; the JSON document goes to stdout and the file note to stderr.

Automatic planning returns `outcome`: `{ status, disposition, proof, executionObserved,
requirements, explanation }` (without `--goal` the status is `not-requested`). `status` is
`not-requested` (no checkable requirement), `verified` (each explicit change/select requirement
matches a planned action **and** a planned state assertion on a discovered control - a plan-time
match, not post-execution observation), `unverified` (a requirement is checkable but not
confirmed within the step budget) or `blocked` (the desired value is unavailable or ambiguous
in bounded discovery). `disposition` restates that check as `success`, `failure`, `review` or
`not-requested`. `proof` is `plan-time` only when `status` is `verified`; `executionObserved`
is always `false` during planning. Completed clicks, including opening a collapsed menu, are
not achievement. Already-satisfied goals assert the observed current state and do not click
again. Enable and disable use discovered toggle state and fail closed when that state is
unknown. Each requirement records the goal `clause`, `subject`, `desiredValue`, polarity,
status, optional stable identity, step ids and observed discovery evidence. Page-opening goals
("Open/Show/Go to ...") are navigation intent and produce no requirement. When a hidden option
is discovered behind a safe prerequisite, the plan opens that control, asserts the option is
visible, selects it, then asserts the resulting state. If passive discovery cannot see a
required option, planning retries with bounded state probing; it still does not invent unseen
options. When blocked, the generated tour opens at most the single most related non-destructive
control and stops. Independent execution observation (`observeExecutedOutcome`) re-runs the
validated steps through the Actor and reads the live page; it is a separate result from the
plan-time `outcome`. The same plan-time `outcome` is printed in the `plan` report.

## `diagnose <project>`

```text
journey diagnose [options] <project>
```

Runs the pure presentation analyzer (Phase C3) on a validated project. With `--run` it also
reads the run's `timeline.json` and `frames.json`; without a run, timeline and frame checks are
listed as not evaluated and the report is `partial`. Findings are separated into measured
`deterministic-defect` items and model-based `heuristic-recommendation` items. Each item has a
kind, severity, timestamp and scene when known, evidence and a corrective action. Unknown
evidence is never reported as a measurement.

| Option        | Default | Meaning                                                       |
| ------------- | ------- | ------------------------------------------------------------- |
| `--run <dir>` | none    | Recorded run directory with `timeline.json` and `frames.json` |
| `--json`      | off     | Print the versioned diagnostics report as one JSON document   |

## `assess <project>`

```text
journey assess [options] <project>
```

Read-only scene freshness and regeneration scope assessment (Sprint 3 B3). `<project>` is a
project file, a recorded run directory, or a run's `demo.journey.json`; the run directory defaults
to the project file's directory when it contains run artifacts. Assessment compares the project
and a bounded, passive Chromium observation of the live application against additive
`provenance.json` metadata and labels every scene `current`, `potentially_stale`, `invalidated`,
`requires_recapture`, `requires_review` or `unknown`, with reasons, dependencies, frame ranges and
reusable/re-render/recapture estimates. It never rewrites the project, recording, timeline, frames
or video, never recaptures automatically, and never represents stale footage as current.

| Option                    | Default     | Meaning                                                               |
| ------------------------- | ----------- | --------------------------------------------------------------------- |
| `--run <dir>`             | project dir | Recorded run directory to read `provenance.json` and artifacts from   |
| `--out <file>`            | none        | Write the assessment JSON report to this file                         |
| `--plan-out <file>`       | none        | Write a read-only regeneration plan for this assessed project         |
| `--json`                  | off         | Print the assessment report as one JSON document                      |
| `--no-live`               | off         | Skip live application inspection; application checks become `unknown` |
| `--max-pages <count>`     | `10`        | Live discovery page limit                                             |
| `--max-depth <count>`     | `2`         | Live discovery depth limit                                            |
| `--timeout <seconds>`     | `60`        | Live discovery timeout in seconds                                     |
| `--app-version <version>` | none        | Current application version, when known; mismatch requires review     |

`--plan-out <file>` builds a versioned regeneration plan from the assessment and the run's
`provenance.json`. The plan lists every scene as `reuse`, `recapture`, `review` or `blocked` with
its reason, source digests and capture ranges. Only scenes that begin with their own same-origin
navigation can be `recapture`; scenes that depend on earlier state are `blocked`. Potentially
stale, renamed or unknown scenes are `review`. Writing a plan is read-only and never runs the
application. Execution requires a separate explicit `journey regenerate <plan> --approve`.

## `regenerate <plan>`

```text
journey regenerate [options] <plan>
```

Executes an approved selective regeneration plan (Sprint 3 B2 follow-on). The plan itself stores
no filesystem paths. `--project`, `--run` and `--out` must point to the original project, the
original recorded run and a new destination directory. Before any browser starts, the command
verifies the plan schema, the project digest, the provenance digest, the source timeline and
frame-manifest digests, scene order and reuse ranges. A changed project, changed source run,
existing destination or destination inside the source run is refused.

Each `recapture` scene is recorded alone in Chromium in a fresh browser context, with no stored
session state and no permission for consequential actions. Reused scenes copy their original
frames; recaptured scene frames and timeline events are inserted in project order with shifted
times. The assembled run is written to a staging directory and exported there; the original run
must still match its digests before the new directory is committed. The output directory
contains `timeline.json`, `frames.json`, `frames/`, `demo.journey.json`, `regeneration.json`,
the recaptured scene run(s) and the exported video. Plans with any `review` or `blocked` scene
are refused. Re-encoding recomputes camera transitions across scene boundaries, so output frame
timing and camera motion can differ slightly from the original export.

| Option                    | Default    | Meaning                                                               |
| ------------------------- | ---------- | --------------------------------------------------------------------- |
| `--project <file>`        | required   | Original Journey project file                                         |
| `--run <dir>`             | required   | Original recorded run directory                                       |
| `--out <dir>`             | required   | New destination directory for the regenerated run and export          |
| `--approve`               | off        | Confirm the validated plan may recapture scenes and export the result |
| `--format <format>`       | `mp4`      | Output format: `mp4`, `webm` or `gif`                                 |
| `--quality <quality>`     | `balanced` | Encoding effort: `draft`, `balanced` or `high`                        |
| `--app-version <version>` | none       | Current application version recorded in recaptured scene provenance   |
| `--json`                  | off        | Print the regeneration result as one JSON document                    |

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

| Option                          | Meaning                 |
| ------------------------------- | ----------------------- |
| Option                          | Default                 | Meaning                                              |
| ------------------------------- | -------                 | ---------------------------------------------------- |
| `--headless`                    | off                     | Run without a visible browser                        |
| `--allow-consequential-actions` | off                     | Permit clicks the safety policy blocks by default    |
| `--storage-state <file>`        | none                    | Authorized session state for a signed-in application |
| `--no-side-effects`             | off                     | Block state-changing requests and stop fail-closed   |
| `--allow-request <entry>`       | none                    | Allow one state-changing request (repeatable)        |
| `--engine <engine>`             | `chromium`              | Browser engine (experimental, ADR 0011)              |
| `--blood-cdp-url <url>`         | `http://127.0.0.1:9222` | Blood Browser CDP discovery URL                      |

An invalid project is refused before a browser starts. With `--no-side-effects`, a blocked
request exits with code 3 (`error.kind: "safety"`); a successful preview's JSON `result` includes
the guard report. The result also reports `browserEngine`, `browserEngineRequested`,
`browserEngineReason` and `browserEngineProbe` (or `browserEngineProbeError`).

## `record <file>`

```text
journey record [options] <file>
```

Executes the project, captures frames and the interaction timeline, and composes a video.

| Option                          | Default                 | Meaning                                                                    |
| ------------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| `-o, --out <dir>`               | `artifacts/runs`        | Runs directory                                                             |
| `--no-export`                   | off                     | Capture only; export stays on by default                                   |
| `--theme <theme>`               | project theme           | `light` or `dark`                                                          |
| `--pace <pace>`                 | `normal`                | `fast`, `normal` or `slow`                                                 |
| `--headed`                      | off                     | Show the browser while recording (otherwise headless)                      |
| `--capture-viewport <WxH>`      | `1920x1080`             | Browser viewport in CSS pixels, e.g. `450x800` for native portrait capture |
| `--device-scale-factor <n>`     | `2`                     | Browser device scale factor between 1 and 4                                |
| `--allow-consequential-actions` | off                     | Permit clicks the safety policy blocks by default                          |
| `--storage-state <file>`        | none                    | Authorized session state for a signed-in app                               |
| `--no-side-effects`             | off                     | Block state-changing requests and stop fail-closed                         |
| `--allow-request <entry>`       | none                    | Allow one state-changing request (repeatable)                              |
| `--engine <engine>`             | `chromium`              | Browser engine (experimental, ADR 0011)                                    |
| `--blood-cdp-url <url>`         | `http://127.0.0.1:9222` | Blood Browser CDP discovery URL                                            |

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

## `batch <spec>`

```text
journey batch [options] <spec>
```

Exports stored runs from a declarative JSON batch specification (schema version 1). A spec names
existing run directories and the outputs to render from their stored frames; it never records a
browser or repeats browser actions. Paths resolve against the spec directory (`--out` overrides
the spec `outputDir`), and outputs are confined to the resolved output root. A job may inherit
`defaults.outputs`; each output sets `name`, `format`, optional `width`/`height`, `quality`,
`theme`, `pace`, `fps`, `encoder`, `workers` and `gifPalette`. `encoder` (also allowed in
`defaults`) is `software`, `qsv`, `nvenc` or `auto`; explicit `qsv`/`nvenc` are valid only for
MP4 outputs. The software default is unchanged; hardware encoding remains opt-in and
host-dependent, and `auto` may fall back to software before encoding starts.

| Option                  | Default          | Meaning                                                     |
| ----------------------- | ---------------- | ----------------------------------------------------------- |
| `-o, --out <dir>`       | none             | Output root directory (overrides the spec output directory) |
| `--jobs <n>`            | `1`              | Maximum concurrent jobs, 1-4                                |
| `--memory-budget <MiB>` | host free memory | Available memory budget for scheduling                      |
| `--resume`              | off              | Reuse outputs already completed with the same identity      |
| `--json`                | off              | Print the manifest as JSON                                  |

Scheduling is bounded (`--jobs 1-4`) and memory-aware. Before work starts, the scheduler estimates
one active export at 960 MiB for software encoding, non-MP4 formats and `auto` (which can fall
back to software), or 600 MiB for explicit `qsv`/`nvenc` MP4, keeps a 512 MiB reserve and caps
concurrency to available memory unless `--memory-budget` overrides the budget explicitly. One job
still runs when memory is tight. The manifest records `effectiveConcurrency` and a `scheduling`
object (`requestedConcurrency`, `effectiveConcurrency`, `freeMemoryMiB`, `memoryBudgetMiB`,
`totalMemoryMiB`, `reserveMemoryMiB`, `estimatedJobMemoryMiB`, `memoryLimited`, `autoWorkersReduced`
and `reason`). When more than one job runs at once, outputs with unspecified or `auto` composition
workers use one worker so concurrent exports do not oversubscribe the CPU. Jobs sharing a run
directory are serialized so exports cannot race on one run cache. Results stay in spec order. Job
and output identifiers are restricted to `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. A lock file
(`.journey-batch.lock`) prevents two processes from owning the same output root; a lock from a
dead process is recovered. The manifest (`manifest.json`) is written atomically and lists
execution identity and per-output fingerprints. Resume reuses an output only when its identity
matches: run and capture provenance, project and capture digests, effective export settings
(format, dimensions, quality, theme, pace, fps, encoder, worker mode and GIF palette), resolved
engine, encoder and compositor configuration, toolchain versions, host facts and batch
specification version. A corrupt mismatched manifest is re-exported, never trusted. Cancellation
marks queued work cancelled, aborts running exports, removes incomplete new outputs, writes the
manifest, and exits non-zero when anything was not completed. Exit codes: `0` when all outputs
completed, `2` for an invalid or conflicting spec/path, `1` for runtime or incomplete outputs.
Batch exposes local export only; it is not available through MCP or Studio at this revision.

## `export <run>`

```text
journey export [options] <run>
```

Re-composes a recorded run from its stored frames and timeline, without repeating browser
interactions.

| Option                        | Default               | Meaning                                                                                                                                                                                        |
| ----------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--theme <theme>`             | stored theme          | `light` or `dark`                                                                                                                                                                              |
| `--pace <pace>`               | `normal`              | `fast`, `normal` or `slow`                                                                                                                                                                     |
| `--presentation-variant <id>` | none                  | Reusable look preset: `clean-technical`, `cinematic-showcase`, `release-fast`, `documentation-tutorial`, `minimal-capture` or `portrait-social`; presentation-only re-export, never recaptures |
| `--size <WxH>`                | stored stage          | Output size override, e.g. `1280x720`                                                                                                                                                          |
| `--format <format>`           | variant or `mp4`      | `mp4`, `webm` or `gif`; the presentation variant default applies when omitted                                                                                                                  |
| `--fps <fps>`                 | stored fps            | Output frame rate override (integer >= 1)                                                                                                                                                      |
| `--quality <quality>`         | variant or `balanced` | `draft`, `balanced` or `high`; the presentation variant default applies when omitted                                                                                                           |
| `--encoder <encoder>`         | `software`            | Video encoder: `software`, `qsv`, `nvenc` or `auto`                                                                                                                                            |
| `--gif-palette <mode>`        | `auto`                | GIF palette: `auto`, `single-pass` or `two-pass`                                                                                                                                               |
| `--no-cache`                  | off                   | Re-encode instead of reusing an identical cached export                                                                                                                                        |
| `--workers <n>`               | `auto`                | Composition threads: `auto` or 1-8                                                                                                                                                             |
| `-o, --out <file>`            | auto-named            | Output video file                                                                                                                                                                              |

`--workers` sets how many worker threads compose frames. `auto` (the default) is conservative:
it uses at most two workers only for MP4 exports of 120 frames or more at up to 1080p with the
`draft` or `balanced` quality, on a machine with at least four logical CPUs, at least 8 GiB of
memory, and enough free memory for the estimated worker buffers plus a 1 GiB reserve. Every
other export stays on the calling thread. `1` to `8` requests that exact count (capped at the
frame count); a count above 1 needs the compiled worker module and fails loudly if it is absent.
In every mode the static stage is rendered once and cached, and consecutive frames that are
pixel-identical (settled camera, cursor and overlays with unchanged source frames) reuse the
previous composed frame. Worker frames transfer their raw buffer instead of cloning it. In the
measured CLI workload, two workers cut wall time by about 30% against one worker at roughly
120 MB more peak process-tree memory; earlier single runs without buffer transfer showed the
opposite tradeoff. `--workers 1` is the low-memory choice. Output bytes do not depend on the
value. Under `--ci`, `result.compose` reports output frames, rendered and reused frames, timings
and the worker count when frames were composed; a cached export reports only `output`.
`result.format`, `result.quality` and `result.presentationVariant` report the values that were used.

Export precedence is: explicit flags (`--theme`, `--pace`, `--size`, `--fps`, `--format`,
`--quality`) first, then the `--presentation-variant` defaults, then the CLI defaults
(`mp4`, `balanced`). A variant never recaptures the browser or edits the stored project.

Without `-o`, the export is written inside the run directory as `export-<timestamp>.<format>`. An
output extension that conflicts with `--format` is refused. MP4 (H.264) is the primary qualified
format; WebM is VP9; GIF is bounded to 1280x720, 20 fps and 30 seconds, and its 10 ms frame delay
quantizes timing. See [Export formats](#export-formats).

`--quality` trades time for detail without changing the presentation: `draft` uses the fastest
x264 preset (crf 26) for iteration, `balanced` is the previous default (medium, crf 18) and
`high` uses the slow preset (crf 16) for the final output. For WebM the same three levels map to
VP9 crf 38/32/26 and a faster or slower `cpu-used`.

`--encoder` selects the video encoder for MP4. `software` (libx264) stays the qualified default.
`qsv` (Intel Quick Sync) and `nvenc` (NVIDIA) are optional and host-dependent; explicit values
check that the FFmpeg build lists the encoder and then rely on FFmpeg's real device initialization,
failing with guidance rather than silently falling back. `auto` uses the cached capability probe
to prefer `qsv` on hosts where it initialized before, and falls back to software otherwise. In
this host's balanced 263-frame qualification, QSV used less CPU and memory (453 MB versus 853 MB
peak tree memory; earlier run 431 MB versus 846 MB) but was not faster end to end (5,020 ms median
versus 4,978 ms software; earlier run 5,566 ms versus 5,106 ms), so hardware encoding is
documented as a resource benefit, not a demonstrated export speedup.
WebM and GIF always use their software encoders. A failed hardware encode never overwrites an
existing valid export or a cached artifact; the temporary output is removed and the failure is
reported.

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

| Option                          | Default                   | Meaning                                                         |
| ------------------------------- | ------------------------- | --------------------------------------------------------------- |
| `--goal <goal>`                 | none                      | Demonstration objective, e.g. "Show the onboarding flow"        |
| `--objective-profile <id>`      | none                      | Versioned objective profile (same ids as `plan`)                |
| `--planner <mode>`              | `automatic`               | `automatic`, `ai` (experimental) or `manual`                    |
| `--max-steps <count>`           | `16`                      | Maximum generated steps (manual plans keep their own length)    |
| `--target-duration <s>`         | none                      | Rough demonstration length; scales page budgets                 |
| `--exclude <target>`            | none                      | Serialized step target to leave out (repeatable)                |
| `--steps <file>`                | none                      | Manual mode: a project file or a JSON array of steps            |
| `--max-pages <count>`           | `10`                      | Maximum pages to discover                                       |
| `--max-depth <depth>`           | `2`                       | Maximum link depth to discover                                  |
| `--discovery-timeout <s>`       | `60`                      | Discovery budget in seconds                                     |
| `--no-side-effects`             | off                       | Block state-changing requests and stop fail-closed              |
| `--allow-request <entry>`       | none                      | Allow one state-changing request (repeatable)                   |
| `--engine <engine>`             | `chromium`                | Browser engine (experimental, ADR 0011)                         |
| `--blood-cdp-url <url>`         | `http://127.0.0.1:9222`   | Blood Browser CDP discovery URL                                 |
| `--storage-state <file>`        | none                      | Authorized session state for a signed-in application            |
| `--discovery-cache <dir>`       | none                      | Reuse new discovered page maps from this local directory        |
| `--refresh-discovery`           | off                       | Ignore cached pages for this run (fresh pages are still cached) |
| `--clear-discovery-cache`       | off                       | Delete the `--discovery-cache` directory before the run         |
| `--theme <theme>`               | project theme             | `light` or `dark`                                               |
| `--pace <pace>`                 | `normal`                  | `fast`, `normal` or `slow`                                      |
| `--headed`                      | off                       | Show the browser while recording (otherwise headless)           |
| `--allow-consequential-actions` | off                       | Permit clicks the safety policy blocks by default               |
| `--name <name>`                 | `Generated demonstration` | Project name                                                    |
| `-o, --out <dir>`               | `artifacts/runs`          | Runs directory                                                  |
| `--yes`                         | off                       | Record without asking for confirmation                          |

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

## Browser engines (experimental)

`discover`, `plan`, `preview`, `record` and `generate` accept `--engine chromium|blood|auto`
and `--blood-cdp-url <url>` (ADR 0011). Chromium is the qualified default. `blood` attaches to
a Blood Browser CDP server (`blood-browser serve --cdp`, loopback only; in WSL2 or Docker on
Windows - the target application must be reachable from that process). `auto` uses Blood only
for headless discovery/preview when the endpoint answers, and Chromium otherwise. An explicit
`--engine blood` never falls back silently, and it is refused for headed runs, stored sessions
(`--storage-state`), the no-side-effects guard (`--no-side-effects` / `--allow-request`), and
`present`/`session`. Recording with Blood requires the explicit `blood` value and is
unqualified: its screencast cadence is capped near 25 fps and fails the 30 fps qualification
check. `auto` resolves ineligible operations (recording, presentation, session, headed, stored
sessions, mutation guard) to Chromium without contacting the Blood endpoint. Run manifests,
preview/CI results and discovery/plan results record `browserEngine`,
`browserEngineRequested` and `browserEngineReason` (Studio and MCP plan results carry the same
`browserEngine*` fields); `run.json` and record/preview results also include `browserEngineProbe`
(the cached six-check live capability probe for the engine that ran) or `browserEngineProbeError`
when the probe failed; the engine is a run-time choice and is never written into a project
file. `--blood-cdp-url` must be a loopback
`http(s)` URL without credentials; a non-loopback URL is refused for `blood` and makes `auto`
select Chromium with the reason recorded. Studio `/api/discover`, `/api/plan` and the MCP
`journey_plan` tool accept an optional `engine`. See [Browser engines](browser-engines.md) for
setup, scope, the discovery cache and rollback.

`discover`, `plan` and `generate` accept `--discovery-cache <dir>` to reuse fresh discovered
page maps from a local directory (bounded, keyed by URL, engine, probe/settle budgets and guard
settings, validated field by field when read, and bypassed when `--storage-state` is used),
`--refresh-discovery` to ignore cached pages for one run, and `--clear-discovery-cache` to delete
the configured cache directory first. Qualification evidence and limits:
[Blood Next Engine](../engineering/blood-next-engine.md).

## `doctor [project]`

```text
journey doctor [project]
```

Checks the environment and prints `PASS` or `FAIL` for each item, with a fix hint on failure:

| Option      | Default | Meaning                                                                  |
| ----------- | ------- | ------------------------------------------------------------------------ |
| `--engines` | off     | Also probe the Blood Browser CDP endpoint and report engine capabilities |

- Node.js LTS lines only: 22.13+, 24, or 26 (26 recommended).
- FFmpeg on `PATH`.
- `ffprobe` on `PATH`.
- Chromium for Playwright.
- With `--engines`: a probe of the Blood Browser CDP endpoint (loopback URL, version and
  user agent when reachable), the engine capability matrix, and a live capability probe for each
  reachable engine (navigation, role queries, input, route containment, screencast and storage
  state; cached per engine version).
- The configured AI endpoint, when `JOURNEY_AI_*` is set (a malformed URL fails).
- When a project path is given, the project's schema and semantic validation.

The command exits with code 1 if any check fails.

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
relevant, the engine selection and capability probe (`browserEngine*` fields), any target
recoveries, and the redacted `guard` report when `--no-side-effects` was enabled. A run recorded with `--no-export` ends as `captured`;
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
`presentation` size unless `--size` overrides it. The browser viewport defaults to 1920x1080
(scaled into the stage) and can be changed at record time with `--capture-viewport` (for
example `450x800` for a responsive portrait layout) and `--device-scale-factor`; the
presentation size and browser viewport are separate settings.
