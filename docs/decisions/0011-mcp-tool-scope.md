# 0011 - MCP tool scope and the record-tool gate

- Status: accepted
- Date: 2026-12-28
- Supersedes: none
- Superseded by: none

## Context

Issue #10 proposes an MCP server that exposes plan and record tools. The optional adapter added in
v0.2.0 deliberately exposes four bounded operations over stdio:
`journey_inspect_project`, `journey_validate_project`, `journey_plan` and `journey_export_run`.
It has no raw browser control, no arbitrary shell or filesystem access and no credential handling.
Its project readers accept browser schema version 1 only, and planning always uses the
deterministic planner.

A `record` tool would run a real browser, create frames and video on disk, and could be pointed at
an arbitrary local application. An MCP client is often an autonomous agent, so a careless tool
could let a model start recordings, write large files or act on pages without a person reviewing
the plan. Meanwhile, the existing four tools already cover inspection, validation, deterministic
planning and re-export, which are the operations a coding agent needs to maintain a demo project.

## Decision

Keep the four existing MCP tools as the stable baseline. Do not add a record or execute tool now.
Any proposal to add `record` must first satisfy all of the following gates:

1. **Explicit scope**: a written tool schema with closed arguments (project path limited to the
   workspace, output directory, bounded format/fps/size), and a documented maximum run time and
   disk budget.
2. **Action review**: the plan is validated through the shared semantic boundary and the caller
   receives a summary of actions and approved origins before recording starts; a separate
   two-step approval token is required to start the run.
3. **Limits**: bounded output size, disk-space preflight, cancellation through the client's
   `notifications/cancelled` or an equivalent explicit stop signal, cleanup of a cancelled run,
   and no record under a server started without an explicit opt-in flag.
4. **Cancellation and safety tests**: automated tests for approval, refusal of consequential
   actions, cancellation during capture and export, timeout, unapproved origins and a fork or
   untrusted client that must not gain write or credential access.
5. **Privacy review**: recordings stay local, session files are never accepted by the tool, and
   the result reports artifact paths only inside the configured output directory.

Until those gates are met and reviewed, the MCP adapter stays a read/plan/export helper. The tool
schemas remain closed objects; an unknown argument is refused rather than ignored.

## Consequences

- Coding agents can inspect, validate, plan and re-export demos over MCP without any new browser
  or filesystem authority. Journey's default workflow remains the CLI or Studio, where a person
  confirms recording.
- Users who want an agent to record a demo use `journey --ci record` (or `journey generate --yes`)
  in a sandboxed workflow where the command, output directory and permissions are explicit, not an
  MCP tool.
- Adding `record` later is a new decision that references this ADR and demonstrates every gate;
  it is not an incremental argument change to an existing tool.
- The compatibility promise for the MCP surface stays small: four tool names, closed schemas and
  `isError` results. New tools or arguments follow the breaking-change procedure in
  [the compatibility promise](../product/compatibility-promise.md).
