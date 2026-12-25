# Capture cadence benchmark

The capture path records a real browser through Playwright's screencast API. Cadence was measured
by hand during feasibility ([decision 0002](../decisions/0002-capture-method.md)); this benchmark
keeps it measured, repeatably, with budgets that fail the run.

`pnpm benchmark:capture` runs `scripts/benchmark-capture.mjs`.

## Workload

- The landing fixture served on loopback (`tests/fixtures/landing/`, port 4198).
- Five scroll steps that alternate between the bottom and the middle of the page, so every step has
  real distance to animate: `Frequently asked questions`, `Features`, `Stay in the loop`,
  `How teams use Acme`, `Frequently asked questions`.
- The built CLI records the project in capture-only mode:
  `journey record <project> --no-export --pace normal`, viewport 1920x1080, capture setting
  30 fps (`DEFAULT_CAPTURE_SETTINGS`).
- Frames are matched to the timeline's scroll windows (`[tMs, tMs + durationMs]`) by their
  presentation time, so static holds between steps do not dilute the result.

A prior `pnpm build` is required, plus Chromium for Playwright - the same requirements as
`pnpm record:e2e`.

## Output

The script writes a machine-readable result to
`artifacts/capture-benchmark/capture-benchmark.json` (an optional path argument overrides it) and
keeps the latest run under `artifacts/capture-benchmark/runs/` (`run.json`, `timeline.json`,
`frames.json` and the captured JPEG frames). `artifacts/` is gitignored.

| Metric                          | Meaning                                                |
| ------------------------------- | ------------------------------------------------------ |
| `capturedFps`                   | Stored frames per second inside scroll windows         |
| `frames`, `windowMs`            | Frames delivered and total animated time measured      |
| `expectedFramesAtConfiguredFps` | Window time at the configured 30 fps capture setting   |
| `droppedFrames`                 | `max(0, expected - delivered)`, rounded                |
| `droppedFrameRatio`             | The same shortfall as a fraction of expected           |
| `median/p95/p99/maxFrameGapMs`  | Gaps between consecutive frames inside a window        |
| `longGaps`                      | Gaps longer than 1.5 configured frame intervals        |
| `segments`                      | Recorded scroll windows (one per animated scroll step) |
| `captureDurationMs`             | The run's whole capture duration from its manifest     |

Each scroll segment is also reported with its duration, frame count, fps and worst gap.

## Budgets

Budgets live in `scripts/benchmark-capture.mjs` (`BUDGETS`) with their rationale. Limits are
deliberately generous: a benchmark on shared CI hardware must catch a real regression, not
distinguish a good run from a great one.

| Budget                 | Limit  | Baseline (7 local runs) | Why                                                                    |
| ---------------------- | ------ | ----------------------- | ---------------------------------------------------------------------- |
| `minCapturedFps`       | 24     | 41.8 - 54.2             | 80% of the configured 30 fps; below it the video visibly stutters      |
| `maxDroppedFrameRatio` | 0.2    | 0                       | At most a fifth of the configured cadence may be missing               |
| `maxP95FrameGapMs`     | 100    | 17 - 33                 | The stable shape of delivery: 95% of frames within a third of a second |
| `maxFrameGapMs`        | 1 500  | worst 500               | One stall over 1.5 s is a frozen capture, not scheduling noise         |
| `minScrollSegments`    | 5      | 5                       | Every scripted scroll must actually animate                            |
| `minWindowFrames`      | 100    | 196 - 254               | A sanity floor on the sample behind the ratios                         |
| `maxCaptureDurationMs` | 20 000 | 7 577 - 9 897           | The whole capture stays close to the scripted duration                 |

The script exits non-zero when any budget is exceeded, after printing each check and writing the
JSON result (so the artifact explains the failure).

## In CI

Both CI paths use the shared workflow
[`.github/workflows/reusable-media-qualification.yml`](../../.github/workflows/reusable-media-qualification.yml),
which runs the projection test, `pnpm record:e2e:keep` and `pnpm benchmark:capture` after setup and a
build:

- `.github/workflows/ci.yml`'s `recording` job calls it on pushes to `main` and manual
  `workflow_dispatch` with `compare_runs: true` (also running the compare-runs end-to-end test and
  installing its DejaVu label font), and uploads `artifacts/capture-benchmark` as the
  `capture-benchmark` artifact (7 days).
- `.github/workflows/media-qualification.yml` calls it on pull requests whose changed paths affect
  media code, qualification inputs or the media workflows, and on manual dispatch, with
  `compare_runs: false`. It uploads `artifacts/e2e` and `artifacts/capture-benchmark` as the
  `media-recording-qualification` and `media-capture-benchmark` artifacts (7 days). The workflow
  always reports a `Media qualification` check, which is required on `main`, so these budgets run
  before merge for a media pull request.

See [What CI runs](tooling.md#3-what-ci-runs) for the trigger summary.

## Variance

Seven local runs (Windows 11, Node 22.23.5), each a fresh capture of the same workload:

| Run | captured fps | window frames | p95 gap | max gap | capture duration |
| --- | ------------ | ------------- | ------- | ------- | ---------------- |
| 1   | 52.93        | 248           | 17 ms   | 117 ms  | 7 606 ms         |
| 2   | 54.00        | 253           | 17 ms   | 33 ms   | 7 624 ms         |
| 3   | 42.48        | 199           | 33 ms   | 150 ms  | 9 897 ms         |
| 4   | 41.84        | 196           | 33 ms   | 500 ms  | 8 871 ms         |
| 5   | 54.22        | 254           | 17 ms   | 34 ms   | 7 586 ms         |
| 6   | 53.15        | 249           | 17 ms   | 50 ms   | 7 633 ms         |
| 7   | 48.45        | 227           | 33 ms   | 100 ms  | 7 626 ms         |

Captured fps varies by roughly ±13% between runs and the worst single gap was 500 ms (browser paint
scheduling, CPU contention, disk and GC on a shared machine); the worst run still has about 1.7x
headroom over the fps budget, 3x over the p95 budget and 3x over the max-gap budget. Two honest
caveats:

- The dropped-frame metric saturates at zero when delivery exceeds the configured rate. Chromium
  delivers on damage at display cadence (median gap 17 ms here) rather than strictly throttling to
  the requested 30 fps, so `droppedFrames` only becomes non-zero when delivery falls below 30 fps.
  The fps floor and the gap budget are the sensitive regression detectors; the dropped count is the
  headline metric from the issue, not the only guard.
- Numbers are machine-relative. Compare runs from the same machine and workload, never across
  hardware.

## When a budget fails

Read the failing check and the per-segment details in the JSON, rerun locally to see whether it
reproduces, and compare the segment durations with earlier artifacts. A reproducible drop is a
capture regression to fix; a one-off environment stall is evidence to record before changing a
budget deliberately (with the measurement that justifies the new limit).
