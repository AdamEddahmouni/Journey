# Compatibility promise

Journey is pre-1.0. This page states what a consumer of each Journey surface can rely on today,
what may still change, and what must happen before the v1 contract is frozen. It complements
[Compatibility and migration](compatibility.md) (platform and format support) and the
[deprecation policy](../engineering/deprecation-policy.md).

## Versioning

- Product versions follow Semantic Versioning `0.MINOR.PATCH`. Until 1.0, a breaking change moves
  the minor version and is recorded in `CHANGELOG.md` with an upgrade note.
- Project documents are versioned independently by `schemaVersion`. Browser projects use
  `schemaVersion: 1`; desktop projects use `schemaVersion: 2` with `kind: "desktop"`
  ([ADR 0009](../decisions/0009-desktop-project-schema.md)).
- Composition documents ([ADR 0006](../decisions/0006-multi-clip-composition.md)) are
  experimental, separate from projects, and carry no compatibility promise.

## Promises by surface

| Surface                                  | Promise while pre-1.0                                                                                                                   | Not promised pre-1.0                                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Browser project schema v1                | Additive optional fields stay in v1; existing projects remain valid; breaking changes need a new schema version and a migration note    | Newer optional fields on an older v1 reader are stripped when that reader re-saves                |
| Desktop project schema v2                | Distinct `kind: "desktop"`; playback data only, never re-executed OS actions; v1 readers reject it explicitly                           | New desktop features that require a breaking change will use a new schema version                 |
| CLI machine output (`--ci`, `--json`)    | One JSON document on stdout with `schemaVersion: 1`, `command`, `ok`, `exitCode`, `result` or `error`; additive result fields only      | Human-readable text, help layout, progress wording and log messages                               |
| CLI exit codes                           | `0` success, `1` runtime failure, `2` validation or usage error, `3` safety refusal; a killed process keeps the shell signal code       | Adding new non-zero codes without a changelog note                                                |
| Project protocol (`@journey/protocol`)   | Schema behaviour and exported parsers listed in [public API](../usage/api.md); additive exports only                                    | Removing or renaming an export between minor versions without a changelog note                    |
| Core engine (`@journey/core`)            | Documented functions and types used by the CLI and Studio                                                                               | Signatures may change between minor versions; `createJourneyClient()` is the stable SDK boundary  |
| Studio server (`@journey/studio/server`) | `createStudioServer` and `startStudioServer` entry points                                                                               | Internal HTTP routes are not a public API                                                         |
| MCP adapter                              | The four baseline tools and their closed input schemas; results are JSON text or `isError` results                                      | New tools, including record or execute operations; protocol revision may advance with negotiation |
| Run directory layout                     | `run.json`, `frames.json`, `timeline.json`, `demo.journey.json` and `frames/`; manifest fields keep their meaning, additive fields only | Cache internals, export file naming, pixel-identical replay across browser or FFmpeg versions     |

### CLI machine contract

`journey --ci <command>` never reads stdin and writes exactly one JSON document to stdout.
Progress and error messages go to stderr. The document's `schemaVersion` is `1`; new fields may
be added in a minor release, but existing fields keep their name and meaning. Artifact paths in
the result are absolute paths on the machine that ran the command. The `--json` option on
commands that support it follows the same additive rule for its documented fields. Exit codes
are part of the contract; see [the CLI reference](../usage/cli-reference.md#exit-codes).

### Project schema and migration

`parseProject` keeps enforcing browser v1 only. `parseAnyProject` and `anyProjectSchema` accept
browser v1 and desktop v2. `inspectProjectDocument` discriminates the format before version
migration, and `migrateProjectDocument` is deterministic, pure, never mutates its input and fails
without producing a partial document. The full detection table and the file-level migration
contract (backup, dry run, source preservation) are in
[the project format](../usage/project-format.md#format-detection).

### SDK boundary

`@journey/protocol` is the schema boundary and `@journey/core` is the shared engine. Because the
engine is pre-1.0, its raw exported signatures may change between minor versions; the CLI, Studio
and the SDK facade are the supported interfaces. The SDK facade `createJourneyClient()` wraps
`validateProject`, `plan`, `record` and `exportRun` with plain result objects and a typed
`JourneySdkError` (`code: 'invalid-project' | 'aborted'`) for invalid input and cancellation;
optional drivers exist for tests and embedding. Its surface
falls under this promise: breaking changes follow the deprecation rule above and the standalone
consumer in `examples/sdk-consumer` typechecks against the built package. Compatibility against
the last published package (0.2.x, which predates the SDK) starts with the 0.3.0 release.

### MCP adapter

The MCP adapter exposes four bounded tools as its baseline:
`journey_inspect_project`, `journey_validate_project`, `journey_plan` and `journey_export_run`.
Their names, closed input schemas and error convention (an `isError` tool result, not a protocol
error) are stable. Adding an optional argument is a minor change; removing or renaming a tool or
argument is a breaking change. No record, browser-control, shell or credential tool is added
without an accepted decision record covering scope, action review, limits and cancellation tests;
see the [decision records](../decisions/README.md) (ADR 0011, MCP tool scope).

### What is never promised

- A replay is not pixel-identical to the original recording. Replay fidelity is bounded by the
  documented tolerance, not by byte equality.
- Human-readable CLI output, Studio visual layout and generated documentation wording may change
  in any release.
- Experimental surfaces (`journey compose`, the desktop agent shell and its sessions) may change
  without a major version.
- Platform support is dated evidence in [compatibility.md](compatibility.md), not a guarantee for
  every OS, browser or hardware combination.

## Breaking-change procedure

1. Record the problem, the alternatives and the chosen change in an issue or decision record.
2. Add or update fixtures for the old and new formats before changing readers.
3. For a project-schema breaking change, use the next free `schemaVersion`, classify documents
   before migration, ship a deterministic migration and keep the source on failure.
4. Update the changelog, the CLI reference, the project format and this promise in the same
   change.
5. Deprecations follow the [deprecation policy](../engineering/deprecation-policy.md) and name the
   release that removes the old behaviour.

## Freezing v1.0: required migration rehearsal

The v1 compatibility promise is frozen only after a recorded rehearsal proves it:

1. **Fixtures** exist for every supported project and format, and open, save, reopen and
   re-export pass for each of them.
2. **Migration** dry run, backup, restore on failure and unsupported-version errors are exercised
   against those fixtures, including a malformed document and a future `schemaVersion`.
3. **Consumers**: one external TypeScript consumer of the SDK and the MCP adapter pass their
   compatibility checks against the last supported package.
4. **CLI contract**: golden tests verify the `--ci` JSON envelope, result fields and exit codes
   for success, validation failure, safety refusal and runtime failure.
5. **Evidence**: the rehearsal record links the exact commit, fixture revision, commands and
   results. Until that record exists, the promise above remains a pre-1.0 commitment and a 0.x
   minor release may still adjust it with a changelog note.
