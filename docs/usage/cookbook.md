# Cookbook

Copy-pasteable recipes for common Journey tasks. Every command uses options documented in the
[CLI reference](cli-reference.md) and the [project format](project-format.md). Commands run from
the repository root after `pnpm install --frozen-lockfile && pnpm build`.

## Record the bundled sample with no setup

```sh
node apps/cli/dist/bin.js demo --out artifacts/demo
```

`journey demo` serves the compact Signal sample on a free loopback port, records the saved steps,
and prints the run directory and video path. It fails clearly when Chromium or FFmpeg is missing;
run `journey doctor` to see the capability groups and `journey doctor --fix` for a preview of the
repair.

## Record a local application

1. Set `target.url` and each `navigate` step to the origin the application listens on.
2. Start the application on that origin.
3. Validate, then record:

```sh
journey validate my.journey.json
journey record my.journey.json --out artifacts/runs --theme dark
```

Use `--no-side-effects` to block state-changing requests and stop the run when the demo would
change server data; add `--allow-request "POST http://localhost:3000/api/cart"` only for reviewed
requests. The guard is a request heuristic, not a sandbox.

## Record an authenticated staging application

```sh
journey session save https://staging.example.test -o artifacts/sessions/staging.json
journey record my.journey.json --storage-state artifacts/sessions/staging.json
```

The session file holds cookies and localStorage values; it stays under `artifacts/`, outside the
project and never in an export. Journey writes a non-secret sidecar next to it with origin,
expiry and counts. Before sharing a run or report, scan the output directory:

```ts
import { scanArtifacts, previewRedaction } from '@journey/core';
const result = scanArtifacts('artifacts/runs');
console.log(result.findings, result.skipped);
```

Findings name the file, line and kind with redacted values. Screenshot pixels are not OCR-scanned
in this build; treat every frame as reviewable data. Pausing capture for a manual login or 2FA
mid-run is not implemented; record the authenticated path with a saved session instead.

## Detect drift in CI against a reviewed baseline

```sh
# Path of the reviewed run directory printed by `journey record` or `journey demo`:
RUN="artifacts/runs/2026-12-28T12-00-00-000-signal"

# Once, from a reviewed run:
journey drift baseline "$RUN" --out drift-baseline

# On every later run:
journey --ci drift compare "$RUN" --baseline drift-baseline --report artifacts/drift-report

# After a reviewer accepts an intended change:
journey drift accept "$RUN" --baseline drift-baseline --reviewer "Name" --note "New button colour"

# Restore the previous baseline if the acceptance was wrong:
journey drift rollback --baseline drift-baseline --reviewer "Name"
```

`drift compare` exits `0` on a pass, `1` on drift or an unusable run/baseline, and `2` for usage
errors. For a live clock or volatile value, add a reviewed mask with a reason:

```sh
journey drift compare "$RUN" --baseline drift-baseline \
  --mask "clock:live clock time:1600,40,300,60"
```

Masks are capped at 20% of the frame; a larger total is rejected. Use `--outcomes outcomes.json`
to supply per-step pass/fail outcomes when a target click failed.

## Add captions and a title card

Presentation elements are data drawn by the compositor, so they stay editable and re-render
without recording again. Add them under `presentation.elements` in the project:

```json
"elements": [
  {
    "id": "cap-1",
    "kind": "caption",
    "text": "Invite a teammate from the team page",
    "fromMs": 1500,
    "durationMs": 2500
  },
  { "id": "end-card", "kind": "end", "text": "Try it on your project", "anchor": "end" }
]
```

Run `journey validate` before recording. To change wording after a run, edit the project copy in
the run directory and call `journey export <run> --out revised.mp4` instead of recording again.
Other element kinds are listed in the [project format](project-format.md).

## Capture a run for a broken selector

When a step fails on a selector, keep the run directory printed by the CLI. The run contains the
project copy, timeline and frames captured up to the failure. Open the last frame to see the
screen state, then change the step target to a role and accessible name that exists in that
state; prefer `role` plus `name` over CSS paths. Re-run `journey validate` and record into a new
runs directory. Do not edit frames or `run.json` by hand.

## Use the drift report in CI failure bundles

The HTML report written by `--report <dir>` is a local, self-contained page with before, after,
overlay and failure reasons. Upload it from a failure-only CI step, together with the run
directory, and keep the artifact short-lived. A workflow example is in
[the GitHub Action guide](github-action.md). The recorded demo workflow uploads a sample run
directory on success.
