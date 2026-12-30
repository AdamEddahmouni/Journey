# SDK and automation guide

`@journey/sdk` is Journey's public programmatic interface. It wraps the shared
engine in `@journey/core` and `@journey/protocol` with a bounded surface for
validation, deterministic planning, recording, export, failure diagnostics,
baselines, drift, reviewed repair, selective regeneration, batch runs and watch
workflows. It adds typed progress events, cancellation and explicit
confirmations for state-changing operations.

All packages are workspace packages in this repository; nothing is published
to a registry yet. The SDK is model-free: it does not expose AI provider
configuration, credentials handling, raw browser control or shell access.

### Distribution strategy

`@journey/sdk` deliberately keeps `"private": true` as a publish guard. Local
tarballs are fully supported: `pnpm --filter @journey/sdk pack` runs the
prepack export check and produces a package with `dist` and TypeScript
declarations. Public npm publication needs a separate
maintainer decision on the public name, scope ownership, trusted publishing
and release authorization, so no publish workflow is enabled. The SDK is not
part of the aggregate `journey-demo` npm tarball.

## Build and import

```sh
pnpm --filter @journey/protocol --filter @journey/core --filter @journey/sdk run build
```

```ts
import { createJourney } from '@journey/sdk';

const journey = createJourney({
  runsDir: 'artifacts/runs', // optional default for record
  baselineDir: 'drift-baseline', // optional default for drift
});

const capabilities = journey.capabilities();
const validation = journey.validateProject(exampleProject);
const plan = await journey.plan({ url: 'http://localhost:3000/', goal: 'Show checkout' });
```

The package API version is exported as `SDK_API_VERSION` (`1`). Additive
changes stay within major version 1; incompatible changes bump it. `@journey/sdk`
is pre-1.0, like the engine it wraps. See [Public API](api.md) for the package
layout and stability policy.

## Operations

| Area         | Methods                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| Discovery    | `capabilities()`                                                                                                 |
| Validation   | `validateProject(input, options?)`, `validateProjectFile(path, options?)`                                        |
| Planning     | `plan(request)`                                                                                                  |
| Recording    | `record(projectOrPath, options?)`                                                                                |
| Export       | `exportRun(runDir, options?)`, `listRuns(outputDir)`                                                             |
| Diagnostics  | `describeFailure(error, context)`, `planRecovery(failure)`                                                       |
| Batch        | `batch.loadConfig(path)`, `batch.record(path, options?)`                                                         |
| Watch        | `watch(options)`                                                                                                 |
| Baselines    | `drift.createBaseline`, `drift.readBaseline`, `drift.history`, `drift.compare`, `drift.accept`, `drift.rollback` |
| Repair       | `drift.previewRepair(project, options)`, `drift.applyRepair(path, options)`                                      |
| Regeneration | `drift.planRegeneration(options)`, `drift.regenerate(options)`                                                   |

Every operation returns plain JSON-serializable objects suitable for logs or
CI reports.

### Export boundary and typed results

The only package export is the root `@journey/sdk` entry (`exports["."]`) with
ESM JavaScript and generated TypeScript declarations. Internal modules, test
files and subpath imports are not exported. `pnpm --filter @journey/sdk run
check:exports` (also the package `prepack` hook) verifies the manifest paths,
declaration file, runtime export list and documented type inventory before a
tarball is created.

Runtime exports are `createJourney`, `SDK_API_VERSION`, `SdkError`,
`SdkValidationError`, `SdkConfirmationError`, `SdkCancelledError`, `isSdkError`,
the protocol constants and schema helpers (`ACTION_NAMES`,
`DESKTOP_PROJECT_VERSION`, `PRESENTATION_PRESETS`, `SCHEMA_VERSION`,
`projectSchema`) and the core constants (`CORE_VERSION`, `RUN_FAILURE_CODES`,
`RUN_FAILURE_STAGES`, `VIDEO_FORMATS`). Type-only exports include `Journey`,
`JourneyOptions`, `SdkEvent`, every `Sdk*Options`/`Sdk*Result` type, the public
protocol and core result types, `SdkErrorCode`, `SdkErrorJSON` and the typed
result map `SdkOperationResults` with `SdkResultFor<K>` for looking up a result
by operation name.

### Capability discovery

`journey.capabilities()` reports the API version, core and protocol versions,
supported Node.js line, video formats, themes, presentation presets, drift,
batch and watch support, the safety boundaries and whether Playwright Chromium
is installed. It never exposes raw browser or shell control, credentials or
model providers. `operations.planning` is always
`{ modes: ['automatic', 'manual'], modelFree: true, aiProviders: false }`.

### Validation

`validateProject` checks the browser schemaVersion 1 schema and the same
semantic rules as the engine: approved origins, blocked consequential actions,
sensitive inputs, step bounds, keyframes and supported presentation stages.
It returns `{ valid, project, schemaIssues, issues }` without throwing on
invalid input. Schema version 2 desktop projects are playback data and are
rejected by every browser run operation. `validateProjectFile` reads one JSON
file (bounded to 8 MiB) and validates it.

### Planning

`plan` supports deterministic `automatic` planning (the default) and explicit
`manual` steps. It accepts `goal`, `exclude`, page and step budgets, an existing
`discovery`, the opt-in `noSideEffects` guard and its `allowRequests` entries,
and an authorized local `storageState` file. Non-http(s) URLs and URLs with
credentials are refused. Passing an `ai` option is refused instead of ignored:
use the CLI with explicit provider configuration for AI planning. The result
is `{ result, modelFree: true }`.

### Recording and export

`record` accepts a browser schemaVersion 1 project object or JSON file path. A
`preset` (`landscape`, `portrait` or `square`) applies the native stage and
capture viewport before recording. Options map to the engine: `outputDir`,
`headed`, `theme`, `pace`, `viewport`, `deviceScaleFactor`,
`allowConsequentialActions` (default blocked), `noSideEffects`,
`allowRequests`, `storageState`, `skipExport`, `appRevision`, `fixtureSeed`,
`signal` and `onEvent`. `outputDir` falls back to `createJourney({ runsDir })`.

`exportRun` re-composes an existing run into MP4, WebM or GIF with optional
quality, theme, stage, frame rate, cache, timings and progress callbacks. It
returns `{ outputPath, format, cacheHit, timings? }`. `listRuns(outputDir)`
returns validated run manifests, newest first.

### Failure diagnostics

`describeFailure(error, context)` maps any thrown error to the engine's bounded,
redacted `RunFailure` (`code`, `stage`, `message`, `retryable`,
`dispatchUncertain`, `ambiguous`, `priorInteractions`, optional failed step and
candidate descriptions). URLs lose credentials and query values, local
absolute paths, secrets, emails and markup are redacted.

`planRecovery(failure)` returns the safe recovery options and blocked actions.
An ambiguous target is never executed automatically. When earlier completed
steps may have changed the application, or an older record does not say they
did not, a plain retry is blocked and only an explicit confirmed fresh replay
is offered.

### Drift, repair and regeneration

- `drift.createBaseline(runDir, options?)` creates a baseline; it refuses to
  overwrite an existing baseline.
- `drift.compare(runDir, options?)` compares semantically and returns
  `{ comparison, baselineDir, reportPath }`; set `reportDir` to write the
  self-contained CSP-safe HTML report and its assets.
- `drift.accept(runDir, options)` replaces the reviewed baseline. It requires
  a non-empty `reviewer` and `confirmReplace: true`. The previous baseline and
  a review record are kept for rollback.
- `drift.rollback(options)` restores the previous baseline and requires
  `confirmRollback: true`.
- `drift.previewRepair(projectOrPath, options)` builds a validated repair
  proposal with a unified diff and writes nothing.
- `drift.applyRepair(projectPath, options)` writes to an explicit `outPath` and
  requires `confirmWrite: true`. It keeps a backup when replacing a file and
  appends repair history.
- `drift.planRegeneration(options)` returns the deterministic reuse/recapture
  plan without recording. `drift.regenerate(options)` recaptures only scenes
  whose dependencies are proven independent and falls back to full replay when
  they are not. `replace: true` requires `confirmReplace: true`. Use
  `planOnly: true` for a no-write preview.

### Batch and watch

`batch.record(configPath, options?)` loads a batch config, records its items
with bounded concurrency and returns `{ config, report }`, where `report` is
the ordered `BatchReport` with `completed`, `failed`, `skipped` counts and one
bounded, redacted result per item. A per-item failure does not stop the batch.

`watch(options)` watches the batch config, referenced project files and
optional `watchPaths`, debounces bursts and runs one batch cycle at a time. It
returns `{ close(), watchedDirectories(), closed, cycleCount }`. `close()`
closes the watchers, aborts the active cycle and waits for recording cleanup;
an `AbortSignal` closes it too. Watch paths that overlap any recording output
directory are refused to prevent feedback loops. `runOnStart: false` skips the
initial cycle. An invalid initial config or overlapping watch path throws
synchronously; errors from later config edits are reported through `onError`.
Use batch.record for deterministic one-shot CI jobs; watch is a long-running
local workflow.

## Safety boundaries and confirmations

- Browser run operations accept schemaVersion 1 projects only. Desktop
  schemaVersion 2 projects are playback data and stay in Studio.
- Navigation stays inside the project target's approved origin; validation
  can check additional explicit approved origins.
- Consequential actions stay blocked by default. Passing
  `allowConsequentialActions: true` is explicit and is never a default.
- The no-side-effects request guard is opt-in (`noSideEffects`), with explicit
  `allowRequests` entries in `METHOD origin/path` form.
- An authorized `storageState` file stays local and is never written into a
  project, manifest or event. Session contents are not exposed by the SDK.
- Baseline replacement, rollback, project repair and replacement regeneration
  require their explicit confirmation field. Omitting it raises
  `SdkConfirmationError` with code `confirmation-required` before any write.
- The SDK exposes no raw browser session, arbitrary shell execution, filesystem
  listing or credentials API. It also adds no MCP tools; the
  [MCP adapter](mcp.md) keeps its four bounded operations.

## Errors and input validation

All SDK-raised errors extend `SdkError` and expose a stable `code`, an optional
bounded `details` object and `toJSON()` output that never includes `cause`:

| Class                  | Code(s)                                                                                                                 | When                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `SdkValidationError`   | `config`, `invalid-option`, `invalid-options`, `invalid-request`, `invalid-signal`, `invalid-url`, `unsupported-option` | Invalid caller input, configuration, URL, option or signal before work starts |
| `SdkConfirmationError` | `confirmation-required`                                                                                                 | State-changing operation lacks explicit confirmation                          |
| `SdkCancelledError`    | `cancelled`                                                                                                             | AbortSignal was aborted before or during an operation                         |
| `SdkError`             | Project and watch codes such as `project.invalid`, `project.not-found`, `watch.output-overlap`                          | Project-file and watch-overlap failures                                       |

`isSdkError(value)` recognizes SDK-raised errors across realms. `createJourney`
validates its options strictly: only `runsDir` and `baselineDir` are accepted,
both must be non-empty strings when provided, and unknown keys (including
provider or credential settings) raise `invalid-options`. Option objects,
`AbortSignal` values, watch paths, debounce values and concurrency are checked
before work begins; an invalid signal raises `invalid-signal`. Provider
configuration in the environment never changes capability discovery or makes
the deterministic planner contact an external service. `ai`, `provider`,
`providers`, `model`, `apiKey` and `baseUrl` request options are refused with
`unsupported-option`.

## Cancellation and progress events

Operations that can take time (`plan`, `record`, `exportRun`, `batch.record`,
`watch`, `drift.regenerate`) and baseline create/compare/accept/rollback and
repair apply accept `onEvent`; pure preview, read and plan calls emit none.
Events are bounded JSON objects:

```ts
type SdkEvent =
  | { type: 'start'; operation; timestamp; itemId?; message? }
  | { type: 'progress'; operation; timestamp; itemId?; message; fraction? }
  | { type: 'complete'; operation; timestamp; itemId?; elapsedMs; message? }
  | { type: 'error'; operation; timestamp; itemId?; message; code? };
```

`operation` is a stable name such as `record`, `export`, `batch`, `watch`,
`drift.regenerate` or `drift.baseline.compare`. Messages and ids are bounded
and redacted. Listener exceptions are ignored so a progress callback cannot
change an operation's outcome. Batch item progress carries `itemId`. `fraction`
is present only when the engine reports a completion fraction.

The long-running operations (`plan`, `record`, `exportRun`, `batch.record`,
`watch`, `drift.regenerate`) accept an `AbortSignal`. An already-aborted signal
rejects with `SdkCancelledError` code `cancelled` before work starts and emits
no progress events; a non-signal value raises `invalid-signal`. The signal is
passed through to the engine so in-flight browser capture, export and
regeneration stop and clean up, and an error caused by aborting the signal is
normalized to `SdkCancelledError`. For watch, aborting the signal or calling
`close()` closes the watcher and waits for cleanup without reporting the
intentional stop through `onError`. Baseline and repair calls are file-only and
do not take a signal.

## Machine-readable results and CI

Every result is a plain object, so a small runner can print one JSON document
and exit non-zero on `ok: false` or a thrown error. A typical headless job is:

```yaml
- run: pnpm install --frozen-lockfile
- run: pnpm --filter @journey/protocol --filter @journey/core --filter @journey/sdk run build
- run: node my-journey-job.mjs > journey-result.json
```

For a complete workflow example, see
[`.github/workflows/sdk-consumer.yml`](../../.github/workflows/sdk-consumer.yml).
It installs the locked workspace, sets up Playwright Chromium and FFmpeg, runs
`scripts/check-sdk-consumer.mjs --record`, and uploads the JSON report. It uses
no secrets, paid services or external model providers. Recorded output and
reports should be written under `artifacts/`, which is gitignored.

Container notes: use a Node.js line from `engines.node` (`^22.13.0 || ^24.0.0
|| ^26.0.0`, Node 26 recommended), install Playwright Chromium and system
libraries, and install FFmpeg for any capture/export work. The SDK itself adds
no native build step beyond the workspace dependencies. The model-free paths
work with no network access except loopback to the target application.

## Packaging and independent consumer example

[`examples/sdk-consumer`](../../examples/sdk-consumer/README.md) is a separate
package with its own `package.json`, `index.mjs` and `headless.mjs`. It imports
the packed `@journey/sdk` from a temporary directory outside the workspace:

```sh
# Pack, install into an isolated temp consumer and run the static example
node scripts/check-sdk-consumer.mjs

# Also run the real headless Chromium recording + MP4 export example
node scripts/check-sdk-consumer.mjs --record --report artifacts/sdk-consumer/report.json
```

The script builds the three packages, packs their tarballs (the SDK prepack
hook verifies its export boundary and declarations), installs them with pnpm
using local overrides, and verifies capability discovery, validation, failure
diagnostics, repair preview, structured error classes and (with `--record`) a
completed MP4. It also checks that the installed package contains its
package manifest and declaration files, keeps `private: true`, and type-checks a standalone
TypeScript consumer against the packed declarations with strict mode and
`skipLibCheck` disabled. The committed example's own commands (`pnpm install`,
`node index.mjs`, `node headless.mjs`) work after packing the tarballs into its
gitignored `vendor/` directory; the example README shows the commands and the
current `0.5.0` tarball names.

## Limits

- Two SDK calls run independently; the SDK does not add a global mutex across
  callers sharing a baseline or project file. Serialise concurrent baseline
  writes and repair applies in the caller.
- The SDK runs in-process. It is not a network service and adds no
  authentication, multitenancy or sandbox boundary.
- Live AI provider qualification, desktop schemaVersion 2 execution and
  private platform/Blood work are not part of this surface.
- The aggregate `journey-demo` npm distribution still stages the CLI, Studio,
  core and protocol packages. `@journey/sdk` stays `private: true` and is not
  included; publishing a public SDK package requires an explicit maintainer
  decision and release authorization.
- A publishable name check against the public npm registry has not been done;
  the local `@journey/sdk` name is the workspace identity, not a registry
  reservation.
