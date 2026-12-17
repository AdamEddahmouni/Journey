---
name: journey-mcp
description: Use Journey's MCP adapter from a coding agent - inspect, validate, plan and re-export product demonstrations through the journey_* tools. Load when the client exposes journey_* tools, when asked to prepare or check a Journey demo, or when wiring Journey into an agent workflow.
---

# Journey MCP

Journey serves four bounded tools over stdio (`journey mcp`, MCP revision `2024-11-05`). It never
exposes raw browser control, shell access or credentials.

| Tool                       | Arguments                                  | Use it to                                                          |
| -------------------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| `journey_inspect_project`  | `path`                                     | Summarize a project (name, target, presentation, steps, scenes)    |
| `journey_validate_project` | `path`                                     | Validate the schema and the semantic action rules before recording |
| `journey_plan`             | `url`, `goal?`, `maxSteps?` (1-100)        | Discover a local app and plan deterministically                    |
| `journey_export_run`       | `runDir`, `format?` (`mp4`, `webm`, `gif`) | Re-compose an existing recording                                   |

## Working rules

1. Validate before exporting: call `journey_validate_project` and treat `valid: false` as a stop.
2. `journey_plan` only accepts `http`/`https` URLs, opens a local browser and sends nothing off the
   machine. Keep the goal under 500 characters and concrete ("show the pricing section").
3. `journey_export_run` needs a run directory produced by a recording. It reuses the stored
   presentation unless a format is given; GIF is bounded to 1280x720 at 20 fps.
4. Tool failures arrive as results with `isError: true` and a message - read the message, do not
   retry blindly. Unknown tools are protocol errors (`-32602`).
5. Arguments are a closed set: an undocumented argument is rejected. Paths resolve against the
   server's working directory.
6. Check the configured server with `journey doctor` first when a call fails for environmental
   reasons (Chromium, FFmpeg).

## Client configuration

```json
{
  "mcpServers": {
    "journey": {
      "command": "node",
      "args": ["<repo>/apps/cli/dist/bin.js", "mcp"],
      "cwd": "<repo>"
    }
  }
}
```

OpenCode configures MCP servers under `mcp.servers` in `opencode.jsonc`; use the same command,
arguments and working directory. See `docs/usage/mcp.md` for the full reference.

## Boundaries

The adapter cannot click in a browser, run commands, read arbitrary files or handle credentials.
If a task needs recording, run `journey record <project>` (or Studio) yourself; the MCP surface
stops at plan and export.
