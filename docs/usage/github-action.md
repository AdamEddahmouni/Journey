# Record a demo in GitHub Actions

Journey provides a composite action at [`.github/actions/journey-record`](../../.github/actions/journey-record/action.yml)
and a manual workflow at [`.github/workflows/record-demo.yml`](../../.github/workflows/record-demo.yml).
Both run on `ubuntu-latest`, need only `contents: read`, use pinned action commits and never read
repository secrets.

## Composite action

The action installs Node.js 22, ensures the published `@journey/demo` CLI and Chromium are ready,
records one project and uploads the runs directory as an artifact.

| Input           | Required | Default             | Meaning                                       |
| --------------- | -------- | ------------------- | --------------------------------------------- |
| `project`       | yes      | none                | Project file path in the workspace to record  |
| `out`           | no       | `artifacts/journey` | Runs directory for the recorded run and video |
| `theme`         | no       | none                | Optional theme override (`light` or `dark`)   |
| `version`       | no       | `latest`            | npm version or dist-tag of `@journey/demo`    |
| `artifact-name` | no       | `journey-demo-run`  | Artifact name when upload is enabled          |
| `upload`        | no       | `true`              | Upload the runs directory (`true` or `false`) |

Output: `out`, the runs directory that received the run.

The [sample workflow](../../examples/github-action/workflow.yml) starts an application, calls the
action with a project path and prints the output directory. The action passes inputs through
environment variables so project names and paths never become shell source text.

## Manual workflow in this repository

`Record fixture demo` is triggered with `workflow_dispatch`. It installs dependencies, builds the
workspace, sets up Chromium through the shared cache action, serves `tests/fixtures` on loopback
port 4173, records [`examples/fixture-demo`](../../examples/fixture-demo/demo.journey.json) with
`--ci`, stops the fixture server and uploads `artifacts/record-demo`.

## Safety

A project can click, type and navigate wherever its steps permit. Review project files before a
workflow records them, and do not run the action on untrusted pull request input. Recording stays
on the runner; only the configured artifact leaves it. If the job needs a signed-in application,
keep the session file out of the repository and out of artifacts (see
[privacy](../product/privacy.md)). The [MCP decision record](../decisions/0011-mcp-tool-scope.md)
explains why recording stays an explicit workflow step, not an MCP tool.
