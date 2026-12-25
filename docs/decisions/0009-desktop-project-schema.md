# 0009 - Desktop project schema version 2

- Status: accepted
- Date: 2026-12-24
- Supersedes: none (adds a desktop document alongside the unchanged v1 browser project)
- Superseded by: none

## Context

The agent journal records what happened on the desktop: actions, grounding, policy
decisions, results, timings and application identity. Milestone M3 needs to turn a
recorded session into an editable, repeatable demonstration that exports through
the existing replay and compositor pipeline.

A v1 Journey project is a browser script: its target is an http(s) URL and every
step is a closed browser action. Desktop actions are a different closed set
(`pointer`, `keys`, `window`, `waitFor`) from ADR 0007. Extending v1 in place
would make old readers silently execute or skip unknown steps. Conversely,
allowing Studio Play to dispatch desktop actions would turn a playback surface
into an OS automation entry point that bypasses the agent loop's confirmation
flow.

## Decision

Add a separate Journey project document version 2 for desktop sessions, defined
in `packages/protocol/src/desktop-project.ts` as `desktopProjectSchema`.

### Document shape

- `schemaVersion` is the literal `2`, `kind` is `desktop`, and `target` is a
  desktop target: platform (`windows`, `macos` or `linux`), optional application
  identity, and the captured frame viewport. There is no arbitrary URL target.
- Steps use `action: "desktop"` and carry the recorded, validated agent action in
  `desktop`. A step has a start time `atMs` on the trimmed recording clock, an
  optional `holdMs`, optional `scene`, optional normalized `focus` rectangle,
  recorded `app` identity and a redacted `description`.
- `source` optionally records the session id, creation time, bounded instruction,
  model label, outcome, recording geometry/counts and the redaction report.
- Step descriptions never contain typed text; the action payload keeps the
  journal's already-redacted text.
- `presentation` reuses the existing v1 presentation schema and brand/element
  definitions, so Studio editing, appearance and composition stay shared.

### Old-reader behavior and migration

- The v1 `projectSchema` and `JourneyProject` type are unchanged. Version 1
  browser projects remain valid, editable and recordable.
- Version 1 readers reject a v2 document at `schemaVersion`, explicitly. There
  is no silent reinterpretation of a desktop document as a browser project.
- `anyProjectSchema` / `parseAnyProject` accept either version for tools that
  must open both (Studio, project store). Code that needs a browser project
  keeps using `parseProject` and refuses v2.
- There is no automatic conversion from v1 to v2 or back. A browser recording
  stays a v1 project; a desktop recording is created directly as v2 from an
  `agent.session`.

### Projection from a recorded session

- Projection uses **executed** journal entries only. Refused, denied, failed
  and cancelled entries are not steps.
- Timestamps come from the recording metadata when present, otherwise from the
  journal clock. Long idle gaps are trimmed with the existing duration model
  (bounded by a maximum idle gap); each step gets a bounded hold derived from
  its duration.
- Grounding rectangles are mapped through the recorded capture geometry into
  normalized `focus` coordinates. Points outside the frame are clamped.
- Application identity becomes the scene name when present. Typed text in
  descriptions is summarized, and the journal redactor's report is copied to
  `source.redaction`.
- Frames are copied into a run directory with a compacted `frames.json` and
  `timeline.json`; the run manifest marks the source as `desktop`.
- `agent.task` projection is separate: a task has parameters and steps but no
  timing, frames or presentation clock. Authoring or replaying a task remains
  an agent operation under the policy engine.

### Playback and re-execution

- Studio opens, edits, saves and plays a v2 desktop project using its captured
  frames and timeline only. Studio Play and export **never** dispatch desktop
  actions to the operating system.
- Re-executing an action sequence is an `agent.task` operation and always goes
  through the agent loop, grounding, policy and confirmation path from ADR 0007.
- Re-export reads the stored run frames, timeline, project presentation and the
  existing export cache/fingerprint. It does not touch the desktop again.
- Export supports MP4, WebM and GIF through the existing replay pipeline.

### Recording boundary

- Desktop recording is opt-in (`journey agent --record <dir>` or the shell's
  record toggle). Without it no frames or timeline are stored.
- Recording captures frames at action boundaries with a byte budget, a disk
  free-space floor and a fixed capture geometry; a geometry change fails the
  recording instead of mixing frames. The overlay is already excluded from
  capture by the platform adapter.

## Verification (2026-12-24)

A live CLI session on the Windows fixture recorded 5 actions and 10 frames with
`journey agent --record`, projected a 5-step schemaVersion 2 project with
`journey session project`, exported MP4 and WebM at 1920x1080 @ 30 fps and GIF
at 1280x720 @ 20 fps, and repeated the MP4 export with a byte-identical cache
hit (`artifacts/m3/live-smoke/evidence.json`). Studio opening, editing,
saving, session listing and v2 project creation were tested against a loopback
server with fake-desktop and synthetic-frame input (`artifacts/m3/`). A live
recording started from the Electron shell and the embedded Studio window are
not yet exercised live.

## Consequences

- Easier: browser and desktop documents have non-overlapping action sets and
  separate entry points; Studio can edit both without gaining the ability to
  execute OS actions; stored frames make re-export deterministic and cheap.
- Harder: two project shapes share presentation code; tools must decide which
  schema they accept. Validation and Studio must keep v1 and v2 behavior
  distinct.
- Limits: desktop recordings are stored locally and may show sensitive screen
  content; the redaction report covers journal secrets, not arbitrary pixels.
  The CLI path is live-tested on one Windows fixture; the Electron shell's live
  recording flow and embedded Studio window remain unverified.
