# Marketing claims manifest

> Public draft: evidence registry for the experimental integration candidate. Pre-promotion commit
> identifiers are omitted; reproduce harnesses on `promotion/blood-next-engine` before citing claims.

- Status: current engineering record, 2026-12-27 (updated after engineering pass 2). This is
  an experimental-branch evidence register, not release copy. Nothing here is approved for
  a public launch.
- Vocabulary and rules: [Qualification status model](qualification-status.md).
- Rule: every quantitative or qualitative launch claim must match an entry below. If a
  result is not listed here, do not use it in marketing. Do not attribute composition
  improvements to Blood Browser or Bloodshot: neither contributed to any measured result.

## Claim fields

Each entry records: exact wording, source evidence, source checkpoint, baseline, current
result, units, workload, host and operating system, sample count, limitations, release
status, and whether Blood or Bloodshot contributed directly.

## C1 - Studio real-browser qualification

- Exact wording: "Studio passed 21 of 21 automated real-browser checks, with no horizontal
  overflow at 320, 375, 768, 1024, 1440 or 1920 px, no measured contrast or target-size
  violations and no browser page errors, with a run and the presentation lab open during
  the responsive, contrast, target-size and keyboard sweeps."
- Source evidence: `node scripts/qualify-studio.mjs`; local report
  `artifacts/velocity/studio-qualification/report.json` (gitignored), screenshots, trace;
  logs `/tmp/qualify-studio8.log` (latest) and `/tmp/qualify-studio7.log` (first run).
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint (harness and Studio fixes); harness hardened and rerun in
  the recorded pre-promotion checkpoint (lab kept open through sweeps, canonical export step). Not rerun in pass 2
  because Studio UI and server were not changed.
- Baseline: no real-browser Studio qualification existed before this pass.
- Current result: 21/21 checks passed on both full runs; latest run (the recorded pre-promotion checkpoint) kept a
  recorded run and the presentation lab open during the sweeps: responsive overflow 0 and
  clipped 0 at all six widths; contrast violations 0; target-size violations 0 at 375 px
  and 1440 px; keyboard 28 of 28 distinct stops with visible focus. Lab check verified a
  complete clean run (`Fully evaluated — no findings`), a partial run (`Partially evaluated
— not a clean result`, 2 checks not evaluated), a real 1080x1920 variant preview, six
  comparison rows and a canonical export of `clean-technical` reporting `Export complete.
1920×1080 · 30 fps · balanced quality`.
- Units: check count, pixel widths, violation count.
- Workload: built Studio UI, local fixture server, Playwright Chromium headless; a
  UI-recorded run, a seeded 253-frame run, batch exports, seeded failed batch.
- Host / OS: local Windows 11 development host, Chromium via Playwright, headless.
- Sample count: 2 full harness runs (21 checks each); latest run is on the recorded pre-promotion checkpoint.
- Limitations: headless Chromium only; no screen-reader announcement test, no network
  throttling; does not prove visual beauty; batch/preview jobs are local; the keyboard
  check probes tab order and visible focus outlines only and does not activate every
  control; variant comparison is a diagnostics table, not a side-by-side visual
  comparison; Studio has no per-parameter variant customisation; semantic editing, visual
  comparison upgrade, Studio regeneration and CI maintenance are not implemented.
- Release status: experimental branch, unmerged. Not production-supported.
- Blood / Bloodshot contributed: no / no.

## C2 - Quality laboratory after context camera and first-frame fixes

- Exact wording: "All 10 quality-lab corpus cases were recorded in Chromium and exported
  as playable H.264 MP4s (9 at 1920x1080, 1 at 1080x1920); all 10 fully decoded in FFmpeg
  and matched ffprobe dimensions. Visual review of sampled stills and contact sheets
  passed 9 of 10 cases and failed 1 (portrait-social-clip, letterboxed and unreadable);
  no confirmed severe landscape framing defects remained in the sampled stills."
- Source evidence: `node scripts/qualify-quality-lab.mjs`;
  `artifacts/velocity/quality-lab/qualification.json` and `.md`; attached review
  `artifacts/velocity/quality-lab/visual-review-pass2.json`; prior review kept in pass-1
  backup `artifacts/velocity/quality-lab-before-pass2/`.
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint (contextBox framing and pre-roll first-frame hold); quality-lab
  runner from the recorded pre-promotion checkpoint; media recorded from the the recorded pre-promotion checkpoint working tree before that checkpoint,
  so the artifact's `commit` field records base the recorded pre-promotion checkpoint. Review timestamp is
  `2026-12-27T14:25:00Z`; reattaching the review updated `portraitCaseQualified` to `false`
  from the failing verdict.
- Baseline (pass 1, commit the recorded pre-promotion checkpoint): 3 pass, 5 needs-improvement, 2 fail;
  release-notes-scroll lost the left ~40% of the page for most of the film; zoom crops
  removed page context; first tile blank in several cases.
- Current result (pass 2): 10/10 recorded, exported and decoded, 0 failures. Landscape
  clips 1920x1080, 118-201 frames, 3.933-6.700 s, 91-566 KB; portrait-social case
  1080x1920, 122 frames, 4.067 s. Visual verdicts: **pass** - landing-overview,
  dashboard-operations, onboarding-questionnaire, form-workspace-request,
  pricing-comparison, docs-reports-walkthrough, modal-invite-dialog,
  release-notes-scroll, animated-waveform; **fail** - portrait-social-clip. First tile
  shows application content in every reviewed landscape case; release-notes-scroll keeps
  the full header row; wide-framing info findings note small body copy at 1080p in five
  cases.
- Units: cases, seconds, frames, pixels, bytes.
- Workload: 10 local fixture apps in `tests/fixtures/velocity-apps`, fixed authored steps
  with assertions, recorded with `recordProject` and composed with `exportRun`.
- Host / OS: local Windows 11 host, Chromium headless, FFmpeg/ffprobe 9.0.
- Sample count: 1 run per case in pass 2.
- Limitations: synthetic fixtures, single run; review is sampled contact sheets and
  selected full-resolution stills, **not full-motion playback**; portrait-social-clip
  still fails; wide framing reduces emphasis/zoom and body text is small at 1080p; pass-2
  portrait qualifications are covered separately in C10.
- Release status: experimental branch. Do not claim "cinematic quality" or "visually
  qualified" for the failed case or for motion quality.
- Blood / Bloodshot contributed: no / no.

## C3 - Record once, produce many

- Exact wording: "One dashboard recording produced six presentation variant exports
  without recapture; each decoded cleanly with 120 output frames. Render time was
  1,269-2,183 ms per export and file size 39-110 KB. Visual review still rates the set
  needs-improvement: landscape framing is fixed, but portrait-social output is not a
  usable social video for landscape sources."
- Source evidence: quality-lab report section `recordOnceProduceMany`; local files under
  `artifacts/velocity/quality-lab/variants/`; pass-2 review in
  `artifacts/velocity/quality-lab/visual-review-pass2.json`.
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint for pass-2 evidence; variant presets from the recorded pre-promotion checkpoint;
  Studio/CLI precedence from the recorded pre-promotion checkpoint and the recorded pre-promotion checkpoint.
- Baseline: presets existed as configuration only in an earlier checkpoint; pass 1
  exports looked close and letterboxed portrait.
- Current result (pass 2): clean-technical 1,507 ms / 91,111 B; cinematic-showcase
  2,183 ms / 110,635 B; release-fast 1,269 ms / 41,642 B; documentation-tutorial 1,884 ms
  / 94,158 B; minimal-capture 1,423 ms / 39,538 B; portrait-social 1,843 ms / 88,158 B
  at 1080x1920; each 120 output frames. Pass-1 RSS figures remain in the ledger.
- Units: milliseconds, bytes, frames.
- Workload: `dashboard-operations` recording, `exportRun` with variant export options,
  `workers: 1`, `cache: false`.
- Host / OS: local Windows 11 host, FFmpeg software H.264.
- Sample count: 1 export per variant in pass 2.
- Limitations: themes/pace differ, but clean-technical, cinematic-showcase and
  release-fast look close apart from theme and speed; no intro, outro, transition, callout
  or camera-change synthesis; portrait-social readability fails for landscape captures.
  Not "six materially distinct films".
- Release status: experimental.
- Blood / Bloodshot contributed: no / no.

## C4 - Variant default precedence

- Exact wording: "CLI and Studio exports apply explicit overrides first, then presentation
  variant defaults, then standard defaults (mp4, balanced); draft-quality Studio exports
  stay preview artifacts."
- Source evidence: `apps/cli/src/batch-command.test.ts`, `apps/cli/src/commands.ts`;
  `apps/studio/server/presentation.test.ts`; Studio lab harness check.
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint (CLI), the recorded pre-promotion checkpoint (Studio integration), the recorded pre-promotion checkpoint (hardening).
- Baseline: CLI `--format`/`--quality` defaults overrode variant defaults.
- Current result: focused Studio presentation tests 14 passed (6 server, 8 view helpers);
  CLI batch/commands tests 30 passed (prior checkpoint run); a real Studio UI export of
  `clean-technical` completed in the Playwright harness (the recorded pre-promotion checkpoint); server tests use
  `release-fast` defaults and explicit `quality: high` / `format: webm` overrides.
- Units: test count.
- Workload: unit/integration tests with small synthetic PNG frames, plus Studio Playwright.
- Host / OS: local Windows 11 host.
- Sample count: 1 test run each.
- Limitations: Studio keeps draft variants as previews by design; a canonical Studio
  export of release-fast/minimal-capture needs an explicit higher quality. Precedence was
  not changed in pass 2.
- Release status: experimental.
- Blood / Bloodshot contributed: no / no.

## C5 - Grafana OSS real-application qualification (pass 2)

- Exact wording: "Against self-hosted Grafana OSS 11.5.2 with a seeded seven-panel
  dashboard, Journey discovery visited 6 pages and found 143 elements in 18,981 ms. The
  automatic planner produced 2 steps and reported the outcome as blocked with a specific
  explanation: no discovered control offers 'last 24 hours' and the related collapsed
  controls were not opened by bounded discovery. Two manually authored objectives recorded
  in real Chromium and exported landscape 1920x1080 and portrait 1080x1920 H.264 MP4s; all
  four files decoded cleanly."
- Source evidence: `node scripts/qualify-real-apps.mjs`; local report
  `artifacts/velocity/real-apps/2026-12-27T14-43-11-056Z/report.json` (gitignored),
  stills and contact sheets. Seed: `scripts/real-apps/grafana/`.
- Baseline (pass 1): discovery 6 pages / 143 elements in 10.8 s; automatic plan executed 6
  actions and silently missed the stated outcome; two authored objectives exported all four
  files. Source commit the recorded pre-promotion checkpoint, hardened in the recorded pre-promotion checkpoint.
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint (outcome-aware planning, harness UI readiness wait, dynamic
  outcome reporting).
- Current result (pass 2): discovery 6 pages, 143 elements, 50 links, 12 hidden elements
  without prerequisite, page-limit stop, 18,981 ms diagnostics elapsed (21,036 ms CLI
  wall). Automatic plan: 35,711 ms, 2 steps (navigate + click "Time range selected: Last 6
  hours"), `outcome.status: "blocked"`; automatic plan recording captured 51 frames with
  `outcomeReached: false`. Authored objective 1 (switch to last 24 hours): 75 captured
  frames, 12.667 s, 380 output frames, landscape 387,961 B (11,317 ms), portrait 308,998 B.
  Authored objective 2 (share view): 44 captured frames, 9.267 s, 278 output frames,
  landscape 269,832 B (6,768 ms), portrait 246,403 B. All four decoded with matching
  dimensions.
- Units: pages, elements, milliseconds, frames, seconds, bytes.
- Workload: Grafana container on 127.0.0.1:3301, anonymous Viewer, provisioned test-data
  datasource and Operations overview dashboard; `recordProject` then `exportRun`
  (`workers: 1`, `cache: false`).
- Host / OS: local Windows 11 host, Chromium headless, FFmpeg 9.0. Docker CLI in pass 2
  could not reach the daemon pipe, so no additional application was started.
- Sample count: 2 harness runs across passes (pass 2 is the current report). Authored
  objectives remain single runs.
- Limitations: only 1 of 3 planned real applications; anonymous read-only viewer, no auth
  or persistence; authored objectives use manual steps, not the automatic plan; automatic
  plan does **not** achieve the objective; portrait exports fit desktop Grafana into
  1080x1920 and are unreadable on a phone; pass-2 clips were machine-validated only and
  were not visually reviewed again (pass-1 landscape review found readable framing but a
  share-view crop and blank opening, addressed in code without a new pass-2 image review).
  No full-motion playback review. The Grafana container is stopped at normal harness end;
  after a crash remove it with `docker rm -f journey-qual-grafana`.
- Release status: experimental.
- Blood / Bloodshot contributed: no / no.

## C6 - Prior verified baseline (checkpoint b468953)

- Exact wording: "The earlier checkpoint full verification recorded 1,425 passing tests
  (136 files, 16 skipped tests); Studio Playwright harness 21/21; capture benchmark
  53.79 fps with 0 dropped frames (252 frames in 4,685 ms); replay fidelity measured zero
  frame differences; real Chromium + FFmpeg recording and 1080p export passed."
- Source evidence: ledger entries and `/tmp/verify-next4.log` (the recorded pre-promotion checkpoint), plus earlier
  benchmark logs; pass-2 verification is recorded in C12.
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint (tests); pass-1 benchmark code at the recorded pre-promotion checkpoint / the recorded pre-promotion checkpoint /
  the recorded pre-promotion checkpoint.
- Baseline / current: these are prior-checkpoint numbers, single run, same host class.
- Units: tests, files, frames per second, frames, milliseconds.
- Workload: repository test suite; local fixture capture benchmark; replay fidelity
  fixture; E2E recording fixture.
- Host / OS: local Windows 11 host, Chromium, FFmpeg software encoder.
- Sample count: 1 run each.
- Limitations: do not present prior-checkpoint performance as pass-2 improvements; C12
  lists what was rerun in pass 2. Studio harness 21/21 was not rerun after pass-2 code
  changes (Studio UI/server unchanged).
- Release status: experimental branch baseline; no production default changed.
- Blood / Bloodshot contributed: no / no.

## C7 - Partial diagnostics are not clean

- Exact wording: "Presentation diagnostics show 'Fully evaluated — no findings' only when
  every check ran with timeline and frame evidence; without that evidence Studio shows
  'Partially evaluated — not a clean result' and lists the unevaluated checks."
- Source evidence: `apps/studio/src/lib/presentation-lab.test.ts`;
  `apps/studio/server/presentation.test.ts`; Studio harness check
  `lab:diagnostics-variants-preview-compare` evidenced an amber partial banner with
  "0 findings reported, but 2 checks could not be evaluated (timeline, frames)".
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint; rerun after hardening in the recorded pre-promotion checkpoint.
- Baseline: zero reported findings could be mistaken for a clean result when run evidence
  was absent.
- Current result: unit tests and a real-browser run verify the distinct wording, colour
  and semantic status; malformed evidence files add explicit notes.
- Units: checks, finding counts.
- Workload: Studio server tests; synthetic run with stored project and video but no
  timeline/frames; Playwright harness.
- Host / OS: local Windows 11 host.
- Sample count: 1 test run and 1 harness run.
- Limitations: analyzer thresholds are modeled, not validated against viewer studies;
  "complete" means checks ran, not that the film is good.
- Release status: experimental.
- Blood / Bloodshot contributed: no / no.

## C8 - Selective regeneration benchmark (pass 2)

- Exact wording: "On one controlled local three-scene fixture with three repeats per
  condition, selective regeneration preserved source files and byte-identical reused
  frames. Rendered outputs decoded at 1920x1080. In the audit-fix rerun, one changed scene
  saved 12.6% wall time with selective regeneration (8,983 vs 10,282 ms), multiple
  changed scenes cost 14.3% more wall time (11,341 vs 9,918 ms), and unchanged projects
  saved 64.5% in plan-only mode (3,425 vs 9,661 ms). A previous run of the same fixture
  showed different timing trade-offs, so these are single-run medians, not a general
  speedup claim."
- Source evidence: `pnpm benchmark:regeneration`;
  `artifacts/velocity/regeneration-benchmark/benchmark.json` and `.md`; audit-fix rerun
  generated at the then-current pre-promotion head with working-tree summary-check/rounding fixes (committed
  after the run); marketing copies under `artifacts/velocity/marketing-pass2/clips/regeneration/`.
- Source checkpoint (pre-promotion; not public ancestry): benchmark added in the recorded pre-promotion checkpoint; report/check fixes in the audit-fix commit
  after the recorded pre-promotion checkpoint.
- Baseline: selective execution existed and had integration tests, but no
  selective-versus-full measurement had been run before pass 2.
- Current result (audit-fix rerun): 27 case workers, 0 runtime failures. Medians:
  one-changed selective 8,983 ms (spread 13.6%) vs full 10,282 ms (3.9%);
  multiple-changed selective 11,341 ms (1.1%) vs full 9,918 ms (1.2%); unchanged
  plan-only 3,425 ms (0.2%) vs full 9,661 ms (0.2%); state-dependent blocked plan-only
  3,440 ms (0.3%); missing provenance rejected 24 ms median (12.5% spread), invalid
  provenance 31 ms (6.5%); peak process-tree memory 330-816 MB (no-output precondition
  workers report null). Three-state checks: rendered cases decoded at 1920x1080 with
  source unchanged; no-output cases report `no-output, source-unchanged` and null
  decode/dimension/reuse checks; reused frame SHA-256 checks passed where reuse occurred.
- Units: milliseconds, percent, MB, frames.
- Workload: local synthetic fixture with three scenes and seeded state; each measured case
  in a fresh Node worker process; parent samples process tree every 200 ms.
- Host / OS: local Windows 11 host, Node v22.23.5, Chromium, FFmpeg 9.0.
- Sample count: 3 repeats per condition (27 workers total).
- Limitations: one synthetic fixture on one host, not a general speed claim; selective
  eligibility is narrow (scene must start with own same-origin navigation and no earlier
  mutating interaction); output pacing differs between selective and full recapture
  because reused source timing is preserved; output was not visually reviewed; peak tree
  memory double-counts shared Windows pages; no Studio UI, dependency-aware expansion or
  approval workflow exists for users yet.
- Release status: experimental benchmark result only. Do not say "selective regeneration
  is faster" without the changed-scene and fixture qualifications.
- Blood / Bloodshot contributed: no / no.

## C9 - Outcome-aware planning and objective rates (pass 2)

- Exact wording: "Automatic planning now extracts explicit change/select requirements from
  the goal clause, verifies them against discovered controls and planned steps, and
  reports an outcome status. On Grafana's last-24-hours objective the automatic plan
  reports blocked with a specific explanation after 2 steps (navigate and open the
  time-range control) rather than claiming success; it still does not achieve the
  objective. Automatic objective achievement rate on the real application is 0 of 1;
  honest blocked reporting is 1 of 1."
- Source evidence: `packages/core/src/director/index.ts`,
  `packages/core/src/director/outcome.test.ts`;
  `artifacts/velocity/real-apps/2026-12-27T14-43-11-056Z/report.json`.
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint.
- Baseline (pass 1): Grafana automatic plan ran 6 steps (navigate, time-range opener,
  zoom out, refresh interval, dashboards link) and did not reach the goal, without an
  explicit outcome verdict.
- Current result: 7 original tests plus 3 audit regression tests (10 total) cover
  verified, blocked, unverified-budget, ambiguous/misleading, advisory, async-plan,
  page-opening goals, destructive-control exclusion with narrative sync, and
  already-selected values; Director and workflow tests 53 passed before the audit fix
  (rerun with full verify). Real-app automatic plan: `outcome.status: "blocked"`,
  requirements and explanation exposed in plan JSON; 51-frame automatic recording marked
  `outcomeReached: false`. `verified` is a **plan-time match against planned controls,
  not post-execution observation**; no repair loop, structured objective schema or graph
  prerequisite inference was added. Audit fixes (commit after the recorded pre-promotion checkpoint): `outcomeGate`
  never selects destructive controls, "Open/Show/Go to" goals are not extracted as
  blocked change requirements, already-selected controls are state evidence and are not
  clicked as proof, and pruned steps are removed from `narrative.steps`, scenes and
  outcome.
- Units: steps, tests, objective counts, frames.
- Workload: unit/integration tests with synthetic discovery pages; one Grafana OSS
  11.5.2 real-app rerun with the fixed objective.
- Host / OS: local Windows 11 host, Chromium headless.
- Sample count: 1 real-app automatic plan rerun; 10 outcome unit tests after audit fixes.
- Limitations: outcome extraction covers explicit change/select clauses with matching
  discovered values; it cannot verify learning/review objectives beyond control terms;
  bounded discovery does not open collapsed menus, so the Grafana option is unseen;
  automatic achievement rate remains 0/1. Do not claim automatic objectives now succeed.
- Release status: experimental.
- Blood / Bloodshot contributed: no / no.

## C10 - Native portrait capture qualification (pass 2)

- Exact wording: "Journey can record responsive applications with a native portrait
  browser viewport (450x800 CSS pixels at device scale factor 2) and compose them into a
  1080x1920 MP4. Four local responsive fixtures recorded without horizontal overflow and
  decoded cleanly; visual review of contact sheets and 390 px phone-scale stills passed
  three fixtures (documentation, form, navigation) and gave a scoped pass to a dense
  dashboard difficult case. Existing landscape captures are not intelligently reframed
  and remain unusable as portrait footage."
- Source evidence: `scripts/qualify-portrait.mjs`; `artifacts/velocity/portrait/report.json`
  and `.md`; `artifacts/velocity/portrait/visual-review.json`.
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint (capture geometry, CLI flags, qualification runner); media
  recorded from that working tree before its commit on base the recorded pre-promotion checkpoint, so the report's
  `commit` field records the recorded pre-promotion checkpoint. Visual review timestamp is `2026-12-27T14:20:00Z`;
  reattaching the review rewrote the matrix to the qualification vocabulary (9:16:
  `Recapture required`; dense dashboard `Review required`; 1:1 and 4:5 `Review required`).
- Baseline: portrait output was only a fitted landscape stage in 1080x1920 and failed
  visual review.
- Current result: docs-longform 126 frames / 4.200 s / 257,717 B; form-request 178 /
  5.933 s / 163,981 B; nav-spa 138 / 4.600 s / 153,379 B; dashboard-dense 129 / 4.300 s
  / 148,324 B; all 1080x1920, 0 overflow, mobile reflow true, decode ok. Verdicts: pass,
  pass, pass, pass (scoped, difficult). Matrix: 16:9 supported; 9:16 native recapture
  qualified for these fixtures; dense dashboard 9:16 difficult/review required; 1:1 and
  4:5 review required (no native square capture or reframe qualified).
- Units: frames, seconds, bytes, pixels.
- Workload: four local responsive fixtures in `tests/fixtures/velocity-apps`; Chromium
  headless at 450x800 CSS viewport, device scale factor 2; presentation 1080x1920 at
  30 fps.
- Host / OS: local Windows 11 host, Chromium headless, FFmpeg 9.0.
- Sample count: 1 run per fixture.
- Limitations: synthetic fixtures, not third-party apps; Chromium screencast frames are
  CSS viewport pixels, so the 450x800 capture is scaled up to 1080x1920 and fine detail is
  softer than a native 1080-wide capture; still-frame review only; dashboard-dense only
  shows top panels above the fold; no intelligent reframing, no 1:1 or 4:5 qualification,
  no Studio recapture control. Capture viewport/device scale are currently exposed only on
  `journey record` and `recordProject({capture})`; Studio preview/record, `present`,
  discovery and batch/selective preview paths keep the 1920x1080 viewport (a preview of a
  portrait workflow may render a desktop layout). Selective regeneration recaptures
  changed scenes at the source run's recorded viewport (tested for 450x800) but does not
  persist device scale factor in provenance (falls back to 2).
- Release status: experimental.
- Blood / Bloodshot contributed: no / no.

## C11 - Bloodshot 0.1.1 interoperability experiment (pass 2)

- Exact wording: "In a bounded WSL2 experiment, Bloodshot 0.1.1 imported a real 119-frame
  Journey clip as a project and plain-rendered it at 1920x1080 in 532 ms engine time
  (0.57 s wall); output decoded cleanly with SSIM 0.9994 against the source. Kinetic
  typography/captions failed because the standalone Linux build lacks the CoreText font
  catalog, and an applied grade project failed to render because the Bloodshot launcher
  script was unavailable. No Bloodshot integration or dependency exists in Journey."
- Source evidence: `artifacts/velocity/bloodshot/report.md`, `out/source-probe.json`,
  `out/render-full.json`, `out/render-grade.json`, `project/captions-ops.json`,
  `project/journey-graded.json`, `out/bloodshot-full-119f.mp4`; copy in
  `artifacts/velocity/marketing-pass2/clips/bloodshot/`.
- Source checkpoint (pre-promotion; not public ancestry): none in Journey; external tool version `bloodshot 0.1.1`; experiment run
  after the recorded pre-promotion checkpoint.
- Baseline: Bloodshot feasibility review had not been completed.
- Current result: import/probe/still/full render positive; 119 frames output 237,695 B;
  PSNR average 56.45 dB; captions `measure_failed: cannot determine Unicode breaks`;
  fonts `CoreText font catalog unavailable`; grade render failed with `cannot run
.../scripts/bloodshot`. Only a plain ffmpeg-engine transcode was possible; creative
  effects, kinetics, transitions and 3D could not be tested.
- Units: frames, milliseconds, dB, SSIM.
- Workload: one real Journey clip (docs-reports-walkthrough landscape, 1920x1080, 30 fps,
  3.967 s, no audio), WSL2 Linux, standalone Bloodshot 0.1.1.
- Host / OS: Windows 11 host with WSL2; Bloodshot binary at `a locally installed `bloodshot` binary`.
- Sample count: 1 run.
- Limitations: incomplete feature coverage because effects/fonts could not render; no
  benefit over Journey's own exporter shown; do not imply partnership or integration; do
  not attribute any Journey improvement to Bloodshot.
- Release status: experimental feasibility finding only.
- Blood / Bloodshot contributed: no / no (the experiment tested Bloodshot as an external
  tool; it did not produce any Journey feature result).

## C12 - Pass-2 verification and lane-J reruns

- Exact wording: "After the pass-2 audit fixes, full `pnpm verify` passed with 1,446
  tests passed (138 files) and 16 skipped; `pnpm record:e2e` passed 3 checks (7 skipped);
  `pnpm replay:fidelity` compared 36 frames with zero absolute difference; and
  `pnpm benchmark:capture` passed all 7 budgets at 54.22 fps (254 frames in 4,685 ms, 0
  dropped, max gap 34 ms)."
- Source evidence: `/tmp/pass2-verify2.log`, `/tmp/pass2-postaudit-validation.log`,
  `artifacts/capture-benchmark/capture-benchmark.json`; earlier pre-audit logs
  `/tmp/pass2-verify.log` and `/tmp/pass2-lanej.log` remain as history.
- Source checkpoint (pre-promotion; not public ancestry): audit-fix commit after the recorded pre-promotion checkpoint (code), then migration docs.
- Baseline: C6 prior checkpoint 1,425 tests / 53.79 fps capture; pass-2 capture is a
  separate single run with different frame count and max gap, not a speedup claim.
- Current result (after audit fixes): `pnpm verify` exit 0; 138 test files passed, 11
  skipped (149); 1,446 tests passed, 16 skipped (1,462); test duration 239.83 s.
  `record:e2e` exit 0 (3 passed, 7 skipped); `replay:fidelity` exit 0 (1 passed, 36/36
  frames, mean/p95/max difference 0, within tolerance); `benchmark:capture` exit 0,
  54.22 fps, 254 frames, 0 dropped, p95 gap 17 ms, max gap 34 ms, capture duration
  7,527 ms, all 7 budgets passed. Earlier pre-audit pass-2 run: 1,442 tests passed in
  277.38 s, capture 50.8 fps / 238 frames / max gap 183 ms. Discovery concurrency
  benchmark exit 0 in 423.5 s (26 cases, result equivalence true across all scenarios;
  see C13). Encoder default candidate rerun exit 0: 5 s synthetic 1080p30 encoded in
  3,753 ms with 3.28 CPU cores, about 5.8 MB, VMAF 98.03. `docs:sync` and `check:docs`
  exit 0: 101 documents, 125 Markdown files consistent before the migration docs were
  added; repeated after adding them (see the migration report).
- Units: tests, files, frames, milliseconds, fps.
- Workload: repository test suite (unit, integration, real-browser); local E2E recording
  fixture; replay-fidelity fixture; capture cadence benchmark; documentation checks.
- Host / OS: local Windows 11 host, Node v22.23.5, Chromium, FFmpeg 9.0.
- Sample count: 1 full verify run, 1 E2E run, 1 fidelity run, 1 capture run.
- Limitations: single capture run; max gap varied across runs (183 ms before audit,
  34 ms after; budget 1,500 ms); pass-2 did not rerun the Studio harness (21/21 at
  the recorded pre-promotion checkpoint), standalone workflow/Director planning benchmark, batch scheduling benchmark,
  full encoder candidate matrix, Blood, or the two unqualified applications. Skipped tests
  are recorded, not passed. Final migration edits are checked separately in the handoff
  report.
- Release status: experimental branch, unmerged; no production default changed.
- Blood / Bloodshot contributed: no / no.

## C13 - Discovery concurrency benchmark (pass 2)

- Exact wording: "On loopback synthetic graphs, bounded parallel discovery at concurrency
  4 reduced wall time to 0.28x of sequential on the 100-page graph (17,111 ms vs
  60,176 ms) and 0.31x on the 50-page graph (9,295 ms vs 30,380 ms), with equivalent
  results across concurrency levels. Peak process-tree memory rose from 388.7 to 771.4 MB
  on the 100-page graph. This is a single-host synthetic benchmark, not a real-app claim."
- Source evidence: `node scripts/benchmark-discovery.mjs --out artifacts/velocity/discovery-parallel-pass2/benchmark.json`;
  log `/tmp/pass2-discovery.log`.
- Source checkpoint (pre-promotion; not public ancestry): the recorded pre-promotion checkpoint (code unchanged from prior discovery work; rerun in pass 2).
- Baseline: prior discovery benchmark at earlier checkpoint; pass-2 numbers are a new
  rerun and are not compared as an improvement unless computed from the same matrix.
- Current result: 26 cases, 423.5 s total. graph-100 c1/c2/c4 60,176 / 31,136 / 17,111 ms;
  graph-50 30,380 / 16,449 / 9,295 ms; features-30 29,431 / 15,588 / 9,272 ms with
  identical digest the recorded pre-promotion checkpoint on both repeats per concurrency; objective-30 3,776
  / 2,660 / 2,168 ms with coverage 1, 3 unnecessary pages; mixed cache c1/c2/c4 9,816 /
  9,740 / 5,433 ms (15 hits, 15 misses; prewarm 18,296 ms); abort-to-reject 25 ms (c2)
  and 20 ms (c4). `resultEquivalentAcrossConcurrency: true` for every scenario.
- Units: milliseconds, pages, MB, concurrency.
- Workload: deterministic loopback graph server; graphs 1/10/50/100 pages, 30-feature
  pages with slow/404/alias routes, 30-page objective scenario, mixed cache, cancel;
  headless Chromium contexts; each case in a child process with 250 ms tree sampling.
- Host / OS: local Windows 11 host, 8 logical CPUs, 15,915 MiB RAM, Node v22.23.5.
- Sample count: 1 sample per core case, 2 per features-30 concurrency.
- Limitations: synthetic loopback graph on one host; memory sampling undercounts exited
  processes; CPU is a lower bound at the peak sample; mixed cache active worker count was
  below requested concurrency; do not generalize to arbitrary real applications or present
  as user-facing speed guarantees.
- Release status: experimental benchmark result only.
- Blood / Bloodshot contributed: no / no.

## C14 - Presentation stage presets versus qualified aspects

- Exact wording: "Studio and the CLI expose presentation presets for 16:9 at 1080p or 720p, 1:1
  square, 9:16 portrait and 4:5 portrait. **16:9** is the default qualified export path. **1:1** and
  **4:5** are not visually qualified; native **9:16** capture is experimentally qualified only on four
  named synthetic fixtures (C10). Exporting a landscape recording with the portrait-social preset
  produces a decodable 1080x1920 file that still-frame review rates **unusable** for landscape
  sources (C2, C3)."
- Source evidence: C2, C3, C10; Studio preset controls in `docs/usage/studio.md`; qualification
  vocabulary in `docs/engineering/qualification-status.md`.
- Source commit: portrait and presentation-preset evidence on the public integration squash
  `304149bd39020e813e3a2ea5be998860bca1dcb7` (`promotion/blood-next-engine`); C14 text alignment
  only (no new measurement in this entry).
- Baseline: marketing copy treated all listed presets as interchangeable 'stage-sized clips'.
- Current result: presets are configuration; evidence-backed qualification is per aspect and case.
- Units: presets, pixels, cases.
- Workload: documentation and claims register only; no new measurement in this change.
- Host / OS: n/a.
- Sample count: n/a.
- Limitations: product README, positioning and Studio guide must stay aligned with this entry; do
  not imply Instagram-ready portrait from a landscape capture without native recapture or reframing.
- Release status: experimental branch policy; not launch copy.
- Blood / Bloodshot contributed: no / no.

## Blood Browser observations

No new Blood Browser measurement ran in engineering pass 2: `blood-browser` was not found
on the Windows path or in WSL. Blood stays experimental and opt-in; Chromium remains the
production default. Prior Blood qualification records remain in the ledger and apply only
to their recorded workloads. Do not claim a rerun or parity.

## Future directions (not claims)

Achieving the Grafana last-24-hours objective in the automatic planner (bounded opening of
collapsed controls or structured objectives), intelligent portrait reframing and clear
landscape-to-portrait blocking, square (1:1) and 4:5 qualification, two further real OSS
applications, Studio regeneration UI, dependency-aware regeneration, semantic editing,
visual side-by-side comparison, CI maintenance example, expanded Studio harness, full-motion
visual review, Blood Browser rerun and a flagship end-to-end film are future work. They are
not available capabilities and must not appear in launch copy.
