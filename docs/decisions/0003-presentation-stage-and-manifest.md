# 0003 - Presentation stage and run manifest semantics

- Status: accepted
- Date: 2026-12-11
- Supersedes: none
- Superseded by: none
- Related: J017 (media integrity)

## Context

J017 established that the capture pipeline had three conflated dimensions
(browser viewport, raw capture, composed output) and three conflated durations
(interaction span, planned duration, encoded media duration). The protocol has
always carried `presentation.width/height/fps`, but the compositor used a fixed
1920x1080 stage and `run.json` recorded a planned duration under a comment that
claimed it was the interaction span.

## Decision

- **Stage.** `presentation.width/height` is the output stage. The application
  viewport stays fixed at 1920x1080 so changing the output resolution never
  changes the application's responsive layout. The captured page is fitted into
  the stage by aspect ratio. The renderer accepts even dimensions from 320x240
  to 3840x2160 (H.264 yuv420p needs even values) and rejects anything else with
  an explicit error; the protocol keeps its wider structural bounds.
- **Durations.** `run.json` `durationMs` is the encoded media duration (null
  when no video exists). `captureDurationMs` is the interaction span. The
  encoded duration is derived from the rendered frame count, so the manifest
  and the media agree within one frame.
- **Outcome.** `status` is a terminal outcome: `completed` (all requested
  artifacts exist), `captured` (recording finished, export not requested),
  `failed` or `cancelled`. `failureStage` distinguishes a capture failure from
  an export failure so a successful re-export can reconcile the latter without
  hiding the former.
- **Output integrity.** The encoder writes a partial file that replaces the
  real output only after a successful, non-empty encode.

These are additive fields and a widened status enum; `schemaVersion` stays 1
because every existing field keeps its meaning and legacy manifests still parse.

## Consequences

- A 720p or 1920x1200 export is the same composition at another size; a legacy
  project with an unsupported presentation can be re-exported with `--size`.
- Consumers can distinguish raw frames, capture duration and encoded output
  without guessing.
- The compositor's supported range is narrower than the protocol's, surfaced
  as a validation error at project level.
