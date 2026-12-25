# 0002 - Capture method for the MVP

- Status: accepted
- Date: 2026-12-09
- Supersedes: none
- Superseded by: none
- Related: J002 (end-to-end technical feasibility)

## Context

The MVP requires a real video of a real browser session with cinematic motion layered on top. The specification mandates comparing Playwright native video, the Playwright screencast API and a direct Chromium screencast, and keeping exactly one production implementation.

## Measurements

Run on Windows 11, Node 22, Playwright 1.65, Chromium, viewport 1920x1080:

| Method                     | Result                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| Playwright screencast      | JPEG frames on change; ~30 fps sustained during an eased 800 ms scroll                         |
| Playwright native video    | WebM recording; no frame timestamps or per-frame control                                       |
| Direct Chromium screencast | Not needed - the screencast API exposes the same frames with Playwright's lifecycle management |

Screencast output is capped at the CSS viewport size (1920x1080 here); requesting a larger `size` is clamped. This bounds zoom sharpness, so the default camera zoom maximum is 1.5x and targets are framed conservatively.

Frame delivery is damage-driven: static holds produce no frames, which is ideal for composition because the timeline supplies the motion while browser frames only change on real page changes.

## Decision

Use the **Playwright screencast API** (`page.screencast.start({ onFrame })`) as the single production capture method. Do not implement native-video capture or a direct CDP screencast in v0.1.0.

## Consequences

- One capture code path, fully owning frame timestamps and lifecycle.
- Composition can reuse the latest frame for every 30 fps output frame, so cursor/zoom animation is smooth even when the page is static.
- Zoom is limited by capture resolution; larger capture viewports can be configured later if sharpness becomes a problem.
- The screen-capture benchmark is documented and repeatable.
