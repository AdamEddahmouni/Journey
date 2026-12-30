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

| Command                          | Purpose                                                           |
| -------------------------------- | ----------------------------------------------------------------- |
| `init`                           | Write a minimal draft project                                     |
| `demo`                           | Record and export the bundled Signal sample (`--serve` serves it) |
| `discover <url>`                 | Inspect an application and print its map                          |
| `plan <url>`                     | Generate a demonstration sequence into a project file             |
| `validate <file>`                | Validate a project against the protocol and semantic rules        |
| `preview <file>`                 | Execute a project in a visible browser without recording          |
| `record <file>`                  | Execute, capture and export a demonstration                       |
| `batch <config>`                 | Record several projects from a JSON batch config                  |
| `drift baseline <run>`           | Create a content-stable drift baseline from a run                 |
| `drift compare <run>`            | Compare a run with a baseline; write JSON and an HTML report      |
| `drift accept <run>`             | Accept a reviewed run as the new baseline (keeps a rollback copy) |
| `drift rollback`                 | Restore the previous baseline preserved by the last acceptance    |
| `drift repair <project>`         | Preview or apply a reviewed replacement target for a step         |
| `drift repair-undo <project>`    | Undo the last applied repair and append an undo record            |
| `drift repair-history <project>` | Show recorded apply and undo history for a project                |
| `export <run>`                   | Re-compose an existing run into MP4, WebM or GIF                  |
| `regenerate-presentation <run>`  | Re-render edited presentation over recorded evidence (no browser) |
| `verify <file>`                  | Decode a finished video and verify its shape and timing           |
| `schema`                         | Print the JSON Schema for a project format                        |
| `captions <input>`               | Export SRT or WebVTT captions from a run or composition           |
| `completions <shell>`            | Print or write a bash, zsh or fish completion script              |
| `compose <file>`                 | Render a multi-clip composition document (experimental)           |
| `generate <url>`                 | Plan, confirm, then record in one step                            |
| `present <file>`                 | Present a project step by step in a real browser                  |
| `mcp`                            | Serve bounded Journey operations over MCP stdio                   |
| `studio`                         | Launch Studio                                                     |
| `agent <instruction>`            | Run a bounded desktop agent session (experimental)                |
| `doctor [project]`               | Diagnose dependencies and optionally validate a project           |
| `session save <url>`             | Sign in and save authorized browser session state                 |
| `session clear <file>`           | Delete a saved session file (does not sign out the app)           |
| `session project <session>`      | Project a recorded desktop session into a v2 project/run          |

The project commands `init`, `plan`, `generate`, `validate`, `preview`, `record`, `present` and
`doctor [project]` read or write browser schema version 1 only. `session project` writes desktop
schema version 2. Studio accepts both versions. See
[Project format](project-format.md#reader-support).

## CI mode (`--ci`)

`--ci` switches one invocation to an unattended contract:

- **stdin is never read.** `generate` records without asking (as with `--yes`), `present` advances
  automatically, and the agent runs unattended, refusing consequential actions instead of asking.
  Commands that need a human - `session save`, and the long-running `mcp` and `studio` servers and
  `demo --serve` - are refused with exit code 2. The default `journey demo` recording mode supports
  `--ci`.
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

| Command                   | `result`                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `init`                    | `out`, `name`, `steps`                                                                                |
| `discover`                | The discovery result (`startUrl`, `pages`)                                                            |
| `plan`                    | `out`, `planner`, `steps`, `notes`                                                                    |
| `validate`                | `valid`, `issues`, `project` summary                                                                  |
| `preview`                 | `events` (count), `recoveries`, `guard` (when enabled)                                                |
| `record`                  | `runDir`, `videoPath`, `durationMs`, `frameCount`, `output`, `recoveries`, `guard` (when enabled)     |
| `demo`                    | The `record` result plus `demo` (`fixture`, `url`, `port`)                                            |
| `batch`                   | `plan`, `concurrency`, `total` with `--plan`; batch report; or drift cycle report with `--drift-once` |
| `export`                  | `output`                                                                                              |
| `regenerate-presentation` | `runDir`, `videoPath`, `sourceRunId`, `reusedFrames`, digests, `provenancePath`                       |
| `verify`                  | The verification report (see `verify <file>`)                                                         |
| `schema`                  | `output` (with `--out`), `version`, `bytes`                                                           |
| `captions`                | `output`, `format`, `cues` (count)                                                                    |
| `completions`             | `output` (with `--out`), `shell`, `bytes`                                                             |
| `compose`                 | `outputPath`, `frames`, `durationMs`                                                                  |
| `generate`                | `plan`, `run` (`null` when nothing was recorded)                                                      |
| `present`                 | `completed`, `executed`, `total`, `stopped`, `failure`                                                |
| `agent`                   | `session` (the `agent.session` document), `out`                                                       |
| `doctor`                  | `ok`, `checks`                                                                                        |
| `session clear`           | `removed`                                                                                             |
| `session project`         | `runDir`, `project`, `steps`, `frames`, `redaction`, `warnings`                                       |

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

| Option              | Default          | Meaning                                                   |
| ------------------- | ---------------- | --------------------------------------------------------- |
| `-o, --out <dir>`   | `artifacts/runs` | Runs directory that receives the recorded run             |
| `--pace <pace>`     | `fast`           | `fast`, `normal` or `slow`                                |
| `--theme <theme>`   | project theme    | `light` or `dark`                                         |
| `--preset <preset>` | project stage    | `landscape`, `portrait` or `square` native capture preset |
| `--headed`          | off              | Show the browser while recording                          |
| `--no-export`       | off              | Capture only; do not compose a video                      |
| `--port <port>`     | a free port      | Local port for the sample (0-65535; 0 picks a free port)  |
| `--serve`           | off              | Serve the sample only and keep running until Ctrl+C       |
| `--no-open`         | off              | With `--serve`, do not open the browser                   |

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
  (`planNarrativeDeterministic`, or `journey plan --json`); each ranked interaction records why
  it won, the deterministic `decisionRule` that selected it, the alternatives it beat (each with
  a `rejectionReason`), and its predicted success condition
  (`successConditionStatus: "predicted"`); runtime outcomes are not claimed.
  `narrative.diagnostics.excludedInteractions` lists controls the planner left out (viewer
  exclusions, sensitive, disabled, hidden without a prerequisite, ambiguous duplicates,
  truncated or non-targetable names, and already-satisfied controls) with reasons and a count.
  Sensitive-looking names and URL secrets are redacted from interactions, decisions, scenes,
  goals, prerequisite chains and excluded interactions. With a goal,
  `narrative.diagnostics.goals` lists each matched goal control as `satisfied-before`,
  `executed`, `excluded` or `not-planned`; executed goals name their `stepIds`, and
  `prerequisiteChains` lists the ordered prerequisite steps activated before a target.
- **ai** (experimental) - one bounded request to the configured local or cloud provider,
  validated through the same plan boundary, with at most one repair request and a deterministic
  fallback. The CLI prints what leaves the machine before planning. Requires a configured
  provider (see [AI providers and API keys](ai-providers.md) and the variables below). The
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
| Option                          | Default | Meaning                                                                     |
| ------------------------------- | ------- | ----------------------------------------------------                        |
| `--headless`                    | off     | Run without a visible browser                                               |
| `--preset <preset>`             | none    | Use a native `landscape`, `portrait` or `square` capture viewport and stage |
| `--allow-consequential-actions` | off     | Permit clicks the safety policy blocks by default                           |
| `--storage-state <file>`        | none    | Authorized session state for a signed-in application                        |
| `--no-side-effects`             | off     | Block state-changing requests and stop fail-closed                          |
| `--allow-request <entry>`       | none    | Allow one state-changing request (repeatable)                               |

An invalid project is refused before a browser starts. With `--no-side-effects`, a blocked
request exits with code 3 (`error.kind: "safety"`); a successful preview's JSON `result` includes
the guard report.

## `record <file>`

```text
journey record [options] <file>
```

Executes the project, captures frames and the interaction timeline, and composes a video.

| Option                          | Default          | Meaning                                                   |
| ------------------------------- | ---------------- | --------------------------------------------------------- |
| `-o, --out <dir>`               | `artifacts/runs` | Runs directory                                            |
| `--no-export`                   | off              | Capture only; export stays on by default                  |
| `--theme <theme>`               | project theme    | `light` or `dark`                                         |
| `--pace <pace>`                 | `normal`         | `fast`, `normal` or `slow`                                |
| `--preset <preset>`             | project stage    | `landscape`, `portrait` or `square` native capture preset |
| `--headed`                      | off              | Show the browser while recording (otherwise headless)     |
| `--allow-consequential-actions` | off              | Permit clicks the safety policy blocks by default         |
| `--storage-state <file>`        | none             | Authorized session state for a signed-in app              |
| `--no-side-effects`             | off              | Block state-changing requests and stop fail-closed        |
| `--allow-request <entry>`       | none             | Allow one state-changing request (repeatable)             |

`--preset portrait` records a native 1080x1920 browser viewport and stage; `--preset square`
records 1080x1080; `--preset landscape` records the 1920x1080 reference. Without a preset the
project's `presentation.captureViewport` is used when present, otherwise the legacy 1920x1080
viewport is scaled into the stage. The command prints the run directory, video path, a local
timing line and every target recovery it made. A blocked request ends the run fail-closed: the manifest records `status: "failed"`, `failureStage:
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

## `batch <config>`

```text
journey batch [options] <config>
```

Records several browser projects from one JSON batch config. A failing project does not stop the
rest; each item gets its own run directory, and the final summary counts completed, failed and
skipped projects. Ctrl+C aborts running recordings and skips items not yet started. Relative paths
in the config resolve against the config file's directory.

With `--watch`, the command records once, then watches the config and every referenced project file.
Additional application files or directories can be watched with the config's `watchPaths` array or
repeatable `--watch-path <path>` flags, so changing a local app's source triggers a fresh recording.
Directories are watched non-recursively; do not point watch paths at recording output or report
directories. Unrelated files in the config and project directories are ignored. Bursts of changes
are debounced by 300 ms, and changes that arrive while a recording cycle is running accumulate into
one pending rerun after that cycle finishes. An invalid config or project edit is reported and
leaves the watcher active; the next valid change records normally. `--report` is rewritten after
each cycle. Ctrl+C aborts the active cycle, closes the watchers and waits for browser and encoder
cleanup before the command exits. `--watch` cannot be combined with `--plan` or `--ci` (CI mode
expects one JSON document per invocation).

With `--watch --drift`, each cycle inspects the affected projects, compares a fresh recording with
the configured reviewed baseline and regenerates media. Application or config changes force a full
recording (affected steps are unknown until the application is replayed). Project-only edits use
the deterministic selective-regeneration plan: proven independent scenes are reused, affected
scenes are recaptured, and uncertain dependencies fall back to a full replay. A project event
without a content change is skipped. Generated output directories, baseline directories and the
report file are ignored to prevent feedback loops; items run serially and at most 100 watch paths
are accepted. Baselines are never created, accepted or rolled back by watch mode: use
`journey drift accept` after review. `--drift-once` runs exactly one deterministic cycle for CI
(compatible with `--ci`) and writes a `journey.watch-drift.report` document with per-item action,
outcome, run, drift summary, regeneration details, error and `baselineAccepted: false`. The command
exits non-zero when an item failed, was skipped/cancelled, or drift requires review.
`--no-export` cannot be combined with drift mode, because baselines compare export capture
metadata. In `--drift-once`, a project edit uses selective regeneration; if application files changed
in the same pass, add `--full-replay` because a single pass cannot infer external app changes.

```json
{
  "schemaVersion": 1,
  "concurrency": 2,
  "out": "artifacts/runs",
  "watchPaths": ["app", "content/index.html"],
  "projects": [
    {
      "id": "onboarding",
      "project": "projects/onboarding.journey.json",
      "baseline": "baselines/onboarding"
    },
    {
      "project": "projects/checkout.journey.json",
      "out": "runs/checkout",
      "baseline": "baselines/checkout",
      "sourceRun": "runs/checkout/2026-12-30T00-00-00-000-checkout"
    }
  ]
}
```

Projects are browser v1 projects. `id` is optional (defaults to `project-1`, `project-2`, ...),
must be unique, and uses letters, digits, `-` and `_`. `out` may be set at config and item level;
item values win. `baseline` points to an existing drift baseline directory created with
`journey drift baseline`; `sourceRun` optionally names the run used for selective regeneration (it
defaults to the output directory entry matching the baseline's `sourceRunId`). The config accepts
at most 100 projects.

| Option                | Default             | Meaning                                                                        |
| --------------------- | ------------------- | ------------------------------------------------------------------------------ |
| `--concurrency <n>`   | config value or `1` | Maximum parallel recordings (integer from 1 to 16)                             |
| `--report <file>`     | none                | Write the JSON report: batch report, or latest drift cycle report              |
| `--no-export`         | off                 | Capture only; do not compose videos                                            |
| `--plan`              | off                 | Print the resolved plan and paths without recording                            |
| `--watch`             | off                 | Watch config and project files; re-record after a 300 ms debounce              |
| `--drift`             | off                 | Use drift-aware comparison and regeneration (with `--watch` or `--drift-once`) |
| `--drift-once`        | off                 | Run one deterministic drift-aware cycle and exit (CI-compatible)               |
| `--full-replay`       | off                 | Force a full recording instead of selective project regeneration               |
| `--watch-path <path>` | none                | Extra app file or directory to watch in watch mode (repeatable)                |

The batch report is deterministic input order, not completion order: `schemaVersion`, `createdAt`,
`finishedAt`, `elapsedMs`, `concurrency`, `total`, `completed`, `failed`, `skipped`, and
`items` (each with `index`, `id`, `projectPath`, `outputDir`, `status`,
`elapsedMs`, the recording result as `value`, and `error` when failed or skipped). The command
exits with a runtime failure (1) when any item failed or was skipped, and still writes the report
and CI result payload. Drift cycles return a `journey.watch-drift.report` result with `cycle`,
`trigger`, `ok`, counts (`completed`, `failed`, `skipped`, `driftDetected`), `cancelled` and per-item
`action`, `outcome`, `run`, `regeneration`, `drift`, `requiresReview`, `baselineAccepted: false`,
`notes` and `error`.

## `drift`

Stable drift comparison, reviewed repair and baseline lifecycle. Drift reads the run's stored
project, timeline, frames, outcomes and `run.json` environment metadata (browser version,
viewport, device scale factor, font environment, presentation, recording options, capture
metadata, application revision, seed and normalized project identity). A failed replay outcome
is derived from the run manifest, and a failed run or assertion needs no separate sidecar.

```sh
journey drift baseline artifacts/runs/<run> --out drift-baseline
journey drift compare artifacts/runs/<candidate> --baseline drift-baseline \
  --report artifacts/drift-report --result artifacts/drift-compare.json
journey drift repair demo.journey.json --step step-002 --run artifacts/runs/<failed> \
  --role button --name "View result" --apply --out repaired.journey.json \
  --reviewer "Reviewer name"
journey drift repair demo.journey.json --step step-002 --run artifacts/runs/<failed> \
  --discover --apply --out repaired.journey.json --reviewer "Reviewer name"
journey drift repair demo.journey.json --step step-002 --snapshot snapshot.json --json
journey drift repair-undo repaired.journey.json --reviewer "Reviewer name"
journey drift repair-history repaired.journey.json --json
journey drift accept artifacts/runs/<regenerated> --baseline drift-baseline \
  --reviewer "Reviewer name" --note "Reviewed changed target"
journey drift rollback --baseline drift-baseline --reviewer "Reviewer name"
journey drift regenerate artifacts/runs/<source> --project repaired.journey.json \
  --out artifacts/runs/regenerated --plan-only --json
journey drift regenerate artifacts/runs/<source> --project repaired.journey.json \
  --out artifacts/runs/regenerated
```

- **Baseline identity** is content-stable: `createdAt` and `sourceRunId` are provenance and do
  not change the digest. Creating the same baseline from another run directory or time keeps
  the same digest.
- **Environment mismatches** (viewport, fonts, engine, browser version, device scale factor,
  frame rate, presentation, recording theme/pace/export choices, capture format/quality, seed)
  fail the comparison as `environmental-mismatch`. `journey drift accept` refuses them unless
  `--allow-environment-mismatch` is given; the override and its mismatches are recorded in
  `review.json`.
- **Semantic alignment** matches steps by id, then semantic identity (so a renamed step id still
  aligns), then action/order (so a changed target is reported as `alignment.target-changed`
  instead of missing plus added). Added steps never pass silently: they classify the overall
  comparison as `wrong-outcome` and appear in `reasons`.
- **Masks** are reviewed rectangles with a required reason, capped at 20% of the frame. Pixel
  comparison excludes them and reports the exact union area.
- **Reports** are local static HTML with a restrictive Content-Security-Policy, escaped dynamic
  values and no scripts or remote requests. Outcome and failure text is redacted before it enters
  comparison results, baseline steps or reports.
- **Repair** never edits a project implicitly. `journey drift repair` prints a structured proposal
  and unified diff; `--apply` writes the validated browser project atomically, keeps a
  `.pre-repair-<timestamp>.bak` copy when updating in place, and appends a repair history record
  next to the project. `--run` attaches the observed failed outcome with redacted text. `--target`
  accepts a JSON target, or use one shorthand (`--role` with `--name`, `--label`, `--heading`,
  `--selector`, `--text` or `--test-id`); navigate steps take `--url`.
- **Intelligent repair candidates**: `--discover` opens the current application in Chromium, runs
  the steps before the affected step through the validated Actor under the safety policy (the
  failed step is not executed), and captures a bounded snapshot. `--snapshot <file>` runs the same
  deterministic ranking from a saved snapshot without a browser; `--original-snapshot <file>` adds
  landmark, heading, structural and position context from the previous application state;
  `--snapshot-out <file>` writes the sanitized snapshot. Ranked candidates explain matches on
  accessible role and name, related wording, stable attributes, landmark and heading context,
  relative position, structure, previous interactions and expected outcomes. Results are
  `high-confidence` (unique, well-supported, clear margin), `ambiguous` (needs reviewer choice) or
  `unsupported` (no identity anchor, hidden or disabled controls, present target, wrong-outcome
  failure, or an action without a target). Only a high-confidence candidate is proposed
  automatically. An ambiguous choice requires `--candidate <id>` with `--confirm-ambiguous`; a
  candidate without a unique protocol-valid locator is never selectable. Every chosen target is
  revalidated against the observed snapshot as exactly one visible, actionable match before a
  proposal or write. `--allow-consequential-actions` is explicit for prior discovery steps;
  discovery never inherits consequential permissions or bypasses containment.
- **Repair history and undo**: `journey drift repair-undo <project>` restores the previous project
  content and digest, using the pre-repair backup when one exists or reversing the recorded changes
  otherwise, refuses stale projects with newer edits, and appends an undo record.
  `journey drift repair-history <project>` lists apply and undo records. A second undo refuses
  until another repair is applied. After applying a repair, `journey drift regenerate` performs a
  safe fresh replay that reuses only proven-independent scenes and falls back to full replay.
- **Selective regeneration**: `journey drift regenerate <source> --project <repaired>` splits the
  project into scenes from `step.scene` labels (or navigation boundaries when labels are absent).
  A scene may be reused or recaptured only when it starts with an explicit `navigate` step, no
  earlier state-changing interaction precedes it, and no session state was supplied; otherwise the
  planner requires a full replay. Changed capture-affecting step fields (including scroll offsets),
  project presentation/capture settings and scene regrouping are detected and force full replay
  when reuse is not provably safe; missing source scene boundaries also fall back. `--plan-only`
  prints the dependency plan and reused/recaptured ranges without recording. `--step <id>` flags
  an affected step (changed steps are also detected from the source project). Safe affected scenes
  are recaptured with real Chromium capture while unchanged scene frames and timeline events are
  reused, then the video is re-composed. Regenerated runs rebuild provenance from the fresh
  recapture; use `--app-revision <value>` to record the repaired application revision rather than
  copying the source run's revision. The run
  directory is written in a staging directory and committed atomically; `--replace` swaps an
  existing output with rollback on failure, and cancellation removes staging without a partial run.
  `--session-state` forces the full-replay fallback. `regeneration.json` records the plan, media
  cache identity, reuse counts and separate capture/export/render/encode timings.
- **Containment**: run, baseline, frame and report paths reject symbolic links and path
  traversal. `--result <file>` writes the structured JSON result atomically.
- Metadata overrides for baseline, compare and accept: `--app-revision`, `--fonts`, `--engine`,
  `--browser-version`, `--device-scale-factor`, `--viewport`, `--seed`, `--theme`, `--pace`.
  Stored run metadata is used automatically; overrides are for older runs or controlled
  reproduction.

### `drift baseline <run>`

Create a content-stable baseline from a completed run. Environment metadata comes from the run
manifest; overrides are for older runs or controlled reproduction.

| Option                           | Default          | Meaning                                                         |
| -------------------------------- | ---------------- | --------------------------------------------------------------- |
| `--out <dir>`                    | `drift-baseline` | baseline directory to create                                    |
| `--app-revision <value>`         | stored run value | application revision the run demonstrated                       |
| `--fonts <list>`                 | stored run value | comma-separated fonts used for the run                          |
| `--engine <name>`                | stored run value | browser or engine identity, e.g. `chromium 161`                 |
| `--browser-version <version>`    | stored run value | exact browser version reported by the engine                    |
| `--device-scale-factor <number>` | stored run value | device scale factor used for capture                            |
| `--viewport <WxH>`               | stored run value | application viewport used for capture, e.g. `1920x1080`         |
| `--seed <value>`                 | stored run value | synthetic fixture seed the run used                             |
| `--theme <light or dark>`        | stored run value | recording theme override                                        |
| `--pace <fast or slow>`          | stored run value | recording pace override (`fast`, `normal`, `slow`)              |
| `--mask <spec>`                  | none             | reviewed mask `id:reason:x,y,width,height[:ratio]` (repeatable) |
| `--result <file>`                | none             | write the structured result JSON to this file                   |
| `--json`                         | off              | print the baseline result as JSON                               |

### `drift compare <run>`

Compare a candidate run with a reviewed baseline and optionally write JSON and an HTML report.

| Option                           | Default          | Meaning                                           |
| -------------------------------- | ---------------- | ------------------------------------------------- |
| `--baseline <dir>`               | `drift-baseline` | baseline directory to compare against             |
| `--report <dir>`                 | none             | write the static HTML report directory            |
| `--outcomes <file>`              | run manifest     | optional explicit outcomes sidecar                |
| `--app-revision <value>`         | stored run value | application revision override                     |
| `--fonts <list>`                 | stored run value | comma-separated font override                     |
| `--engine <name>`                | stored run value | engine identity override                          |
| `--browser-version <version>`    | stored run value | exact browser version override                    |
| `--device-scale-factor <number>` | stored run value | device scale factor override                      |
| `--viewport <WxH>`               | stored run value | viewport override                                 |
| `--seed <value>`                 | stored run value | fixture seed override                             |
| `--theme <light or dark>`        | stored run value | recording theme override                          |
| `--pace <fast or slow>`          | stored run value | recording pace override                           |
| `--mask <spec>`                  | none             | additional reviewed mask (repeatable)             |
| `--cosmetic <ratio>`             | policy default   | maximum cosmetic pixel ratio                      |
| `--wrong-outcome <ratio>`        | policy default   | maximum wrong-outcome ratio                       |
| `--result <file>`                | none             | write the structured comparison JSON to this file |
| `--json`                         | off              | print the comparison result as JSON               |

### `drift accept <run>`

Accept a reviewed candidate run as the new baseline, keeping a rollback copy.

| Option                           | Default            | Meaning                                           |
| -------------------------------- | ------------------ | ------------------------------------------------- |
| `--baseline <dir>`               | `drift-baseline`   | baseline directory to update                      |
| `--reviewer <name>`              | required by policy | reviewer name recorded in the review record       |
| `--note <text>`                  | none               | review note                                       |
| `--report <dir>`                 | none               | write the acceptance report directory             |
| `--app-revision <value>`         | stored run value   | application revision override                     |
| `--fonts <list>`                 | stored run value   | comma-separated font override                     |
| `--engine <name>`                | stored run value   | engine identity override                          |
| `--browser-version <version>`    | stored run value   | exact browser version override                    |
| `--device-scale-factor <number>` | stored run value   | device scale factor override                      |
| `--viewport <WxH>`               | stored run value   | viewport override                                 |
| `--seed <value>`                 | stored run value   | fixture seed override                             |
| `--theme <light or dark>`        | stored run value   | recording theme override                          |
| `--pace <fast or slow>`          | stored run value   | recording pace override                           |
| `--allow-environment-mismatch`   | off                | accept despite recorded environment mismatches    |
| `--mask <spec>`                  | none               | reviewed mask (repeatable)                        |
| `--result <file>`                | none               | write the structured acceptance JSON to this file |
| `--json`                         | off                | print the acceptance result as JSON               |

### `drift rollback`

Restore the previous baseline preserved by the last acceptance.

| Option              | Default            | Meaning                                         |
| ------------------- | ------------------ | ----------------------------------------------- |
| `--baseline <dir>`  | `drift-baseline`   | baseline directory to roll back                 |
| `--reviewer <name>` | required by policy | reviewer name recording the rollback            |
| `--note <text>`     | none               | review note recorded with the rollback          |
| `--result <file>`   | none               | write the structured rollback JSON to this file |
| `--json`            | off                | print the rollback result as JSON               |

### `drift repair <project>`

Preview or apply a reviewed replacement target for an affected project step.

| Option                          | Default       | Meaning                                                                  |
| ------------------------------- | ------------- | ------------------------------------------------------------------------ |
| `--step <id>`                   | detected      | affected project step id                                                 |
| `--target <json>`               | none          | replacement target as a JSON object                                      |
| `--role <role>`                 | none          | shorthand target role, with `--name`                                     |
| `--name <name>`                 | none          | accessible name for `--role`, `--label` or `--heading`                   |
| `--label <name>`                | none          | shorthand label target                                                   |
| `--heading <name>`              | none          | shorthand heading target                                                 |
| `--selector <css>`              | none          | shorthand CSS selector target                                            |
| `--text <text>`                 | none          | shorthand text target                                                    |
| `--test-id <value>`             | none          | shorthand test id target                                                 |
| `--url <url>`                   | none          | replacement URL for a navigate step                                      |
| `--reason <text>`               | none          | reason for the repair                                                    |
| `--run <candidateRun>`          | none          | failed candidate run whose observed outcome explains the repair          |
| `--discover`                    | off           | inspect the current application state in Chromium for ranked candidates  |
| `--snapshot <file>`             | none          | discover ranked candidates from a saved repair snapshot JSON file        |
| `--original-snapshot <file>`    | none          | previous application snapshot used for context                           |
| `--snapshot-out <file>`         | none          | write the bounded sanitized repair snapshot used for discovery           |
| `--candidate <id>`              | none          | select a discovered candidate explicitly                                 |
| `--confirm-ambiguous`           | off           | confirm explicit selection of an ambiguous or lower-confidence candidate |
| `--allow-consequential-actions` | off           | allow prior discovery steps to perform consequential actions             |
| `--apply`                       | off           | write the repaired project and repair history                            |
| `--out <file>`                  | input project | output project path for `--apply`                                        |
| `--reviewer <name>`             | none          | reviewer name recorded in repair history                                 |
| `--result <file>`               | none          | write the structured repair result JSON to this file                     |
| `--json`                        | off           | print the repair result as JSON                                          |

### `drift repair-undo <project>`

Undo the most recently applied repair in place and append an undo record. Refuses stale projects
where newer edits happened after the repair.

| Option              | Default | Meaning                                         |
| ------------------- | ------- | ----------------------------------------------- |
| `--reviewer <name>` | none    | reviewer name recorded in repair history        |
| `--reason <text>`   | none    | reason for the undo                             |
| `--result <file>`   | none    | write the structured undo result JSON to a file |
| `--json`            | off     | print the undo result as JSON                   |

### `drift repair-history <project>`

Show the recorded apply and undo history for a project.

| Option   | Default | Meaning                          |
| -------- | ------- | -------------------------------- |
| `--json` | off     | print the repair history as JSON |

### `drift regenerate <run>`

Regenerate a repaired project, reusing unchanged scene frames when safe and falling back to full
replay when reuse cannot be proven safe.

| Option                   | Default  | Meaning                                                    |
| ------------------------ | -------- | ---------------------------------------------------------- |
| `--project <file>`       | required | repaired project file to regenerate                        |
| `--out <dir>`            | required | exact output run directory                                 |
| `--step <id>`            | none     | affected step id (repeatable)                              |
| `--session-state`        | off      | source run depends on session state; force a full replay   |
| `--app-revision <value>` | none     | application revision of the regenerated demonstration      |
| `--replace`              | off      | atomically replace an existing output directory            |
| `--plan-only`            | off      | print the dependency and reuse plan without recording      |
| `--result <file>`        | none     | write the structured regeneration result JSON to this file |
| `--json`                 | off      | print the regeneration result as JSON                      |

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

## `regenerate-presentation <run>`

```text
journey regenerate-presentation [options] <run>
```

Re-renders a recorded run with an edited project's presentation settings without starting a
browser. The edited project's steps must match the stored `demo.journey.json` steps; a step
change is refused with `presentation.steps-changed` because it changes recorded evidence, not
presentation. For step changes use `journey drift regenerate` or record a new run.

The source run is read-only. The command validates the source run files as untrusted input,
copies `timeline.json`, `frames.json` and the frame files byte-for-byte into a new run
directory, writes the edited project as `demo.journey.json`, records provenance in
`presentation-regeneration.json`, and re-exports the video with the edited theme, stage,
overlays, branding, cursor and presentation motion. No browser capture runs, and the export
cache is not used. The output run manifest copies the source recording config and replaces only
the run identity, video metadata and export timings.

| Option                | Default    | Meaning                                                  |
| --------------------- | ---------- | -------------------------------------------------------- |
| `--project <file>`    | required   | edited project file; its steps must match the source run |
| `--out <dir>`         | required   | exact output run directory                               |
| `--replace`           | off        | atomically replace an existing output directory          |
| `--format <format>`   | `mp4`      | `mp4`, `webm` or `gif`                                   |
| `--quality <quality>` | `balanced` | `draft`, `balanced` or `high`                            |
| `--json`              | off        | print the regeneration result as JSON                    |

The output directory must not be the source run, inside it, or contain it. If a run fails or is
cancelled, staging is removed and no partial output directory is left behind.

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
| `--preset <preset>`             | project stage             | `landscape`, `portrait` or `square` native capture preset    |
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

Without `--script`, the session needs a model: the same configured provider the planner uses (see
[AI providers and API keys](ai-providers.md)). Unless `--no-frames` is passed, each proposal sends
a screenshot of the desktop.
That model also locates an element in an extra screenshot when accessibility grounding cannot
resolve it; `--no-frames` disables that fallback too. A screenshot shows whatever is on screen and
leaves the machine; a click that no accessibility tree verifies needs confirmation and is denied
when unattended. `--fake --script` exercises the loop and the policy with no model and no real
desktop. See [agent session documents](../product/compatibility.md).

## `doctor [project]`

```text
journey doctor [project]
```

Checks the environment and prints `PASS` or `FAIL` for each item, with a fix hint on failure:

- Node.js LTS lines only: 22.13+, 24, or 26 (26 recommended).
- FFmpeg on `PATH`.
- `ffprobe` on `PATH`.
- Chromium for Playwright.
- The configured AI provider and endpoint, when one is selected (a malformed URL or an
  incomplete named provider fails with a fix hint; no key is printed).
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

| Variable                         | Meaning                                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------- |
| `JOURNEY_AI_PROVIDER`            | Named provider id (`openai-compatible` or a cloud adapter; see [AI providers](ai-providers.md)) |
| `JOURNEY_AI_BASE_URL`            | Endpoint base URL override, e.g. `https://api.example.com/v1`                                   |
| `JOURNEY_AI_API_KEY`             | Provider API key override; otherwise the selected provider's standard key variable is used      |
| `JOURNEY_AI_MODEL`               | Model id (or Azure deployment name), required for every provider                                |
| `JOURNEY_AI_ALLOW_INSECURE_HTTP` | Set to `1` to allow plaintext HTTP to a non-loopback endpoint                                   |
| `JOURNEY_AI_TIMEOUT_MS`          | Request timeout in milliseconds (default `30000`)                                               |
| `JOURNEY_AI_MAX_TOKENS`          | Maximum generated tokens (default `2000`)                                                       |

Without `JOURNEY_AI_PROVIDER`, all three of `BASE_URL`, `API_KEY` and `MODEL` must be set for the
generic OpenAI-compatible provider; otherwise Journey uses the deterministic planner and says so.
A named provider needs `JOURNEY_AI_MODEL`, an endpoint (its default or `JOURNEY_AI_BASE_URL`) and an
API key (`JOURNEY_AI_API_KEY` or its standard variable). Ambient cloud keys alone never select a
provider. A local endpoint is used the same way; the CLI reports whether the endpoint is local or
remote. Remote endpoints must use HTTPS - plaintext HTTP is accepted only for loopback
(`localhost`, `127.0.0.0/8`, `::1`) unless `JOURNEY_AI_ALLOW_INSECURE_HTTP=1` is set explicitly;
with that override the request and the API key are sent unencrypted. AI planning sends the
objective and the discovered application map to that endpoint - see
[Privacy and data handling](../product/privacy.md) and [AI providers and API keys](ai-providers.md)
for the exact contents and credential rules.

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
`presentation` size unless `--size` overrides it. The browser viewport is the project's
`presentation.captureViewport` when set (or the matching value from a recording `--preset`),
otherwise 1920x1080; the captured page is fitted into the stage without stretching.
