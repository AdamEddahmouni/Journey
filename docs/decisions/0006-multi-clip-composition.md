# 0006 - Multi-clip presentation composition

- Status: proposed
- Date: 2026-12-17
- Supersedes: none
- Superseded by: none
- Context: v0.3.0 Checkpoint 3, creative production and multi-clip composition
- Related: [0003 - Presentation stage and manifest](0003-presentation-stage-and-manifest.md),
  [0004 - Motion keyframes](0004-motion-keyframes.md),
  [0005 - Semantic keyboard actions](0005-keyboard-actions.md),
  [0009 - Desktop project schema version 2](0009-desktop-project-schema.md), the project protocol
  (`packages/protocol/src/schema.ts`), the replay pipeline (`packages/core/src/replay`)

Status detail: the design is recorded and the prototype stays isolated until this record is accepted.

## Context

A Journey project is a linear list of executable steps, and a run directory stores the captured
frames, the interaction timeline and the project that produced them. That model is good at "one
demonstration of one application", and it is what every existing project and run uses.

The next production capabilities - title and end cards, combining several recorded scenes,
re-cutting an existing recording, reusing a branded introduction - need more than one linear
script. They need a **composition**: an ordered set of clips, each with its own source, trim and
transition. This ADR decides where that composition lives so the answer is not invented
per feature.

## Decision

1. **The project owns the composition; the run owns immutable assets.** A project may carry an
   optional ordered `clips` list. Each clip references a source (a run directory with its
   frames and timeline, or a generated card) and a non-destructive `inMs`/`outMs` range on that
   source's clock. Captured frames are never copied or rewritten.
2. **`steps` stays the executable script.** A project with `clips` is a composition: recording
   still executes `steps` (the browser work), and export renders the clips. A project without
   `clips` behaves exactly as today.
3. **Cards are clips with a synthetic source.** A title or end card is a clip with a
   `card` payload (title, subtitle, duration, presentation elements) instead of a run. The same
   renderer draws it, so cards need no special pipeline branch.
4. **Boundaries are half-open.** A clip covers `[inMs, outMs)` of its source timeline. A
   transition belongs to the clip that starts it: `transition: { kind: 'cut' | 'fade', durationMs }`
   overlaps the previous clip's tail by `durationMs`, so the total length is
   `sum(clip lengths) - sum(transition durations)`.
5. **Creative overlays are composition-level elements.** Titles, callouts, highlights and
   captions are anchored to composition time (or to a clip-relative time with an explicit clip
   id), layered above the clip content, and never baked into captured frames.
6. **Asset portability is explicit.** A project references assets by a stable relative path
   inside a project bundle. A bundle export copies the referenced frames/timelines with content
   hashes. A missing asset is a hard, named error with the list of what is missing - never a
   silently shorter video.
7. **Recomposition and caching.** Each clip renders independently from its source; the export
   cache keys a rendered clip by (source content hash, trim, stage, theme, pace, appearance) so an
   edit re-renders only the affected clips. Composed output is still streamed to FFmpeg in one
   pass.
8. **Storage efficiency.** Frames stay shared by reference; trim is metadata. The only copied
   data is a card's rendered frames, which are cheap and deterministic.

## Schema and compatibility

- Adding `clips` as an optional field would be ignored by an old reader, which would render the
  wrong video silently. Therefore a browser project that contains `clips` must move to the next
  free browser project schema version; a v1 reader already rejects an unknown version (the schema
  is a literal), so the failure is explicit.
- **Schema allocation note (2026-12-24).** [ADR 0009](0009-desktop-project-schema.md) assigns
  literal `schemaVersion: 2` to desktop projects (`kind: "desktop"`). A browser project with
  `clips` therefore cannot use version 2. If this record is accepted, it takes the next free browser
  project schema version (currently 3) with a migration note. This does not change the separate
  experimental composition document, which has its own `schemaVersion: 2` format.
- A reader for the new version continues to read every v1 project unchanged. No existing project
  is migrated, and `schemaVersion: 1` stays valid when there are no clips.
- The prototype stays on an experimental branch until this ADR is accepted; nothing in the
  release candidate depends on it.

## Rejected alternatives

- **Flatten clips into steps.** Loses the source-asset mapping and makes trim a destructive
  rewrite of the recording.
- **Copy frames into the project.** Multiplies storage and breaks the run/project separation.
- **Make clips mandatory.** Forces a migration on every existing project for no benefit.
- **Keep composition only in Studio.** The CLI, MCP and replay must produce the same output, so
  the composition belongs in the project, not in one interface.

## Consequences

- The project becomes both a script and a program, so validation must check clip ranges,
  ordering, overlap and source existence.
- Export gains a two-level pipeline (render clip, then compose), which is also where caching
  and incremental recomposition become possible.
- Studio needs a clip-level view, which is a larger UI change than a step list.
- Open questions for acceptance: whether a clip may reference a run by id only or by path;
  whether transitions can be authored per side; and whether cards are clips or a separate
  `elements` list that overlays the whole composition.

## Prototype (Checkpoint 4)

`packages/core/src/compose` is an isolated vertical slice of the media half: an ordered clip list
over run directories and synthetic cards, half-open trim ranges, fade transitions that overlap the
previous tail, a validated composition document (`schemaVersion: 2` of its own format, separate
from the browser `JourneyProject` format and not governed by ADR 0009), and a deterministic
one-pass MP4 export. It is intentionally not exported from the release surface and does not change
`JourneyProject`: the browser-project schema decision above is still open.
Measured: a run clip plus a card with a 100 ms fade resolves to exactly `sum - overlap` and two
exports of the same document are byte-identical. This checkpoint implements no part of
this ADR.
