# J017 qualification - media integrity

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

This record covers the J017 campaign: capture timing, frame reconstruction,
presentation dimensions, compositor correctness, recording/export lifecycle and
media verification. It is engineering evidence, not a claim of cinematic
excellence; human evaluation remains pending (see the J016 and J017 rubrics).

## Environment and baseline

- Node.js 22.23.5, pnpm 11.9.0, Chromium (Playwright 1.65.2), FFmpeg 9.0,
  Windows 11.
- Baseline code: `feat/j016-cinematic-direction` @ `71df9f3` (the last locally
  qualified state: 155 passing tests, four opt-in suites skipped).
- J017 was developed on `feat/j017-media-integrity`, based on that commit.
- `main` is `1dbac33`; the campaign chain is linear and every predecessor is an
  ancestor of the J016 tip, so integration is a fast-forward, not a set of
  merges. Nothing was merged or rewritten.

## Preservation and integration state

- Local backups in `journey-backups\`:
  `campaign-history-2026-12-10.bundle` (all local refs through J016, 2,711,037
  bytes) and `campaign-history-2026-12-11-j017.bundle` (through J017,
  2,762,303 bytes). Both were verified with `git bundle verify` ("records a
  complete history") and by cloning into a temporary directory and comparing
  the expected tips (`71df9f3` and `fb5d1da`).
- Integration order: `main` -> J000 `5fe4912` -> J010 `b1f31fe` ->
  J013-J014 `693e030` -> J015 `461327a` -> J016 `71df9f3` -> J017.
- PR #41 (J000 into `main`) is open and mergeable, with no status checks. Its
  last runs on `5fe4912` ended in `startup_failure` with zero jobs; the API
  attributes them to a synthetic `BuildFailed` workflow (empty name, path
  `BuildFailed`), which is the documented fingerprint of an account billing
  lock or GitHub-side failure for private repositories, not of a YAML error.
  `actionlint` 1.7.12 reports no problem in either workflow file, which has not
  changed since that commit. The repository is private, and the available token
  cannot read billing settings, so the exact cause was not confirmed. It is
  outside local control until the maintainer checks Billing & plans.
- No PRs exist for J010-J017: the branches are local. The maintainer must push
  and open them (or fast-forward `main` directly) after CI is restored.

## Baseline capture pipeline

The flow is: real browser interaction (Actor, Playwright) -> screencast JPEG
frames (Playwright `page.screencast`) -> interaction timeline -> motion plans ->
canvas composition at the presentation stage -> raw RGBA to FFmpeg -> H.264 MP4
-> run manifest.

Timing sources found before the changes:

| Source                              | Clock                                   | Used for                                       |
| ----------------------------------- | --------------------------------------- | ---------------------------------------------- |
| `Date.now() - startMs`              | wall clock                              | actor events, frame arrival time, timeline end |
| CDP screencast metadata `timestamp` | browser epoch seconds (frame swap time) | available from Playwright but ignored          |
| FFmpeg rawvideo input               | fixed output rate                       | encoded presentation timestamps                |
| MP4 container                       | derived from the encoder                | stream and container duration                  |

The frame timestamp was therefore the frame's _arrival_ in Node, not when the
browser presented it. A live probe shows the browser's frame-swap timestamp is
epoch-based and agrees with Node's wall clock to roughly 10 ms; frame arrival is
typically 8-33 ms later than presentation in the representative recordings and
can be seconds later under load (one recorded run: 2.4 s). The previous
`run.json` `durationMs` was the planned duration, not the encoded one (J016
landing: manifest 8734 ms, actual media 8766.667 ms).
`presentation.width/height` were accepted by the protocol and ignored by the
renderer, and `export` ignored the stored project's theme and fps.

## Research and reuse decisions

- **Playwright 1.65 Screencast** (official API types in the installed package):
  `onFrame` provides `{ data, timestamp, viewportWidth, viewportHeight }`.
  `timestamp` comes from CDP `ScreencastFrameMetadata.timestamp`, documented in
  the installed protocol types as `Network.TimeSinceEpoch` - the frame swap
  time in seconds since the epoch. Frames are damage-driven; `fps` only sets
  `maxFramesInFlight` (5, or 10 above 30 fps) in Chromium, it does not throttle.
  The frame acknowledgement is sent only after the `onFrame` callback resolves,
  which is the natural backpressure point.
- **Playwright native video** (WebM) exposes no per-frame timestamps or frame
  control (already rejected in ADR 0002).
- **Direct CDP screencast** exposes nothing Playwright does not already pass
  through, at the cost of owning the session lifecycle (ADR 0002).
- **WebCodecs** is browser-side encoding; it would not improve a Node-side
  compositor that must transform the frames anyway.
- **OpenScreen** (MIT) remains a behavioral reference for auto-zoom; no code
  was copied.

Decision: keep the existing architecture (Playwright screencast -> Node
compositor -> FFmpeg) and use the timestamp and pixel APIs already present. No
new dependency was added.

## Timing model

`packages/core/src/capture/clock.ts` defines one recording clock:

- The run clock is monotonic (`performance.now()`), with its origin at capture
  start, so browser setup is not part of the demonstration.
- A browser epoch timestamp maps onto it by subtracting the wall-clock value of
  the same origin (`epochMs - wallOrigin`). Browser and Node run on the same
  host and share the system clock; the conversion is one subtraction, not a
  synchronization framework.
- Interactions and the timeline end use the monotonic clock; frame
  presentation times use the browser's frame-swap timestamp converted as
  above.

Every captured frame keeps both times: `tMs` remains the arrival time (its
legacy meaning is unchanged) and `presentedAtMs` is the browser time, floored so
a stored time is never later than the browser's own. Composition prefers
`presentedAtMs` and falls back to `tMs` for legacy runs. The clock assumes no
wall-clock step during a run (NTP slew is negligible over the 180 s bound);
ordering preserves the recorded order, but no local heuristic can repair a
timestamp that a clock step made wrong, so times are never clamped forward.

## Frame reconstruction

`packages/core/src/capture/frames.ts`:

- Frames are stably sorted by presentation time (repairing out-of-order
  delivery, which was observed at capture start), duplicates keep arrival
  order so the newest content wins, and frames with unusable times are left
  out of composition but kept in the manifest.
- Output frame `t` uses the newest source frame at or before `t` (binary
  search): never a future state, and legitimate reuse across static gaps.
- Nothing is synthesized: a static page reuses its last real frame while the
  camera and cursor keep animating; before the first frame the stage shows its
  backdrop rather than inventing page content.
- The planned length is `max(1 s, timeline end + 1.2 s hold, last frame + hold)`;
  the encoded duration is the rendered frame count at the output rate, so the
  manifest and the media agree exactly (within the frame rounding that is now
  documented).

## Capture correctness

- The screencast is damage-driven: low average raw FPS is not a defect. A
  probe of continuously animating content delivered 170 frames in 2.8 s (~60
  fps) even with `fps: 30` requested, while a static hold delivered none.
- Arrival lag over the seven representative recordings is 8-33 ms median and
  21-164 ms maximum (arrival minus browser presentation time); before J017 the
  arrival time was what the compositor used.
- A delayed application state change (the delayed fixture replaces its
  placeholder after 2 s) is captured: the J017 recording contains the late
  frame 2.02 s after the load frame.
- Frame storage failures (for example a full disk) no longer throw inside the
  screencast callback, which would leave the frame unacknowledged. They are
  recorded and reported as a run failure after the actor finishes.
- Frame storage is also bounded by free disk: the capture checks the volume
  every 30 frames and stops storing below 512 MB free with a clear error,
  instead of filling the disk or failing on a cryptic write. The floor covers
  the following encode, which writes its video to the same volume; it is not a
  product limit on recording length. The manifest reports `framesBytes`.
- Frames delivered after `screencast.stop()` are not possible: Playwright drops
  `onFrame` before awaiting the stop, and the callback is synchronous.

## Presentation dimensions

- `presentation.width/height` now set the output stage. The application
  viewport stays 1920x1080, so changing the output resolution scales the
  composition instead of changing the application's responsive layout.
- The page area is fitted to the captured viewport's aspect ratio inside
  proportional margins; 1920x1080 keeps the exact previous geometry, and a
  non-16:9 stage letterboxes instead of stretching.
- Supported: even dimensions from 320x240 to 3840x2160 (H.264 yuv420p needs
  even values). Odd, fractional or larger values are rejected with a clear
  error before a browser starts, never silently rounded or ignored.
- Precedence: an explicit API option > the stored project's presentation >
  the documented default (1920x1080, 30 fps, dark, smooth). The CLI exposes
  theme, pace and an export `--size` override; the project file carries size,
  fps and motion.
- `validateProject` reports an unsupported stage as an `unsupported-presentation`
  error, so `journey validate` agrees with what `journey record` can produce.
- Studio's completion panel and record button report the actual output size
  and rate instead of a hardcoded 1920x1080 at 30 fps.

## Compositor correctness

- One transform projects the page, cursor, ripples and highlights from viewport
  to stage coordinates; the layout, not constants, defines the page box.
- Overlay sizes (cursor, trail, ripple, highlight, caption) scale with the
  stage, so a 720p export is the 1080p picture at 2/3 size.
- Regression coverage: the coordinate mapping tests remain, and a direct
  canvas rendering test draws a four-quadrant image through `drawStage` and
  reads pixels back at projected positions (1080p and 720p), checks the margin
  stays background, and checks that no page content is drawn before the first
  frame. No large image snapshots were added.

## Recording and export lifecycle

`RunManifest.status` is now a terminal outcome with an explicit meaning:

| Status      | Meaning                                                                     |
| ----------- | --------------------------------------------------------------------------- |
| `completed` | Every requested artifact exists; a requested video is present.              |
| `captured`  | The browser recording finished and no export was requested (`--no-export`). |
| `failed`    | The run or its export failed; `error` explains it.                          |
| `cancelled` | The run or its export was cancelled.                                        |

- F-014 (completion without valid output) is resolved: an export requested
  with zero frames fails instead of silently skipping; encoder failures are
  written to the manifest before the error propagates; a run is never
  `completed` without its video.
- Every terminal path writes a manifest: a launch, context or capture-start
  failure records `failed` (or `cancelled`) instead of leaving an invisible
  half-run, and a browser close error never masks the run's real outcome.
- FFmpeg writes `demo.mp4.part.mp4`, which is renamed over the output only
  after a successful, non-empty encode. A failed or cancelled re-export leaves
  the previous valid video untouched; partial files are removed, and an output
  file that cannot be replaced (open in another program) is reported with the
  kept partial path.
- Run directories are created exclusively (`mkdir`, retry with `-2`, `-3`, ...)
  so two runs in the same millisecond cannot share frames (F-022).
- The CLI aborts recordings and exports on Ctrl+C through the cancellation
  path (manifest `cancelled`, browser and encoder closed), and removes its
  signal listeners afterwards.
- Existing recordings are never deleted or overwritten: a new run always gets
  a new directory, and re-export only replaces a file after success.

## Manifest and media contract

| Field               | Meaning                                                                   |
| ------------------- | ------------------------------------------------------------------------- |
| `frames`            | Raw browser frames captured (damage-driven, not the video's frame count). |
| `framesBytes`       | JPEG bytes stored for the run's frames. New, optional.                    |
| `captureDurationMs` | Wall-clock interaction span on the run clock. New, optional.              |
| `durationMs`        | Encoded media duration; null when no video exists.                        |
| `output`            | Encoded width, height, fps and frame count. New, optional.                |
| `failureStage`      | `capture` or `export` for a failed run. New, optional.                    |
| `viewport`          | Browser viewport used for capture (1920x1080).                            |

Legacy manifests without the new fields still parse (`listRuns`, Studio, and
re-export). `presentedAtMs` is an optional addition to `frames.json`; legacy
files remain valid because `tMs` keeps its arrival-time meaning. No protocol
schema changed (`SCHEMA_VERSION` stays 1).

## Media verification

Every J017 representative recording is checked with ffprobe (H.264, the
configured width/height, output rate, frame count, stream and container
duration, no audio) and fully decoded (`ffmpeg -f null -`), not merely checked
for existence. The J017 controlled media test additionally checks that a
failed encode writes nothing, a cancelled one leaves no partial file, a failed
re-export preserves the previous bytes, a missing frame file reports its real
cause rather than the encoder error caused by the kill, a frame stamped after
the timeline end extends the media to cover it, and a failed export is
reconciled by a successful re-export while a capture failure is not.
Frame-count tolerance is one output frame; duration comparisons use ffprobe's
microsecond values.

## Efficiency

Measured on the preserved J016 landing run (100 source frames, 263 output
frames, same plans):

| Measurement                  | Result                                                                  |
| ---------------------------- | ----------------------------------------------------------------------- |
| Per-frame composition phases | readback dominant, then decode, draw, encode                            |
| `getImageData` readback      | ~44.7 ms/frame                                                          |
| `canvas.data()` readback     | ~36.9 ms/frame                                                          |
| 1080p composition throughput | ~14 fps before the readback change, ~25 fps after (10.0-10.6 s per run) |
| 720p composition throughput  | ~55 fps                                                                 |
| Output fidelity              | the two 1080p encodes hash identically (`47D633...42C3`)                |
| Output size                  | 1,212,825 bytes (1080p), 746,253 bytes (720p)                           |
| Node RSS after composition   | ~95 MB before, ~190 MB peak                                             |

The readback change was adopted because it is measurable and lossless (the two
encodes hash identically). No caching, streaming or worker architecture was
added: the remaining cost is canvas rasterization and H.264 encoding, and no
measured evidence justifies a larger change. Frame JPEGs are decoded once per
distinct source frame; buffers are bounded by the screencast's in-flight limit
and awaited backpressure. Throughput numbers vary with machine load (the same
workload measured 14-25 fps across runs), so they are reported as ranges.

## Representative recordings

Generated with the J015 automatic planner and the J016 motion system, one per
fixture (landing, spa, forms, dashboard, configurator, hostile, held-out shop),
plus alternative-resolution and delayed-content cases:

- Improved set: `artifacts/j017/recordings/j017-improved/<fixture>/<run-id>/`
  with `demo.mp4`, `run.json`, `frames.json` and an `index.json` collecting
  frames, capture/media duration and frame-lag statistics per fixture.
- Alternative sizes: `artifacts/j017/recordings/j017-improved-resolutions/`
  (`1280x720`, `1920x1200`).
- Delayed application state change:
  `artifacts/j017/recordings/j017-improved-delayed/`.
- Composition measurements and phase split: `artifacts/j017/metrics/`.
- Capture, click-latency and readback probes: `artifacts/j017/probes/`.
- Human evaluation rubric: `artifacts/j017/human-eval-rubric.md`.
- Preserved earlier evidence: `artifacts/j015/`, `artifacts/j016/`.

`artifacts/` is gitignored, so these are local deliverables for playback. The
suite that produces them is `tests/e2e/j017-recordings.test.ts`
(`JOURNEY_J017=1`). J015 and J016 evidence is preserved unchanged.

## Human evaluation

**Pending.** The J016 and J017 rubrics exist, but no independent human viewer
has scored the recordings. No subjective score is claimed; frame inspection is
not a substitute for watching playback.

## Security qualification

No origin, containment, Host/Origin, session-token or action-policy check was
changed. New manifest fields are optional and validated as untrusted input; run
directory names remain derived from a sanitized slug and an exclusive mkdir;
frame file names keep their single-segment validation; the partial export file
lives in the requested output directory. Existing security regression tests
pass.

## Independent review

A read-only agent with a fresh context reviewed `71df9f3..HEAD` (independence
disclosed: same provider, no shared conversation). It ran typecheck, lint and
the test suite itself and probed the timestamp domain, `canvas.data()`
semantics, Windows rename behavior and the frame-timestamp bound. Findings and
resolution:

- **Frame timestamps were unbounded in `frames.json`** (untrusted input): a
  crafted `presentedAtMs` could make composition effectively infinite.
  Resolved: `tMs`/`presentedAtMs` are validated as finite, non-negative and
  within the one-hour run bound, with a regression test; the compositor also
  rejects an out-of-bound last frame defensively.
- **A compositor error was replaced by the FFmpeg error** that its own kill
  produced. Resolved: stream errors prefer the encoder message; decode and
  draw errors keep their own.
- **Renaming over a file that is open elsewhere fails on Windows.** Resolved:
  the failure is reported clearly and the successfully encoded file is kept at
  its partial path instead of being deleted.
- **Clamping negative presentation times could turn a later frame into an
  earlier one.** Resolved: times are used as recorded and never clamped
  forward.
- **A successful re-export could leave a stale failed manifest.** Resolved
  with the optional `failureStage`: an export-stage failure is reconciled on
  success, while a capture failure stays visible next to the produced video.
- **Setup failures left no manifest, and a close error could mask the real
  one.** Resolved: every terminal path writes a manifest and browser close is
  guarded.
- **Studio still hardcoded "Record 1080p".** Resolved: the label uses the
  project's presentation size.
- **Protocol sizes exceed what the renderer supports.** Resolved for early
  feedback: `validateProject` reports `unsupported-presentation`, and
  `journey export --size` overrides a legacy presentation.
- **Test gaps** around capture-only runs, cancellation, duration extension and
  failed-export recovery. Resolved with unit, media and E2E tests.
- **NITs** fixed: scaled page border, pre-aborted signal check, SIGINT
  listener cleanup, corrected comments, floored presentation times.
- Accepted remaining NIT: a frame-storage failure is reported after the actor
  finishes rather than aborting it immediately. The failure is still recorded
  in the manifest; aborting mid-run would add a second signal path for a rare
  disk failure.
- Not changed: the engineering standard's "valid 1080p H.264 MP4" quality
  wording is canonical. The maintainer should amend it to
  "presentation-size H.264 MP4" during integration.

## Validation

- `pnpm verify` on the final tree: build, lint, format check, link check,
  typecheck and tests passed - **198 tests passed, 9 opt-in tests skipped**
  (22 test files passed, 5 skipped).
- `pnpm record:e2e:keep`: **3 browser lifecycle tests passed** - the full
  record/export path, a capture-only run ending as `captured`, and a cancelled
  run ending as `cancelled` with its manifest.
- `JOURNEY_J017=1 pnpm exec vitest run tests/e2e/j017-recordings.test.ts`:
  **3 suites passed** - seven automatically planned demonstrations verified
  with ffprobe and a full decode, two alternative presentation sizes
  (1280x720, 1920x1200) recorded and probed, and a delayed application state
  change captured 2.02 s after the load frame.
- Media integration tests (`packages/core/src/capture/media.test.ts`): **9
  passed** with real FFmpeg - encoded metadata, encoder failure, cancellation,
  partial-file preservation, missing frame cause, post-timeline frame,
  failed-export reconciliation, capture-failure preservation and empty
  capture.
- The four opt-in suites were identified: record E2E, J015 recordings, J016
  recordings, J015 intelligence benchmark. The first and the J017 recording
  suite were executed. The J015/J016 recording suites were not re-run: they
  regenerate their own campaign evidence under a new label, and the J017 suite
  records the same seven automatic plans through the current engine with
  stricter media checks. The intelligence benchmark is a planner measurement
  untouched by J017 and was not re-run; that is the remaining qualification
  limitation of this campaign.
- One earlier full run, executed while the independent reviewer was also
  running the test suite, failed two load-sensitive tests (the delayed-fixture
  placeholder race and a navigation-containment `afterAll` hook timeout).
  Both files pass in isolation and the complete re-run above passed. Nothing
  in J017 touches those areas, but the failure is reported rather than hidden.
- Environment: Windows 11, Node 22.23.5, pnpm 11.9.0, Playwright 1.65.2
  Chromium, FFmpeg 9.0. Commit: the J017 branch tip.

## Known limitations

- Human evaluation is pending.
- The application viewport is fixed at 1920x1080; a 4K stage upscales the
  captured page rather than capturing more detail.
- Capture is damage-driven and capped at the CSS viewport; `fps` is not a
  throttle on Chromium. An output rate above the capture rate repeats real
  frames; it never invents content.
- The 180 s recording bound is unchanged and was not exercised again in J017.
- The click ripple is emitted at the browser's measured input dispatch time
  (`dispatchedAtMs`), which can trail the recorded event by tens to hundreds of
  milliseconds; see the synchronization correction below. Legacy timelines
  without the measurement fall back to the recorded time. The cursor and camera
  are intentionally settled earlier by the J016 choreography.
- Browser-timestamp mapping assumes a shared system clock and no wall-clock
  step during a run.
- Composition is single-process and CPU-bound; 4K exports are supported but
  slow.
- The renderer supports even sizes from 320x240 to 3840x2160; the protocol's
  structural bounds are wider, and `journey validate` reports the difference.
- A frame-storage failure (for example a full disk) is reported after the
  actor finishes rather than aborting it immediately.
- The engineering standard's quality wording still says "1080p H.264 MP4";
  the maintainer should update it to "presentation-size H.264 MP4".
- PR #41's Actions blocker requires maintainer-side billing/account access to
  confirm and resolve.

## Integration recommendation

Do not merge out of order. Restore Actions, confirm PR #41, then integrate the
linear chain in order (fast-forward is possible) and re-run `pnpm verify` plus
`pnpm record:e2e:keep` at the final tip. J017 adds no protocol change and no
dependency, so it integrates as another layer of the same chain.

## Synchronization correction (v0.2.0 follow-up)

The original statement that click latency is "within one to two output frames"
was based on the total duration of `locator.click()` (32-50 ms, 116 ms on the
first click), not on when the browser delivered the input. An instrumented
probe (`artifacts/j017/probes/click-dispatch.mjs`, ten clicks, one local run)
measures the trusted `click` event inside the page: dispatch happened
**48-354 ms** after the event was recorded (the first interaction took 344 ms,
the first click on the second target 150 ms), and the application's DOM changed
**0-12 ms** after dispatch. At 30 fps, 354 ms is about ten frame intervals, so
the earlier claim is withdrawn.

The Actor now records `dispatchedAtMs` from the real in-page event, and the
click ripple and target highlight use it. Cursor arrival and camera framing
still lead the interaction by design; the encoded output quantizes all of this
to 1/fps. The measurement is load-sensitive, which is exactly why the indicator
uses the observed dispatch rather than a fixed estimate.

## Recommended J018-J019 scope

- Human cinematic and synchronization evaluation of the accumulated recordings.
- Capture sharpness (larger capture viewport or device-scale-aware capture) if
  zoom readability becomes a demonstrated problem.
- Studio presentation controls (size/fps/motion) now that the engine honors
  them.
- Longer-run storage strategy if damage-driven 60 fps capture becomes a disk
  concern for multi-minute demonstrations.
