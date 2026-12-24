# 0004 - Motion keyframes as an additive, bounded protocol field

- Status: accepted in principle (2026-12-17); the vertical slice is implemented and awaiting independent review
- Date: 2026-12-17
- Context: v0.3.0 Track B (Studio timeline editing, per-step motion), issues #6 and #7

## Context

Journey's per-step motion is currently a small optional object on a step (`zoom`, `durationMs`)
next to the global pace profile. The planned timeline editor needs per-step keyframes, but the
project format is a compatibility contract (`schemaVersion` 1) and every change reaches old
readers.

The engine already treats motion as a pure function of the timeline: `motion` plans camera
keyframes and cursor moves from recorded events, and the compositor samples them at each output
frame. A keyframe is therefore a natural additive input to the same functions, not a new
subsystem.

## Decision

Add keyframes as an **optional** field inside the existing per-step `motion` object:

```json
{
  "motion": {
    "zoom": 1.2,
    "durationMs": 800,
    "keyframes": [
      { "atMs": 0, "zoom": 1.0, "easing": "cubic" },
      { "atMs": 400, "zoom": 1.35, "cursorX": 640, "cursorY": 360 },
      { "atMs": 800, "zoom": 1.1 }
    ]
  }
}
```

Rules, enforced by the protocol schema and the semantic validator:

- At most 20 keyframes per step, `atMs` monotonic non-decreasing, `atMs` within the step's own
  span, and at least one of `zoom`, `cursorX`/`cursorY` present per keyframe.
- `zoom` stays within the existing 1.0-1.5 range; cursor coordinates are viewport CSS pixels.
- `easing` is a closed enum (linear, cubic, minimum-jerk) with minimum-jerk as the default so the
  current feel is preserved when it is omitted.
- A step without keyframes behaves exactly as today: the existing unit tests are the guarantee.
- Old readers ignore the unknown field (documented in the compatibility page), and re-saving with
  an old reader drops it - the existing caveat for any newer field.

The motion module interpolates between keyframes with the named easing and clamps to the step
span. The AI planner and deterministic planner may emit keyframes only through the same
validated step boundary as every other field.

## Consequences

- No `schemaVersion` bump: the field is optional and additive; a major migration is explicitly
  not needed for this feature.
- Studio can edit keyframes against the same schema, and a project without them round-trips
  byte-for-byte in meaning.
- The timeline editor's UI work is decoupled from the format decision.
- Risk: more surface on the motion schema. Mitigated by tight bounds, a closed easing set and
  protocol tests.
- Revisit if a later feature needs keyframes outside a step (for example across scenes); that
  would be a separate field with its own record.
