# Repository intelligence and run comparison prototypes

<!-- docs-status:historical -->

> **Historical record.** Reconciled on 2026-12-25 from the unmerged
> `v0.3.0/future-multiclip` branch (`06195a8`). It records experimental prototypes, not current
> product status or policy.

## Scope

The `v0.3.0/future-multiclip` branch held several prototypes. Most of that work is already in
`main` and is not merged again here:

- Visually hidden control activation (#62): `packages/core/src/actor/activation.ts`, delivered by
  PR #87.
- The no-side-effects guard (#64): delivered by PR #105 as `--no-side-effects`.
- Multi-clip composition and the CLI `compose` command: delivered by PR #93.
- The v0.3.0 release line: delivered by PR #73.

Two isolated prototypes were not part of those changes: repository intelligence and a before/after
run comparison script.

## Repository intelligence

Read-only, deterministic prototype in `packages/core/src/repository`:

- `inspectRepository` reads the `package.json` name, detects the framework, records declared
  development commands as data, and lists entrypoints and route files for Next.js app/pages,
  `src/routes`, `src/pages`, `src/views`, and SvelteKit.
- `changedFiles` reads `git diff --name-only base...head`. Revisions are validated as single
  arguments so they cannot pass Git options.
- `analyzeChanges` maps changed route files and one static import level of affected components to
  routes, finds existing `.journey.json` demonstrations, and builds a structured objective string.
- The directory walk is limited to 20,000 entries and depth 24. It skips `node_modules`, `.git`,
  `dist`, `build`, `artifacts`, and `.next`.
- No discovered command is executed: a script in a manifest is data, not authorization.

Covered by `packages/core/src/repository/index.test.ts` on a temporary Git repository. Not done:
executable route verification, feature-to-route graphs beyond one static import level, and
authorization-gated command execution. The module is not exported from `@journey/core` and is not
wired into a CLI command.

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
covered by `scripts/lib/compare-runs.test.mjs`. The full script needs FFmpeg with the `psnr` and
`drawtext` filters, `ffprobe`, and two exported runs, so it is not part of `pnpm verify`.
