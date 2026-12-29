# Quality and validation

How Journey judges the quality of what it produces. These are evaluation standards, not product changes:
later campaigns apply them when refining demonstrations, motion, capture, Studio and branding.

## 1. Evidence rules

- Every quality claim names the input (URL or fixture), the command, and the output inspected.
- A recording is judged from the exported MP4 plus its `run.json`, `timeline.json` and extracted frames -
  not from the fact that the command exited 0.
- Automated checks catch what they can; a human (or a reviewing agent) still watches the result.
- Numbers are measurements, not impressions: report frame counts, durations, resolutions, encode time.
- If a required tool or environment is unavailable, the item is **unverified**, with the reason. It is never
  reported as passed.

Useful commands:

```sh
pnpm journey doctor                                  # environment and dependency check
pnpm journey validate demo.journey.json               # project schema validation
pnpm journey preview demo.journey.json                # no-encode motion review
pnpm record:e2e                                      # real end-to-end recording qualification
ffprobe -v error -show_entries format=duration,size:stream=codec_name,width,height,r_frame_rate,nb_frames -of json demo.mp4
ffmpeg -v error -i demo.mp4 -vf "select='eq(n\,30)+eq(n\,90)'" -vsync 0 frame-%02d.png   # sample frames
```

## 2. Demonstration intelligence

Judge the plan and the resulting story, not just whether it ran.

| Criterion                   | What good looks like                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------ |
| Discovery accuracy          | Pages and features reported actually exist; nothing invented from link text.         |
| Relevant feature coverage   | The demonstration shows the app's meaningful capabilities, not every button.         |
| Meaningful action selection | Each step teaches the viewer something; no filler clicks or redundant navigation.    |
| Coherent storytelling       | Order follows a user's mental model (land → feature → outcome), with a clear ending. |
| No pointless actions        | No scrolling to nowhere, double clicks, or steps that visually do nothing.           |
| Safe handling               | Purchases, destructive actions and personal data are avoided or explicitly blocked.  |
| Goal adherence              | A requested objective (for example "show onboarding") is actually followed.          |

Method: record against the fixture site and one real local app; read the generated `demo.journey.json` step
by step; watch the video; list each step's purpose. Any step you cannot justify is a defect.

### Model-free and optional model comparison on held-out tasks

`tests/integration/hard-benchmark.test.ts` evaluates the model-free planner on the held-out Atlas
cases. Add `--with-model` and configure an OpenAI-compatible endpoint to run the optional model
planner on the same discovery, objective (when the case uses one) and step limit for every case:

```sh
node scripts/benchmark-intelligence.mjs --suite hard --label <name>
# Optional model on the same tasks (JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY, JOURNEY_AI_MODEL):
node scripts/benchmark-intelligence.mjs --suite hard --with-model --label <name>-model
```

The report under `artifacts/j015-hard/<label>/` contains `benchmark.json` and `summary.md` with a
side-by-side comparison: execution success, plan failures, invalid plans, coverage, objective
fulfillment, grounding, ordering, redundancy, safety, step budget, continuity, duration accuracy
and plan time. When no model runs, model columns say `not measured` instead of zero. Model failures
stay in the report. The AI planner does not accept a requested duration, so duration accuracy is
recorded only for plans that ran. No external provider is called unless the operator configures
one; the fixtures are local and synthetic.

For the full local-model setup (llama.cpp or another OpenAI-compatible server, environment
variables, timeout settings and how to record a real run), see
[held-out planner comparison](held-out-planner-comparison.md). That page holds the recorded real
results; a run without a configured model leaves the model columns unmeasured.

## 3. Cinematic quality

| Criterion         | What good looks like                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------- |
| Cursor movement   | Eased, short, natural paths; no teleporting, overshoot or jitter.                         |
| Cursor placement  | Lands on the interactive element, not its edge; hides or rests when idle.                 |
| Scrolling         | Smooth and intentional; target section settles; no over-scroll bounce in the final frame. |
| Camera framing    | Subject is comfortably inside frame; no clipping of the element being demonstrated.       |
| Zoom              | Only when it adds clarity; smooth in and out; never blurrier than the source frame.       |
| Motion continuity | No jumps between steps; cursor, scroll and zoom do not fight each other.                  |
| Pacing            | Enough time to read; no dead air; fast profile still legible.                             |
| Transitions       | Cuts or holds are deliberate; no flash frames or half-composited frames.                  |
| Readability       | Text is legible at 1080p; dark and light stage both have sufficient contrast.             |
| Visual emphasis   | Click feedback is visible but not distracting; highlight does not obscure the target.     |

Method: watch once at normal speed for feel, once paused frame by frame around each step for defects,
and once at 2× for pacing. Compare dark and light themes.

## 4. Recording and rendering

| Criterion                   | Method                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------- |
| Frame cadence               | `ffprobe` reports ~30 fps; compare frame count to duration × fps within a small tolerance.         |
| Dropped / duplicated frames | Inspect `frames.json` timestamps for gaps; watch for stutter around scrolls.                       |
| Synchronization             | Cursor/click emphasis aligns with the page change in the exported video.                           |
| Export dimensions           | `ffprobe` width/height = the project's presentation size (1920x1080 default).                      |
| Codec and container         | `codec_name=h264`, MP4 container, no audio stream; only the stage-footer attribution.              |
| Duration                    | Matches `run.json` within a step's tolerance; > 1 s for any real demo; bounded by the 180 s limit. |
| Encoding performance        | Wall time for encode vs video duration; report machine specs with any claim.                       |
| Playback compatibility      | Opens in a second player (for example a browser and VLC) and seeks without corruption.             |
| Perceptual quality          | Extracted frames are sharp; no tearing, banding beyond source, or wrong colors.                    |

The opt-in E2E test (`pnpm record:e2e`) proves the pipeline produces a playable 1080p MP4 with a completed
manifest and asserts the media contract with `ffprobe`. It is a **gate**, not a full quality review: still
watch the output. `pnpm record:e2e:keep` retains the MP4 and frames under `artifacts/e2e/` (gitignored) for
inspection, and CI uploads the same directory as a short-lived artifact. Pull requests that change
media paths also run the shared media qualification checks before merge; the `Media qualification`
check is required on `main`. See [What CI runs](tooling.md#3-what-ci-runs) for the CI paths, triggers
and artifacts.

### Replay fidelity

Replay re-renders a run from its stored frames and timeline. It is expected to reproduce the original
recording, but the video is lossy, so the two files are never compared bit for bit. `pnpm replay:fidelity`
records the smallest fixture run (the landing fixture: navigate, one click, a short wait at 1280x720,
10 fps), re-exports it with the default replay settings, decodes both videos with FFmpeg and compares them
frame by frame. No recording is committed - generated media is not - so the run is recorded from the
committed HTML fixture on demand.

- **Metric** - per frame pair, the mean absolute RGB channel difference normalized to 0..1 (0 means
  identical, 1 means every channel is opposite). It is dependency-free, directly interpretable and
  insensitive to codec rounding, while a structural drift (a shifted frame, a different motion profile)
  dominates codec noise by orders of magnitude. `changedPixels` (pixels with a channel off by more than
  16/255) is reported for diagnosis.
- **Report** - compared frames, mean, nearest-rank p95, worst frame with its index and presentation time,
  the tolerance and pass/fail. The check fails when any tolerance bound is exceeded or the two videos have
  different frame counts.
- **Tolerance** - mean ≤ 0.5%, p95 ≤ 1%, worst frame ≤ 2% (`REPLAY_FIDELITY_TOLERANCE` in
  `packages/core/src/replay/fidelity.ts`). A default record/replay pair measures 0, so these bounds are
  headroom for codec and FFmpeg-build variation, not for a changed render.

The measurement needs Chromium and FFmpeg, so it is opt-in: `pnpm test` and CI run only the metric's unit
tests (`packages/core/src/replay/fidelity.test.ts`). Run `pnpm replay:fidelity` on a qualification machine;
`pnpm replay:fidelity:keep` retains the run and `fidelity-report.json` under `artifacts/replay-fidelity/`.
Each invocation records a new run, so numbers are per-run, not comparable across runs. `run.json` stores
neither the record-time pace nor a theme override, so a run recorded with those flags must be re-exported
with matching flags - the check compares defaults on both sides.

Baseline on Windows (2026-12-23, FFmpeg 9.0, Chromium via Playwright 1.65): 37 frames compared, mean 0,
p95 0, worst frame 0 - the replay re-export is byte-identical at the frame level for a default run. As a
negative control, re-exporting that same run with `--pace fast` measured mean 0.32%, p95 2.72% and worst
frame 3.03%, failing the p95 and max bounds: the tolerance separates a changed replay setting from codec
noise.

## 5. Software quality

| Criterion            | Question                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Simplicity           | Could a new contributor understand this module in one sitting?                                                       |
| Readability          | Are names and control flow self-explanatory; do comments explain only the non-obvious?                               |
| Dependency restraint | Does every dependency earn its place versus the platform or a few lines?                                             |
| Maintainability      | Is there one place to change when the behavior changes?                                                              |
| Architecture clarity | Do the module boundaries match the documented data flow?                                                             |
| Reliability          | Do failure paths produce clear errors and leave no half-written artifacts?                                           |
| Performance          | Is work bounded; are there obvious O(n²) or unbounded memory paths?                                                  |
| Security             | Do the invariants in [engineering-standard.md §4](engineering-standard.md#4-journey-specific-boundaries) still hold? |
| Privacy              | Does anything leave the machine or log sensitive page content?                                                       |

## 6. Studio and contributor experience

| Area                   | Check                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Usability              | Plan → edit → preview → record → play → export works without a hidden step.                                                             |
| Accessibility          | Full keyboard path, visible focus, labeled controls, contrast, reduced-motion respect.                                                  |
| Responsiveness         | Usable at 1280px wide and on the default 1080p layout; no clipped panels.                                                               |
| Error handling         | Invalid URL, unreachable target, failed record and canceled job each show an actionable message.                                        |
| Installation           | A clean checkout follows the README without undocumented steps.                                                                         |
| Documentation accuracy | Every documented command exists and does what it says.                                                                                  |
| Developer setup        | `pnpm install`, then `pnpm build`, the Playwright install from CONTRIBUTING.md, then `pnpm test`, works from scratch on a supported OS. |
| First contribution     | A newcomer can complete a trivial change using only CONTRIBUTING.md.                                                                    |

## 7. Branding and art direction

Journey's identity (logo, palette, direction) is liked and preserved. Refinement standards for later work:

- **Originality** - no generic AI-generated or template-looking assets.
- **Intentional typography** - a real type hierarchy, not default stacks everywhere.
- **Composition** - deliberate spacing and alignment; nothing floats by accident.
- **Visual hierarchy** - a viewer knows where to look first.
- **Motion identity** - consistent easing and pacing across site, Studio and demo.
- **Technical editorial design** - diagrams and screenshots are placed and captioned like a good manual.
- **Appropriate richness** - crafted detail without decoration for its own sake.
- **Consistency** - site, README, Studio and video share one visual language.
- **Evidence** - compare against references; the founder approves substantial changes.

## 8. Validation matrix

| Change touches                | Minimum validation                                                              |
| ----------------------------- | ------------------------------------------------------------------------------- |
| Docs only                     | `pnpm format:check` and `pnpm check:links`                                      |
| Protocol / schema             | `pnpm verify`; round-trip and backward-compatibility tests                      |
| Planner / explorer / actor    | `pnpm verify`; integration test against fixtures; watch a preview               |
| Motion / compositor / capture | `pnpm verify`; `pnpm record:e2e`; inspect frames and `ffprobe`; watch the video |
| Replay / export               | `pnpm verify`; `pnpm replay:fidelity`; compare the printed drift report         |
| CLI                           | `pnpm verify`; run the affected commands manually                               |
| Studio UI/API                 | `pnpm verify`; keyboard + error-state check; screenshot                         |
| CI / tooling                  | Validate workflow syntax; run the equivalent local command; check permissions   |
| Security boundary             | `pnpm verify`; targeted adversarial test; independent review                    |
| Release                       | Full checklist in [release-and-maintenance.md](release-and-maintenance.md)      |
