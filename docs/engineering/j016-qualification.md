# J016 qualification - cinematic motion and presentation

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

This record covers the J016 campaign: natural cursor motion, interaction
choreography, scroll presentation, intelligent camera framing and zoom,
navigation continuity, pacing, and truthful presentation configuration. It is
engineering evidence, not a claim of cinematic excellence; human evaluation
remains pending.

## Environment and baseline

- Node.js 22, pnpm 11, Chromium (Playwright 1.65), FFmpeg on `PATH`, Windows 11.
- Baseline code: `feat/j015-demonstration-intelligence` @ `461327a` (the last
  locally qualified state: 129 passing tests, three opt-in suites skipped).
- J016 was developed on `feat/j016-cinematic-direction`, based on that commit.
  No campaign was merged or rewritten.
- Preserved J015 comparison set: `artifacts/j015/comparison/<fixture>/`.
- A fresh J016 baseline set was recorded from the same J015 planner before any
  change: `artifacts/j016/recordings/j016-baseline/` (includes the held-out
  shop fixture, which J015 only planned).

## Motion baseline (measured before changes)

The current engine was measured by applying its motion planner to the real J015
timelines (`artifacts/j016/baseline/motion.json`). Findings:

- The cursor always started at the viewport centre and travelled in a straight
  line with one cubic ease; a 593-1000 px first move reached peaks of roughly
  3,300-4,700 px/s at `pace: fast`.
- Travel duration ignored target size entirely: a 13 px checkbox and a
  187 px field at the same distance took the same time.
- The cursor stayed visible on the new page after navigation, at coordinates
  that no longer meant anything, and the first move after a page change
  dragged it across the whole page.
- Every framing event produced its own camera zoom-in: the camera panned
  between adjacent form fields and never zoomed out. The forms run spent
  9,015 of 10,295 ms above 1.05x zoom.
- The camera held its zoom while the page scrolled underneath it (landing
  scrolled 1,114 px back to the top inside a 1.5x shot), then panned quickly to
  the next target.
- `presentation.motion` and per-step `motion.zoom`/`motion.durationMs` were
  accepted by the schema but ignored.

## Research and reuse decisions

Focused research (December 2026) covered software demonstration tools, motion
systems and automatic cinematography:

- **Screen Studio** (proprietary, macOS) records the pointer separately from
  pixels, smooths the path, hides the cursor when idle, ripples clicks, and
  balances automatic zooms around the action. Its published animation guide
  offers cursor animation styles and "focused" versus "smooth" screen motion.
  Used as a behavioral reference only.
- **OpenScreen** (MIT, https://github.com/getopenscreen/openscreen) documents
  its deterministic auto-zoom: group clicks less than 3 s apart when they fit,
  choose the deepest of 1.25x/1.5x/1.8x that keeps every click in view with a
  margin, lead in half a second before the first click, hold 1.5 s after the
  last, and stay wide for at least 1.5 s between zooms. Journey independently
  implements the same principles (grouping, bounded zoom, target visibility,
  margin, overview between regions).
- **Recordly** (AGPL-3.0, https://github.com/webadderallorg/Recordly) is
  documented as using 30 Hz normalized cursor telemetry, click clustering
  (2.5 s), 500 ms padding and a damped-spring cursor smoother. Its license is
  incompatible with reuse; it was a behavioral reference only and no code was
  copied.
- **Screenity** (GPL-3.0) is a browser recorder with live cursor spotlight and
  click ripples; its zoom editing is a paid cloud feature. Behavioral
  reference only.
- **Cap** and other recorders in the category offer auto zoom in their editors;
  no license claim is made here because it was not verified.
- **Fitts's law** (Shannon formulation, `MT = a + b log2(D/W + 1)`;
  MacKenzie 1992, NN/g) predicts human pointing time from distance and the
  target's smaller dimension. Journey uses it to choose cursor travel time.

Reuse decision: **no new dependency**. The required pieces are a few pure
functions (easing, grouping, clamping) that must agree exactly with Journey's
own timeline and coordinate spaces; a spring or animation library would add a
second motion model without improving the result. No code was copied from any
project.

## Implementation

All work stays inside the existing engine; the action protocol is unchanged
(`SCHEMA_VERSION` stays 1).

- **Cursor** (`packages/core/src/motion`): Fitts-aware travel time (distance and
  target size), minimum-jerk velocity (zero velocity/acceleration at both
  ends), a small deterministic quadratic bow, arrival ~90 ms before the
  interaction, fade-in, hiding across page changes, and a short dotted trail
  that only appears while the cursor moves. The first move starts near its
  target instead of the viewport centre.
- **Camera**: interactions are grouped into shots (same region, bounded union,
  no page change or scroll in between); one stable framing per shot with
  context margins; hysteresis avoids trivial scale changes; navigation and long
  scrolls return to the overview; distant jumps pass through the overview when
  there is time; a final pull-back shows the end state in context. Every move
  settles before the interaction it frames. Targets stay fully in frame.
- **Interaction choreography**: the cursor arrives, the camera settles, the
  real interaction runs, and the result is held before the next step. Holds
  differ by action type (a state-changing click is held longer than a hover),
  and a bounded DOM-quiet wait gives delayed applications time to respond
  without adding a fixed delay.
- **Scroll**: ineffective-scroll suppression is preserved (regression test
  extended for a repeat scroll into a nested container), duration scales with
  distance, easing is cubic in/out, and the in-page scroll mechanics are
  unchanged.
- **Pacing**: per-action holds replace one fixed post-interaction delay; long
  scrolls no longer combine with an aggressive zoom.
- **Presentation configuration**: `presentation.motion: "none"` now keeps the
  overview and snaps the cursor (reduced motion); `step.motion.zoom` bounds the
  camera for that step and `step.motion.durationMs` overrides its hold.
  `presentation.width/height` remain a fixed 1920x1080 stage and are deferred
  to J017.

## Objective results

Method: the J015 planner produced the same step list for both labels (verified
per fixture), so the comparison isolates presentation. Baseline motion figures
were computed with the J015 engine over equivalent J015 runs before the changes
(`artifacts/j016/baseline/motion.json`); improved figures come from the final
J016 recordings (`artifacts/j016/metrics-j016-improved.json`). Both use
`pace: fast`. "Cursor peak" and "camera peak" are sampled at 5 ms; "zoomed" is
time above 1.05x zoom; "translation" is total camera centre travel in viewport
pixels. Lower is not automatically better: see the notes.

| Fixture      | Duration (before -> after) | Frames    | Cursor peak px/s | Camera peak px/s | Time zoomed ms | Cursor travel px | Camera translation px |
| ------------ | -------------------------- | --------- | ---------------- | ---------------- | -------------- | ---------------- | --------------------- |
| landing      | 10,689 -> 8,545            | 88 -> 119 | 2,805 -> 2,430   | 3,100 -> 1,891   | 5,735 -> 3,840 | 1,496 -> 1,003   | 727 -> 1,469          |
| spa          | 6,112 -> 2,967             | 3 -> 3    | 4,359 -> 370     | 3,100 -> 1,891   | 1,130 -> 985   | 923 -> 48        | 367 -> 734            |
| forms        | 12,538 -> 10,538           | 100 -> 99 | 2,798 -> 1,520   | 3,100 -> 1,891   | 9,015 -> 8,500 | 1,839 -> 1,296   | 685 -> 734            |
| dashboard    | 5,064 -> 4,288             | 18 -> 17  | 4,533 -> 428     | 3,100 -> 1,891   | 2,430 -> 1,815 | 1,022 -> 110     | 367 -> 734            |
| configurator | 4,209 -> 3,792             | 5 -> 5    | 4,720 -> 354     | 3,100 -> 1,891   | 1,720 -> 1,750 | 1,054 -> 102     | 367 -> 734            |
| hostile      | 4,382 -> 3,530             | 4 -> 4    | 4,281 -> 338     | 3,086 -> 1,891   | 1,130 -> 980   | 909 -> 48        | 367 -> 734            |
| shop         | 11,126 -> 10,383           | 89 -> 106 | not measured     | not measured     | not measured   | not measured     | not measured          |

Other measured signals (all seven improved runs unless noted):

- Targets clipped by the camera: **0** (every framed interaction box was fully
  inside the visible viewport at its event time).
- Zero-distance scroll events: **0**; meaningful scrolling: landing 2 scrolls
  (2,228 px), shop 2 (1,896 px).
- Camera keyframes for the forms run fell from 13 to 7: six interactions now
  share one shot instead of re-framing per event. Short runs gained keyframes
  (3-5 -> 5) because the camera now returns to the overview at the end, and
  camera velocity peaks dropped about 39% with the quintic ease.
- Cursor reversals rose in some runs because the bowed path and grouped travel
  change direction more often; this is a path-shape metric, not a defect count.

Read these honestly:

- Durations are wall-clock and sensitive to machine load and real browser
  typing latency. An intermediate run had one 12.8 s configurator recording;
  re-recording the same project three times gave 4.0 / 3.7 / 3.7 s, and the
  final set is 3.8 s. That outlier is not part of the final artifacts, but it
  is why duration is not treated as a structural metric.
- Camera translation increased because the camera now returns to the overview
  after the last shot (an intentional outro) and after page changes or long
  scrolls. Each move has a purpose; total displacement alone is not a quality
  score.
- In the forms run the camera stays zoomed for most of the video by design: all
  six interactions are in one form region, so one stable wide shot replaces
  repeated zoom-in/pan cycles. The win there is framing stability, not less
  zoom.
- Cursor travel distance fell mainly because the first move starts near its
  target instead of at the viewport centre.

## Representative recordings

- Fresh baseline (J015 engine): `artifacts/j016/recordings/j016-baseline/`
- Improved (J016 engine): `artifacts/j016/recordings/j016-improved/`
- Side-by-side copies and media inspection:
  `artifacts/j016/comparison/<fixture>/{baseline,improved}.mp4` plus
  `index.json` with ffprobe output.
- Motion telemetry: `artifacts/j016/metrics-j016-improved.json`.
- Controlled motion example (a real captured frame with an isolated cursor
  move): `artifacts/j016/controlled/`.
- Human evaluation rubric: `artifacts/j016/human-eval-rubric.md`.

`artifacts/` is gitignored; recordings are local deliverables.

## Human visual evaluation

**Pending.** The rubric exists, but no independent human viewer has scored the
recordings. No subjective score is claimed. Frame sampling was used for
engineering review (composition, clipping, framing), which is not a substitute
for watching the videos at normal speed.

## Security qualification

No browser privilege, origin rule, containment check or action validation was
changed. The only new in-page code is a read-only `MutationObserver` used to
wait for DOM quiet, bounded to 700 ms and wrapped so a destroyed context cannot
fail a run. No additional interactions are performed for visual effect; all
cursor and camera motion is composited from real recorded events.

## Repository and integration state

- J016 branch: `feat/j016-cinematic-direction`, based on J015 @ `461327a`.
- Intended integration order is unchanged: J000 -> J010-S/Q/R2 -> J013-J014
  -> J015 -> J016.
- PR #41 (J000 into `main`) is open and mergeable with no CI status checks
  reported; the historical GitHub Actions startup failure remains unresolved.
  No campaign has been merged.
- Integration risk: each campaign is a dependent layer; merging out of order
  or skipping re-verification would combine unqualified states. Do not merge
  without maintainer authorization.

## Independent review

A scoped read-only agent with a fresh context reviewed the diff against the
J015 baseline (independence disclosed: same provider, no shared conversation).
It ran typecheck, lint and formatting itself and exercised the motion math
against constructed timelines. Security review found no regression. The
justified findings were resolved:

- A same-millisecond page change could leave the cursor hidden forever.
- An explicit `motion.zoom` could crop a large target and could be silently
  ignored by hysteresis; it is now a cap that never crops.
- The DOM-quiet wait could hang on a hidden page (paused rAF); it now has an
  in-page fallback timer.
- Even a small scroll between interactions now starts a new shot, so boxes from
  different scroll positions are never unioned.
- A camera reset immediately after a shot is no longer dropped.
- The cursor is fully visible at an interaction that had no travel room, the
  dotted trail is suppressed in reduced-motion mode, and an unreachable
  camera-cue branch was removed.
- `step.motion.durationMs` is a true override of the default hold (an earlier
  draft treated it as a minimum).

Remaining accepted gaps: the canvas drawing itself (cursor shape, trail) is
verified by frame inspection rather than unit tests; hysteresis, the far-jump
overview pass and the outro are covered indirectly by the recording metrics.

## Validation

- `pnpm verify`: build, lint, format check, link check, typecheck and tests all
  passed (155 tests passed, 4 opt-in suites skipped).
- `pnpm record:e2e:keep`: passed against the fixture server on the final
  tree; the kept video is H.264 1920x1080 at 30 fps with no audio (frame count
  varies with repaint activity).
- J016 recordings: seven automatically planned demonstrations per label;
  verified with `ffprobe` (H.264, 1920x1080, 30/1 fps) and compared with the
  identical J015 plans.
- `artifacts/` is gitignored, so recordings, telemetry and frame extracts are
  local evidence; every number above is reproducible from the commands in
  this repository.

## Known limitations

- Human evaluation is pending; cinematic quality is not established.
- Frame-on-change capture still produces very few frames for static
  demonstrations; the compositor is smooth but the footage cannot show what the
  browser did not repaint. This remains a J017 capture/media concern.
- `presentation.width/height` are not applied.
- The camera groups by geometric proximity and timing heuristics, not by
  application semantics; a very long single-form workflow is framed as one
  wide shot.
- The dotted trail is an overlay embellishment; it does not represent actual
  pointer input, which Playwright does not render.
- Duration comparisons across labels are sensitive to machine load; motion
  metrics are derived from the plans, not from wall-clock encoding time.

## Recommended J017 scope

Capture timing and media semantics: presentation timestamps versus wall clock,
frame-on-change cadence versus encoded frame rate, configured presentation
width/height, and any remaining export lifecycle issues.
