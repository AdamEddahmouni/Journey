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
- Saving a run-backed desktop project writes the edited project into that run
  and rebuilds the run's `timeline.json` and `frames.json` timing from the
  edited steps (intro offset and per-position gaps kept, holds and order
  applied; frames of removed steps stay on disk but leave the render list).
  Saved projects keep the optional `runId` link. Older projected frames without
  step identity are matched by the old step windows. A save is rejected before
  any write if the project does not match the run's session or existing step
  ids, or if no stored frames remain for export.
- Re-export reads the stored run frames, timeline, project presentation and the
  existing export cache/fingerprint. It does not touch the desktop again.
- Export supports MP4, WebM and GIF through the existing replay pipeline.

Decision: a run-linked save writes back into the projected run instead of
making Export resolve a separate saved Studio project. The run directory stays
the one self-contained input for both CLI `journey export <run>` and Studio
Export, and saved Studio copies remain optional. The raw recording remains the
way to regenerate the projected run from scratch.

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
server with fake-desktop and synthetic-frame input (`artifacts/m3/`).

On 2026-12-25, a live Electron shell run (`scripts/qualify-m3-shell.mjs`,
`artifacts/m3/shell-live/evidence.json`) used the control window's record
toggle for 3 real fixture actions (window focus, element click, `waitFor`),
saved 6 frames at 2880x1800, opened the embedded Studio window from the
control window, and used its Open in Studio action to project and load a
3-step schemaVersion 2 project with 6 copied frames and the redaction report.
In that window the run edited the project name, step 1 scene, step 2 hold
(1234 ms) and presentation preset (1280x720), saved it as a Studio project
(schemaVersion 2, redaction report kept, listed under Saved projects, linked
to the projected run), and re-exported the projected run to a 125,913-byte
H.264 MP4 at 1280x720 @ 30 fps (280 frames, 9.33 s; manifest duration 9333 ms;
ffprobe 30/1) that the Demonstration video player loaded. Saving wrote the
edited project into the source run and rebuilt its timeline (ended 7576 to
8132 ms; last step 6282 to 6838 ms) and all 6 frame times. Studio dispatched no
desktop actions: the fixture counter stayed at 1 and the run kept 3 journal
entries and 6 stored frames. The proposals came from a loopback
OpenAI-compatible scripted stub, not a real model.

## Consequences

- Easier: browser and desktop documents have non-overlapping action sets and
  separate entry points; Studio can edit both without gaining the ability to
  execute OS actions; stored frames make re-export deterministic and cheap.
- Harder: two project shapes share presentation code; tools must decide which
  schema they accept. Validation and Studio must keep v1 and v2 behavior
  distinct.
- Limits: desktop recordings are stored locally and may show sensitive screen
  content; the redaction report covers journal secrets, not arbitrary pixels.
  The CLI path and the Electron shell's recording, embedded Studio edit, save
  into the source run and re-export are live-tested on one Windows fixture; the
  shell run used a scripted local endpoint, and real-model grounding remains
  unqualified.
