# Public API and package entry points

Journey is a pnpm workspace. Nothing is published to a registry yet; the packages are consumed
from the checkout. All packages are ESM (`"type": "module"`) and require Node.js LTS lines only:
22.13+, 24, or 26 (26 recommended).

| Package             | Entry point              | Resolves to                             |
| ------------------- | ------------------------ | --------------------------------------- |
| `@journey/protocol` | `@journey/protocol`      | `packages/protocol/dist/index.js`       |
| `@journey/sdk`      | `@journey/sdk`           | `packages/sdk/dist/index.js`            |
| `@journey/core`     | `@journey/core`          | `packages/core/dist/index.js`           |
| `@journey/studio`   | `@journey/studio/server` | `apps/studio/dist-server/server/app.js` |
| `@journey/cli`      | `bin: journey`           | `apps/cli/dist/bin.js`                  |

Build them with `pnpm build` before importing.

## `@journey/protocol`

The versioned project and action schema. This is the compatibility boundary between interfaces.

```ts
import {
  SCHEMA_VERSION,
  ACTION_NAMES,
  ARIA_ROLES,
  projectSchema,
  parseProject,
  safeParseProject,
  desktopProjectSchema,
  anyProjectSchema,
  parseAnyProject,
  safeParseAnyProject,
  DESKTOP_PROJECT_VERSION,
  stepSchema,
  targetSchema,
  motionSchema,
  presentationSchema,
  DEFAULT_PRESENTATION,
  type JourneyProject,
  type JourneyStep,
  type ElementTarget,
  type Presentation,
} from '@journey/protocol';
```

`parseProject(input)` throws on invalid schema version 1 browser input; `safeParseProject(input)`
returns a `{ success, data | error }` result for UI and CLI validation flows. `parseAnyProject` and
`anyProjectSchema` accept both v1 browser and v2 desktop projects; use them only where both are
valid, as Studio does when opening, importing or saving projects. The CLI project commands and MCP
project tools keep the v1-only `parseProject` boundary. See
[Project format](project-format.md#reader-support). The exported schemas are Zod schemas, so they
compose with `zod` in your own validation.

## `@journey/sdk`

The public programmatic interface: a bounded, model-free facade over the engine for validation,
deterministic and manual planning, recording, export, failure diagnostics, baselines, drift,
reviewed repair, selective regeneration, batch runs and watch workflows. It adds explicit
confirmations for state-changing operations, typed progress events and cancellation. It does not
expose AI providers, credentials handling, raw browser control or shell access.

```ts
import { createJourney } from '@journey/sdk';

const journey = createJourney({ runsDir: 'artifacts/runs', baselineDir: 'drift-baseline' });
const capabilities = journey.capabilities();
const validation = journey.validateProject(project);
const recording = await journey.record(project, { onEvent: (event) => console.error(event) });
const exported = await journey.exportRun(recording.runDir, { format: 'mp4' });
```

See the [SDK and automation guide](sdk.md) for the operation reference, safety boundaries,
events, cancellation, drift and watch workflows, the independent consumer example and the
headless CI workflow.

## `@journey/core`

The shared engine: discovery, planning, execution, motion, capture, replay, presentation,
sessions, safety and validation.

```ts
import {
  CORE_VERSION,
  discover,
  DEFAULT_EXPLORER_OPTIONS,
  plan,
  planDeterministic,
  interpretGoal,
  aiProviderFromEnv,
  describeAiEndpoint,
  Actor,
  presentProject,
  previewProject,
  recordProject,
  exportRun,
  listRuns,
  validateProject,
  assertValidProject,
  saveAuthorizedSession,
  validateStorageState,
  createSafetyPolicy,
} from '@journey/core';
```

Grouped by module:

| Module         | Representative exports                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `explorer`     | `discover`, `DEFAULT_EXPLORER_OPTIONS`, `DiscoveryResult`, view/section types                                                         |
| `director`     | `plan`, `planDeterministic`, `planWithAi`, `interpretGoal`, `aiProviderFromEnv`                                                       |
| `actor`        | `Actor`, `AmbiguousTargetError`, `AMBIGUOUS_TARGET_CODE`, `HiddenControlError`, `RecoveryDecision`, `describeTarget`, `normalizeName` |
| `motion`       | `planCamera`, `planCursor`, `motionProfileForPace`, `clickRipples`                                                                    |
| `capture`      | `startFrameCapture`, `composeVideo`, `VIDEO_FORMATS`, `GIF_LIMITS`                                                                    |
| `replay`       | `recordProject`, `previewProject`, `exportRun`, `listRuns`, `CAPTURE_VIEWPORT`                                                        |
| `presentation` | `presentProject`, `PresentationOptions`, `PresentationOutcome`                                                                        |
| `session`      | `saveAuthorizedSession`, `validateStorageState`                                                                                       |
| `browser`      | `newJourneyContext`, `JOURNEY_CONTEXT_OPTIONS`                                                                                        |
| `safety`       | `createSafetyPolicy`, `isPotentiallyDestructive`, `SafetyError`                                                                       |
| `validation`   | `validateProject`, `assertValidProject`, `validateSteps`                                                                              |

Behaviour is documented in [Architecture overview](../architecture/overview.md) and the usage
guides. Engine internals are not a stability promise; `@journey/protocol` is.

## `@journey/studio/server`

```ts
import { createStudioServer, startStudioServer } from '@journey/studio/server';

const app = await createStudioServer({ port: 0, logger: false });
const handle = await startStudioServer({ port: 4317, openBrowser: false });
```

`createStudioServer` builds the Fastify API without listening (useful for tests and embedding);
`startStudioServer` listens, optionally opens the browser, and returns a handle with `url`, `app`
and `close`. Options include `port`, `host`, `runsDir`, `projectsDir`, `uiDir`, `logger` and
`openBrowser`. The HTTP routes are internal to the bundled UI and are not a stable public API.

## CLI

`@journey/cli` is an executable, not a library. From the repository root, `pnpm journey <command>`
runs the built binary. See the [CLI reference](cli-reference.md).

## Stability

- `@journey/protocol`: the project format is versioned by `schemaVersion`. Additive optional
  fields stay within browser version 1; breaking browser changes require a new version and a
  migration note. Version 2 is the desktop project schema (ADR 0009); v1 readers reject it.
- `@journey/sdk`: `SDK_API_VERSION` versions the public surface (currently 1). Additive options
  and methods stay within the major version; the underlying engine remains pre-1.0.
- `@journey/core`: the exported functions are used by the CLI and Studio, but the engine is
  pre-1.0 and signatures may change between minor versions.
- `@journey/studio`: only the `./server` entry point is exported.
