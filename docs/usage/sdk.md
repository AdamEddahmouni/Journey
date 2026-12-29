# Programmatic SDK

`createJourneyClient()` is the supported programmatic entry point in `@journey/core`. It accepts
plain values, returns plain results and does not launch a browser for validation or planning.

```ts
import { createJourneyClient } from '@journey/core';

const client = createJourneyClient();

const check = client.validateProject(projectJson);
if (!check.ok) {
  for (const issue of check.issues)
    console.error(`${issue.severity} ${issue.code}: ${issue.message}`);
}

const plan = await client.plan({ url: 'http://localhost:3000', goal: 'Show the onboarding flow' });
const result = await client.record(projectJson, {
  outputDir: 'artifacts/runs',
  theme: 'dark',
  pace: 'normal',
});
```

## Methods

| Method                          | Returns                 | Notes                                                                                                                 |
| ------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `validateProject(projectInput)` | `{ ok, issues }`        | Parses the project document, then runs the same semantic validation as the CLI                                        |
| `plan(input)`                   | `Promise<PlanResult>`   | Defaults to the deterministic `automatic` planner; accepts `url`, `goal`, `maxSteps`, `signal` and other plan options |
| `record(projectInput, options)` | `Promise<RecordResult>` | Runs preflight, validation, safety checks and recording; returns the run directory and video path                     |
| `exportRun(runDir, options?)`   | `Promise<string>`       | Re-composes an existing run with a different theme or format and returns the video path                               |

Validation issues carry `code`, `severity` (`error` or `warning`) and `message`. Schema failures
are reported as `schema-invalid` issues instead of thrown errors from `validateProject`. `record`
throws a `JourneySdkError` with code `invalid-project` for an invalid project before any run
directory is created. A pre-aborted or cancelled plan, record or export throws `JourneySdkError`
with code `aborted`; other engine failures propagate unchanged. Import the class from
`@journey/core` (`import { JourneySdkError } from '@journey/core'`).

Recording options are the same as the CLI: `outputDir` is required; `theme`, `pace`,
`skipExport`, `signal`, `storageState`, `noSideEffects`, `allowRequests`, `allowConsequentialActions`
and `onProgress` are optional. Paths resolve against the current working directory. Abort an
in-flight recording with an `AbortSignal`; the run is marked `cancelled` and cleaned up.

The facade does not plan with an AI provider unless `plan` receives explicit AI input, does not
read or write session secrets, and exposes no raw browser control. The [MCP decision record](../decisions/0011-mcp-tool-scope.md)
explains why an MCP `record` tool is not part of this surface. The stability rules for exports are
in [the compatibility promise](../product/compatibility-promise.md).

A standalone typecheck example lives in [`examples/sdk-consumer`](../../examples/sdk-consumer/README.md).
