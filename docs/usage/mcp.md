# MCP adapter

`journey mcp` is an optional, narrow Model Context Protocol server over stdio. It lets an MCP
client inspect, validate, plan and re-export Journey work without exposing raw browser control,
arbitrary shell or filesystem access, or credentials. Journey works fully without it.

The adapter speaks newline-delimited JSON-RPC 2.0 and implements MCP protocol revision
`2024-11-05` with the `tools` capability. Stdout belongs to the protocol; human notices go to
stderr.

## Run it

```sh
pnpm journey mcp
# or directly
node apps/cli/dist/bin.js mcp
```

A typical MCP client configuration (paths are local to your machine):

```json
{
  "mcpServers": {
    "journey": {
      "command": "node",
      "args": ["C:/Users/you/journey/apps/cli/dist/bin.js", "mcp"],
      "cwd": "C:/Users/you/journey"
    }
  }
}
```

Relative tool paths resolve against the server's working directory.

## Tools

| Tool                       | Arguments                              | What it does                                                                   |
| -------------------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| `journey_inspect_project`  | `path`                                 | Read a project and summarize name, target, presentation, step count and scenes |
| `journey_validate_project` | `path`                                 | Validate against the protocol schema and semantic action rules                 |
| `journey_plan`             | `url`, `goal?`, `maxSteps?`, `engine?` | Discover a local web app and plan deterministically                            |
| `journey_export_run`       | `runDir`, `format?`                    | Re-compose an existing run into `mp4`, `webm` or `gif`                         |

Notes:

- `journey_plan` accepts only `http`/`https` URLs, caps `goal` at 500 characters and `maxSteps` at
  1-100. It opens a local browser; no data leaves the machine. It always uses the deterministic
  planner. `engine` defaults to Chromium; `auto` and `blood` are experimental (ADR 0011). Blood
  attaches only to a loopback CDP endpoint, and an unreachable explicit `blood` request is an
  error. The tool result reports `browserEngine`, `browserEngineRequested` and `browserEngineReason`.
- `journey_inspect_project` and `journey_validate_project` accept browser `schemaVersion` 1
  projects only. A schema version 2 desktop project is rejected by schema validation; edit and
  export it in Studio.
- `journey_export_run` requires an existing run directory. Without `format`, the run's stored
  presentation is reused and MP4 is produced.
- Tool results are JSON text content. Tool errors are returned as `isError` results with the
  message, not as protocol errors.

## Bounds

The adapter exposes exactly these four operations. It cannot click in a browser, run shell
commands, or handle authentication credentials. Its file access is limited to reading the project
file it is given and the run directory being exported.
