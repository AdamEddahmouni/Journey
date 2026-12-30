# Troubleshooting

Start with `journey doctor` (add a project path to validate it too). It checks Node.js, FFmpeg,
`ffprobe`, Chromium and the configured AI endpoint, and prints a fix hint for each failure.

## Installation and environment

| Symptom                                 | Fix                                                                                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `journey: command not found`            | Run from the repo with `pnpm journey ...`, or build first (`pnpm build`).                                                                          |
| `Executable doesn't exist ... chromium` | `pnpm --filter @journey/core exec playwright install chromium`                                                                                     |
| `FFmpeg available on PATH` fails        | Install FFmpeg, add its `bin` directory to `PATH`, then reopen the terminal.                                                                       |
| `ffprobe available on PATH` fails       | `ffprobe` ships with FFmpeg; add the same directory to `PATH`.                                                                                     |
| Node version check fails                | Install Node.js LTS lines only: 22.13+, 24, or 26 (26 recommended).                                                                                |
| Studio shows no UI                      | The UI assets are not built: run `pnpm build`, then restart `journey studio`. If the server build is missing, the CLI fails on the import instead. |
| Port 4317 is in use                     | `journey studio --port 4318`                                                                                                                       |

## Discovery and planning

| Symptom                                            | Fix                                                                                                                                                                                                                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery stops early                              | Defaults are 10 pages, link depth 2 and 60 seconds. Set `--max-pages`, `--max-depth` or `--discovery-timeout` for [`discover`](cli-reference.md#discover-url) or [`plan`](cli-reference.md#plan-url), or use **Discovery limits** in the [Studio workflow](studio.md#workflow). |
| Hidden tab content is not in the plan              | Run `discover --probe-states` to activate safe view controls, or add steps manually.                                                                                                                                                                                            |
| AI planner is ignored                              | Set a provider: `JOURNEY_AI_PROVIDER`, `JOURNEY_AI_MODEL` and its key variable, or all three legacy `JOURNEY_AI_*` variables; then check `doctor`. See [AI providers](ai-providers.md).                                                                                         |
| `AI planner: no provider configured`               | Expected without a configured provider; deterministic planning runs instead.                                                                                                                                                                                                    |
| `Unknown JOURNEY_AI_PROVIDER` or missing key/model | Check the provider id and variable names in [AI providers](ai-providers.md); `journey doctor` lists what is missing without printing keys.                                                                                                                                      |
| AI planning is slow or fails                       | It is one bounded request with a deterministic fallback; use `--planner automatic` to skip it.                                                                                                                                                                                  |
| Manual planning complains about a missing sequence | Pass `--steps <file>` with a project or a JSON array of steps.                                                                                                                                                                                                                  |

## Execution

| Symptom                                             | Fix                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Element not found` during preview/record           | Prefer `role`, `label`, `heading` or `testId` targets; the element may be hidden or renamed.                                                                                                                                                                                                                                   |
| `Recovered ... -> ...` messages                     | Informational: Journey waited for a delayed target, used one uniquely equivalent control or selected by region/heading context.                                                                                                                                                                                                |
| `Run stopped: ambiguous target ...`                 | Several controls still match after region and heading context. Journey lists them and stops the run; update the step target to a unique name or make the surrounding region unambiguous. Earlier releases reported this as `Paused on ambiguous target` or Playwright's `strict mode violation`; neither is a resumable pause. |
| `... controls are equivalent ... refusing to guess` | Two controls match; update the step target to a unique accessible name.                                                                                                                                                                                                                                                        |
| `The page changed after [step-...] ...`             | A select/click/type earlier in the plan changed the page and the target is gone; update the target or move the state change after the steps that depend on the old state.                                                                                                                                                      |
| `Navigation ... is outside the approved origins`    | Keep the demonstration on the project's target origin, or split it into separate projects.                                                                                                                                                                                                                                     |
| `Refusing consequential action`                     | Journey blocks purchase/delete/submit-style clicks; use `--allow-consequential-actions` only on a safe environment.                                                                                                                                                                                                            |
| Recording stops at 180 seconds                      | The 180 s recording bound is a design limit; split the demonstration into shorter projects.                                                                                                                                                                                                                                    |
| Run status is `captured`                            | `--no-export` was used or export did not run; re-export with `journey export <run>`.                                                                                                                                                                                                                                           |
| Run status is `failed` or `cancelled`               | Read `error` and `failureStage` in `run.json`; frames and the partial timeline are kept.                                                                                                                                                                                                                                       |

## Sessions

| Symptom                                 | Fix                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `Session file ... does not exist`       | Check the path passed to `--storage-state`.                                                     |
| `... is not a Playwright storage state` | The file must contain `cookies` and `origins` arrays; re-create it with `journey session save`. |
| `Session file ... is too large`         | Storage states are small JSON (max 1 MB); you probably passed the wrong file.                   |
| The app shows a signed-out page         | The session expired or belongs to another origin; save it again.                                |
| Revoking access                         | `journey session clear <file>` deletes it. Never commit or share the file.                      |

## Export

| Symptom                                                  | Fix                                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| FFmpeg error about `libx264`                             | Your FFmpeg build lacks the encoder; install a build with `libx264` for MP4.  |
| `GIF export is limited to 1280x720`                      | Pass a smaller `--size` (for example `960x540`) or export MP4/WebM.           |
| `GIF export is limited to 20 fps`                        | Pass `--fps 20` or lower.                                                     |
| `GIF export is limited to 30s`                           | Trim the recording or presentation to 30 seconds or less, or export MP4/WebM. |
| Output extension conflicts with `--format`               | Match them (`--format webm -o out.webm`) or drop one.                         |
| Export fails with `missing timeline.json or frames.json` | The directory is not a Journey run; point at `artifacts/runs/<id>`.           |
| Capture stops on low disk                                | Free space: capture stops below 512 MB free instead of filling the volume.    |

## Presentation

| Symptom                       | Fix                                                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| Steps advance immediately     | Stdin is not a TTY, so the presentation auto-advances; run it in an interactive terminal for control. |
| A step fails mid-presentation | Choose whether to continue; the command exits 1 if any step failed, even when you continue.           |
| The browser is invisible      | `journey present` is headed by default; make sure `--headless` was not passed.                        |

## Studio

| Symptom                      | Fix                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------- |
| Studio API refuses a request | The session token or origin check failed; reload the page to refresh the token. |
| Imported project is rejected | Studio shows the validation error; fix the JSON and import again.               |
| Video does not play          | The run may have no video (`captured`); re-export it from the runs panel.       |

## MCP adapter

| Symptom                          | Fix                                                                                     |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| The client cannot connect        | Use `node <abs path>/apps/cli/dist/bin.js mcp` with the repository as `cwd`.            |
| The protocol stream is corrupted | Nothing else may write to stdout; the adapter sends notices to stderr.                  |
| `Unknown tool`                   | Only the four documented tools exist: inspect, validate, plan and export.               |
| `journey_plan` fails on a URL    | Only `http`/`https` URLs are accepted, and the app must be reachable from this machine. |

## Diagnostics

On failure the run directory keeps captured frames, the partial timeline and `run.json` with the
error. Include that manifest, the command and your environment when reporting a problem. Bug
reports go through the issue tracker; security problems go through [SECURITY.md](../../SECURITY.md),
never a public issue. See [Contributing](../../CONTRIBUTING.md) for the reporting expectations.

## Still stuck?

If these steps do not resolve the problem, ask in [Q&A Discussions](https://github.com/AdamEddahmouni/Journey/discussions/categories/q-a) using the category form (version, install method, platform and full error output). See [SUPPORT.md](../../SUPPORT.md) for when to use an issue instead.
