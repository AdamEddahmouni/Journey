# Journey motion identity

Motion shows a pointer moving through an application, so it follows the
physics of the thing it depicts: a trail with a direction, a cursor with
weight, and a camera that reframes without disorienting.

## Principles

1. **The trail leads, the cursor arrives.** Dotted trail segments suggest a
   path already taken; the cursor is the subject and always ends at the
   target, not near it.
2. **Distance sets effort.** Cursor travel uses a Fitts-aware duration
   (`(90 + 150 × log2(distance / target width + 1))` ms, scaled and clamped
   by the pace profile): a long move to a small target takes longer, and the
   easing is cubic (ease-in-out), never linear.
3. **The camera is patient.** Camera shots are grouped with hysteresis: a
   small layout change does not yank the frame, a page change resets it, and
   long scrolls release an aggressive zoom back toward the overview. Zoom is
   capped so the target is never cropped.
4. **Feedback is brief and physical.** A click ripple is pinned to the real
   cursor position and to the browser's dispatch time, not the moment the
   step was recorded.
5. **Nothing loops.** Motion is a function of the recorded timeline; there is
   no ambient animation, no pulsing, no decorative drift.

## Timing

| Element        | Behavior                                                              |
| -------------- | --------------------------------------------------------------------- |
| Cursor travel  | Cubic ease, distance-aware, pace-scaled                               |
| Camera         | Interpolated cinematic ease with shot hysteresis                      |
| Click feedback | Short ripple at the dispatched click                                  |
| Holds          | Per-action viewing time, overridable per step (`motion.durationMs`)   |
| Reduced motion | `presentation.motion: "none"` keeps the overview and snaps the cursor |

## Do not

- Animate the wordmark or the mark beyond a single draw-in.
- Add glow, particles or floating shapes that are not part of the product.
- Use spring overshoot for the camera; the product is precise, not bouncy.

## Reduced motion

Every composed output can be requested with `motion: "none"`, which removes
camera animation and cursor easing. This is a presentation setting, not a
browser preference, because a rendered video cannot query the viewer's
settings at playback time.
