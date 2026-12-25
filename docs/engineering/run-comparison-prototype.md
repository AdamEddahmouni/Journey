# Before/after run comparison prototype

<!-- docs-status:historical -->

> **Historical record.** Reconciled on 2026-12-25 from the unmerged
> `v0.3.0/future-multiclip` branch (`06195a8`). It records an experimental script, not current
> product status or policy.

## Scope

The `v0.3.0/future-multiclip` branch held several prototypes. Most of that work is already in
`main` and is not merged again here:

- Visually hidden control activation (#62): `packages/core/src/actor/activation.ts`, delivered by
  PR #87.
- The no-side-effects guard (#64): delivered by PR #105 as `--no-side-effects`.
- Multi-clip composition and the CLI `compose` command: delivered by PR #93.
- The v0.3.0 release line: delivered by PR #73.

Repository intelligence from the same branch is not merged. It has no consumer in `main`, and the
engineering standard forbids dead or speculative code. It remains on the
`v0.3.0/future-multiclip` branch for a future change that needs it.

## Run comparison

`scripts/compare-runs.mjs <runA> <runB> [--out comparison.mp4] [--samples 8] [--json report.json] [--font fontfile]`

The script reads the exported video named in each run's `run.json`, compares sampled frames with
FFmpeg's PSNR filter, writes an optional JSON report, and renders a labelled side-by-side MP4.
`--font` selects the TrueType font for the labels. Without it, the script checks common Arial and
DejaVu paths on Windows, macOS and Linux. Samples are spread evenly across the shorter run.

Measured on the flagship before/after pair on 2026-12-18 (12.8 s sampled): mean PSNR 23.89 dB,
minimum 5.93 dB during creative overlays, and a 1.44 MB comparison video. Alignment is time-based.
Scene-boundary alignment and a judgement of whether a change was shown are not implemented. The
script measures difference, not proof that a change was demonstrated.

Samples stay inside the shorter run. Identical frames have infinite PSNR and appear as `"inf"` in
the JSON report and console output, because JSON cannot represent infinity; mean and minimum use
the finite samples. The pure parsing and sampling helpers in `scripts/lib/compare-runs.mjs` are
covered by `scripts/lib/compare-runs.test.mjs`. An end-to-end test in
`scripts/compare-runs.e2e.test.mjs` generates synthetic runs and runs the full script, checking the
JSON report and the rendered side-by-side MP4 with `ffprobe`. It skips when FFmpeg, `ffprobe` or a
label font is unavailable, unless `JOURNEY_REQUIRE_COMPARE_E2E=1` is set, which turns a missing
prerequisite into a failure. The recording CI job installs FFmpeg and a DejaVu font and runs it with
that flag. The script needs FFmpeg with the `psnr` and `drawtext` filters and `ffprobe`.
