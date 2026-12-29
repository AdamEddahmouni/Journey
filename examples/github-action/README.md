# GitHub Action example

The composite action lives at [`.github/actions/journey-record`](../../.github/actions/journey-record/action.yml).
It installs the published `@journey/demo` CLI, ensures Chromium is ready, records one project by
path and uploads the run directory as a workflow artifact.

The [sample workflow](workflow.yml) shows the minimal job: check out the repository, start the
application the demo targets, call the action and read its `out` output. Copy the workflow and the
action folder into your repository, or point `uses` at the Journey repository path you mirror.

Inputs: `project` (required), `out` (default `artifacts/journey`), `theme`, `version` (npm
dist-tag or version of `@journey/demo`, default `latest`), `artifact-name` and `upload`
(default `true`). The action passes the project path, output directory and theme through
environment variables, never into shell source text.

Treat the project file as code review material: it can click, type and navigate wherever its steps
allow. Do not run the action on untrusted pull request content. Recording stays on the runner;
only the artifact you configure is uploaded. Full setup notes are in
[the GitHub Action guide](../../docs/usage/github-action.md).
