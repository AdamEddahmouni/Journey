# Selective regeneration benchmarks

Selective drift regeneration skips browser capture for unaffected scenes when every scene can be
established independently. This page records the repeatable benchmark harness and the measured
results behind performance statements. It replaces single-run comparisons with paired,
counterbalanced runs and explicit verification of each output.

`pnpm benchmark:selective` runs `scripts/benchmark-selective-regeneration.mjs`. The harness is
opt-in measurement, not an acceptance test: it needs Chromium and FFmpeg/FFprobe and writes
machine-readable evidence under `artifacts/benchmarks/selective-regeneration/<label>/`
(`benchmark.json` and `summary.md`, both gitignored). `pnpm benchmark:selective --label <name>
--reps <n> --scenarios <ids|all> [--keep]` selects the label, repetitions and workloads. Without
options it runs `small,multiple` with 3 repetitions.

## Workload fixture

The benchmark uses four independently navigable, explicitly labelled scenes served on loopback
from `tests/fixtures/drifting/benchmark-v1` and `benchmark-v2`:

- `overview`: `navigate`, `assert`, `wait`.
- `catalog`: `navigate`, heading assertion, `wait`.
- `gallery`: `navigate`, heading assertion, `scroll` of a long list, `wait`.
- `settings`: `navigate`, `click` the only state-changing button in the project, result assertion,
  `wait`.

Only the final scene contains a click, so earlier scenes remain independently establishable under
the conservative dependency rules. The default landscape project uses a 1280x720 stage and
capture viewport at 24 fps with the dark theme; native format scenarios use a 720x1280 portrait or
720x720 square stage and capture viewport. Source recordings use `appRevision: benchmark-v1` and
`fixtureSeed: selective-benchmark`; regenerated and full-replay outputs use
`appRevision: benchmark-v2`.

`tests/integration/selective-regeneration-benchmark.test.ts` defines these paired scenarios:

| Scenario id             | Change                                                                 | Expected mode and scenes                                                         |
| ----------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `small`                 | Rename the settings button only.                                       | `selective`; recapture `settings`; reuse `overview`, `catalog`, `gallery`.       |
| `multiple`              | Change the catalogue heading and rename the settings button.           | `selective`; recapture `catalog` and `settings`; reuse `overview` and `gallery`. |
| `large`                 | Change every scene (headings, gallery scroll offset, settings button). | `selective`; recapture all four scenes; reuse none.                              |
| `navigation`            | Add a query parameter to the catalogue navigate URL only.              | `selective`; recapture `catalog`; reuse the other three scenes.                  |
| `scroll`                | Change only the gallery scroll offset from 0 to 180.                   | `selective`; recapture `gallery`; reuse the other three scenes.                  |
| `presentation-fallback` | Change motion mode in the target project.                              | `full-replay` (`project-configuration-changed`).                                 |
| `viewport-fallback`     | Change the target to a 720x1280 portrait stage and capture viewport.   | `full-replay` (`project-configuration-changed`); portrait output verified.       |
| `session-fallback`      | Declare session state on regeneration.                                 | `full-replay` (`session-state`).                                                 |
| `reorder-fallback`      | Reorder the opening scenes.                                            | `full-replay` (`project-structure-changed`).                                     |
| `portrait-selective`    | Portrait 720x1280 source and target; rename the settings button.       | `selective`; recapture `settings`.                                               |
| `square-selective`      | Square 720x720 source and target; rename the settings button.          | `selective`; recapture `settings`.                                               |

Three utility checks run alongside the paired workloads:

- `cancellation`: abort during recapture; the call must reject with a cancellation error and leave
  no output directory or `.partial-` staging directory.
- `missing-artifacts`: remove a referenced frame file or `timeline.json` from a copy of the source
  run; regeneration must fail before writing output or staging.
- `cache-invalidation`: recompute the media cache identity cold and warm, and verify that target
  step, source frame-byte and source timeline changes invalidate it; `planOnly` must match the
  identity and write nothing.

The fast scenario suite
(`packages/core/src/drift/regeneration-scenarios.test.ts`) covers the same planning classes without
a browser: small and large change sets, multiple independent changed scenes, navigation and scroll
changes, portrait planning, presentation/viewport/session fallback, reordering, an earlier
state-changing scene, missing source artifacts and cache invalidation.

## Method

- Each layout is recorded once as an unmeasured source run before measured pairs. This warms
  Chromium and FFmpeg; source wall time and output metadata are reported separately.
- For each repetition, one `regenerateSelectively` call and one direct `recordProject` call run
  sequentially on the same target project. Order is counterbalanced: selective first on even
  repetitions, full replay first on odd repetitions.
- Wall time covers only the `regenerateSelectively` or `recordProject` call. Verification runs
  outside the timed region.
- **Cold** means the first measured execution of each mode in the harness process (repetition 0).
  It is not an OS-cold page-cache measurement. **Warm** means later repetitions (median of
  repetitions 1..N-1). Source recording and other scenarios have already exercised Chromium and
  FFmpeg, so cold/warm labels describe process ordering, not a cleared host cache.
- Medians, minimum/maximum, mean and median absolute deviation (MAD) are reported. A single
  repetition has no variability estimate. A performance claim is eligible only for a workload with
  reused scenes that ran at least three paired repetitions and had a lower selective median;
  single-repetition and two-repetition runs are emitted with `performanceClaimEligible: false` and
  directional wording. `wallDifferencePercentOfFull` is the median paired wall delta divided by the
  full-replay median, not the difference between two separately rounded medians.
- Every output is verified:
  - `ffprobe` codec, dimensions, frame rate and frame count, plus a full `ffmpeg -f null` decode.
  - Every raw frame file exists and its count matches `frames.json` and the manifest; frame times
    are sorted, non-negative and inside the timeline; timeline events are sorted and inside the
    timeline.
  - The navigate URL sequence and click label sequence match the target project; every step
    outcome is `passed`; the output project digest matches the target project.
  - Provenance matches: app revision, fixture seed, capture format, recording `skipExport: false`,
    capture dimensions and non-empty browser version.
  - For selective runs: plan mode/scene actions/reasons, recaptured scene list, recomputed media
    cache identity, `source.runId`, frame and event conservation
    (`raw frames = reused + recaptured`, `events = reused + recaptured`), reused frame digests
    matching source frames byte for byte, and scene-boundary navigation alignment (reused scene
    navigate times keep the source timing plus prior recapture deltas; recapture ranges open at
    their source boundary).
  - For full-replay fallback runs: plan mode and expected fallback reason, zero reused frames,
    recaptured frames present, and the regeneration record's output metadata matching the video.

## Environment and revision

Measurements were taken on 2026-12-30 on the integration branch base
`bea1d0b441af78421be3e7aa57f1a0475da97824` (`next-milestone/selective-benchmarks`):

- Node.js v24.22.1; Linux 7.0.0-38-generic x64; 2 CPUs; 3.8 GiB RAM.
- FFmpeg and FFprobe 7.0.2-static.
- Chromium 161.0.8219.4 (Playwright 1.66.1), as recorded by the output manifests.
- Raw reports: `artifacts/benchmarks/selective-regeneration/paired-2026-12-30/`,
  `sweep-2026-12-30/` and `formats-2026-12-30/` (local, gitignored).

No provider calls, external uploads or paid services were used.

## Repeated paired results

Command: `pnpm benchmark:selective --label paired-2026-12-30 --reps 3 --scenarios small,multiple`.
All outputs decoded and passed every verification check; there were zero failures.

| Scenario   | Selective wall median (ms) | Full replay wall median (ms) | Median delta full−selective (ms; % of full median) | Selective range (ms), MAD | Full range (ms), MAD | Cold selective/full (ms) | Warm selective/full median (ms) |
| ---------- | -------------------------: | ---------------------------: | -------------------------------------------------: | ------------------------- | -------------------- | -----------------------: | ------------------------------: |
| `small`    |                      6,653 |                       10,032 |                                     +3,404 (33.9%) | 6,628–7,081, 25           | 9,517–12,235, 515    |           6,653 / 12,235 |               6,854.5 / 9,774.5 |
| `multiple` |                      8,010 |                        9,530 |                                     +1,700 (17.8%) | 7,624–8,129, 119          | 9,390–9,829, 140     |            8,010 / 9,530 |               7,876.5 / 9,609.5 |

Individual repetition wall times (ms):

- `small`: selective `[6653, 6628, 7081]`; full replay `[12235, 10032, 9517]`.
- `multiple`: selective `[8010, 8129, 7624]`; full replay `[9530, 9829, 9390]`.

| Scenario   | Capture median selective/full (ms) | Export median selective/full (ms) | Render median selective/full (ms) | Encode median selective/full (ms) | Reused/recaptured raw frames | Reused/recaptured events | Output verification                                                                |
| ---------- | ---------------------------------: | --------------------------------: | --------------------------------: | --------------------------------: | ---------------------------: | -----------------------: | ---------------------------------------------------------------------------------- |
| `small`    |                      2,889 / 6,271 |                     3,788 / 3,659 |                     3,055 / 3,006 |                         741 / 685 |                        3 / 2 |                    6 / 3 | H.264 1280x720 24 fps, 185 video frames, 7,708 ms, decoded; reused digests matched |
| `multiple` |                      4,671 / 6,310 |                     3,294 / 3,021 |                     2,642 / 2,430 |                         641 / 620 |                        2 / 3 |                    4 / 5 | H.264 1280x720 24 fps, 186 video frames, 7,750 ms, decoded; reused digests matched |

Selective regeneration keeps source frames byte for byte for `overview`, `catalog` and `gallery`
(or `overview` and `gallery` for `multiple`) and uses a fresh recapture for affected scenes. The
wall-time reduction in these paired workloads comes from the capture phase (median capture was
about 3.4 s less for `small` and 1.6 s less for `multiple`; median wall delta was 3,404 ms and
1,700 ms); export/render/encode are not reduced and were slightly higher for selective in these
runs. The first `small` full-replay repetition was an outlier (12,235 ms vs 9,517–10,032 ms later);
the warm medians still show lower selective wall time (6,854.5 ms vs 9,774.5 ms for `small`;
7,876.5 ms vs 9,609.5 ms for `multiple`).

**Qualified statements from this run:** for this four-scene fixture on this machine, selective
regeneration had a lower paired median wall time than full replay for a one-scene rename (`small`,
median paired delta 3,404 ms, 33.9% of the full-replay median) and for two non-adjacent changed
scenes (`multiple`, median paired delta 1,700 ms, 17.8%), with lower capture time and
byte-identical reuse of unaffected frames. This is not a general speedup guarantee; see the limits
below.

## Scenario sweep results

Command: `pnpm benchmark:selective --label sweep-2026-12-30 --reps 1 --scenarios
large,navigation,scroll,presentation-fallback,viewport-fallback,session-fallback,reorder-fallback,cancellation,missing-artifacts,cache-invalidation`.
All paired outputs passed verification and all utility checks passed. These rows have one
repetition each and give directional evidence only: no variability estimate is available and the
harness marks them `performanceClaimEligible: false` because fewer than three paired repetitions
ran. The single-run percentages below are the wall delta divided by the full-replay wall time.

| Scenario                | Mode                                          | Selective wall (ms) | Full replay wall (ms) | Delta (ms) | Capture selective/full (ms) | Export selective/full (ms) | Raw frames reused/recaptured | Output                              |
| ----------------------- | --------------------------------------------- | ------------------: | --------------------: | ---------: | --------------------------: | -------------------------: | ---------------------------: | ----------------------------------- |
| `large`                 | selective (all scenes changed)                |              14,955 |                10,908 |     −4,047 |               7,984 / 7,472 |              6,927 / 3,368 |                       0 / 25 | 1280x720, 212 video frames, decoded |
| `navigation`            | selective                                     |               4,784 |                10,190 |     +5,406 |               1,529 / 6,074 |              3,245 / 4,032 |                        4 / 1 | 1280x720, 192 video frames, decoded |
| `scroll`                | selective                                     |               6,465 |                10,294 |     +3,829 |               2,288 / 6,831 |              4,165 / 3,370 |                       4 / 23 | 1280x720, 208 video frames, decoded |
| `presentation-fallback` | full-replay (`project-configuration-changed`) |               9,016 |                 8,437 |       −579 |               6,130 / 6,010 |              2,792 / 2,348 |                        0 / 5 | 1280x720, 175 video frames, decoded |
| `viewport-fallback`     | full-replay (`project-configuration-changed`) |               8,568 |                 8,666 |        +98 |               5,999 / 6,044 |              2,477 / 2,516 |                        0 / 5 | 720x1280, 172 video frames, decoded |
| `session-fallback`      | full-replay (`session-state`)                 |               8,715 |                 9,405 |       +690 |               6,018 / 6,011 |              2,624 / 3,317 |                        0 / 5 | 1280x720, 172 video frames, decoded |
| `reorder-fallback`      | full-replay (`project-structure-changed`)     |               8,914 |                 9,081 |       +167 |               6,086 / 6,016 |              2,745 / 2,977 |                        0 / 5 | 1280x720, 174 video frames, decoded |

Observations:

- **All-scene recapture can be slower than full replay.** With no unaffected scene, `large`
  recaptured all four scenes (25 raw frames) and still re-composed the video; it took 4,047 ms
  longer than direct full replay in this run. No speedup is claimed for this workload. The plan
  still reports `selective` because every scene is independently establishable; a future
  optimization could choose direct full replay when no scene is reused, but that is not implemented
  in this change.
- Navigation-URL and scroll-offset repairs were selective in these runs (one affected scene,
  reused unaffected frames, 4,784 ms and 6,465 ms) and passed boundary and semantic checks. With
  one repetition each, treat these as directional evidence, not repeated medians.
- Presentation, viewport, session-state and reordering changes correctly fell back to full replay.
  Fallback overhead compared with direct full replay ranges from −6.9% to +7.3% in these single
  runs (approximately noise); no performance benefit is claimed for fallback rows. The viewport
  fallback produced and decoded a native 720x1280 portrait video.

## Native format results

Command: `pnpm benchmark:selective --label formats-2026-12-30 --reps 1 --scenarios
portrait-selective,square-selective`. Both outputs passed all verification checks; one repetition
each.

| Scenario             | Stage/capture | Selective wall (ms) | Full replay wall (ms) |     Delta (ms) | Capture selective/full (ms) | Export selective/full (ms) | Raw frames reused/recaptured | Output                                           |
| -------------------- | ------------- | ------------------: | --------------------: | -------------: | --------------------------: | -------------------------: | ---------------------------: | ------------------------------------------------ |
| `portrait-selective` | 720x1280      |               5,084 |                 8,768 | +3,684 (42.0%) |               2,772 / 6,017 |              2,303 / 2,676 |                        3 / 2 | H.264 720x1280 24 fps, 172 video frames, decoded |
| `square-selective`   | 720x720       |               4,589 |                 9,089 | +4,500 (49.5%) |               2,822 / 6,678 |              1,756 / 2,309 |                       19 / 2 | H.264 720x720 24 fps, 189 video frames, decoded  |

These single runs show that selective reuse, frame conservation, provenance and decode verification
work with native portrait and square capture viewports. They are not repeated benchmarks.

## Utility checks

- **Cancellation:** abort requested at 300 ms during recapture; the call rejected at 459 ms with
  `Run cancelled.`, created no output directory and left zero `.partial-` staging directories.
- **Missing artifacts:** deleting a referenced frame file failed with `Frame file not found: …`;
  deleting `timeline.json` failed with `… is not a Journey run: missing timeline.json.` Both
  failures occurred before any output or staging directory was created.
- **Cache identity:** repeated identities were stable; changing a target step, source frame bytes
  or the source timeline end time changed the identity; `planOnly` matched the computed identity
  and wrote nothing. Single-run timings: cache identity cold 1,090 µs, warm median 630 µs (25
  repeats, range 471–1,256 µs, MAD 121 µs); `planOnly` cold 1,247 µs, warm median 1,679 µs (5
  repeats, range 1,051–2,052 µs, MAD 182 µs). These microsecond timings are small and noisy; they
  confirm that planning itself is not the bottleneck compared with browser capture and video
  export.

## Limits and non-claims

- Measurements come from one Linux machine (2 vCPUs, 3.8 GiB RAM) with no OS page-cache clearing,
  no CPU pinning and no controlled background load. Cold/warm labels describe first-execution vs
  later-execution ordering in one harness process, not an OS-cold cache.
- Only the `small` and `multiple` workloads have repeated paired measurements (3 repetitions).
  The sweep and native-format results use one repetition each; the current harness marks those rows
  ineligible for performance claims and reports directional wording only. Do not claim variability
  bounds for them.
- Raw screencast frames are damage-driven: static scenes store very few frames, while animated
  scroll generated 23 recaptured frames in the `scroll` row. Reuse counts depend on the workload.
- Selective regeneration still re-composes and re-encodes the whole video. Only browser capture of
  unaffected scenes is skipped; export/render/encode phases were not lower in these measurements.
- When every scene changes (`large`), selective recapture was slower than full replay in this run.
  Do not use this suite to claim a general selective benefit for all-scene changes.
- Automated verification covers media structure, full decode, frame integrity, timeline
  continuity, semantic navigation/click sequences, all-passed outcomes, project digest, provenance
  and cache identity. It does not measure perceived visual quality or normal-speed human playback;
  `tests/e2e/media-formats.test.ts` and manual review remain separate for presentation quality.
- Results are specific to the fixture, project settings, revision and machine above. Compare only
  runs with the same workload and environment.
