# 0008 - Second capture method for desktop perception

- Status: accepted
- Date: 2026-12-22
- Supersedes: none (extends 0002)
- Superseded by: none

## Context

[ADR 0002](0002-capture-method.md) chose one production capture method: Playwright's screencast
for browser demonstrations. The desktop agent must see native applications, which Playwright
cannot capture, so a second method is unavoidable.

The M0 spike recorded on Windows 11:

- GDI `CopyFromScreen` was not a valid desktop capture method: it did not see layered windows and
  returned stale frames even while the screen changed.
- `desktopCapturer` thumbnails (DWM) work but cost 220-305 ms per frame, too slow for real time.
- Content protection (`WDA_EXCLUDEFROMCAPTURE`) was honored by DWM-based capture and not by GDI
  in that spike.

The later [verification](#verification) revised both GDI observations for the shipping overlay.

## Decision

Desktop perception uses a second, platform-specific capture path behind the `DesktopSurface`
interface:

- Windows: Windows Graphics Capture, with DXGI Desktop Duplication as the fallback.
- macOS: ScreenCaptureKit.
- Linux: PipeWire on Wayland, XShm on X11.

The Windows CLI stopgap uses FFmpeg's `ddagrab` filter (DXGI Desktop Duplication) with a GDI
fallback only when `ddagrab` is unavailable; Windows Graphics Capture remains the target.

ADR 0002 remains authoritative for the browser and demonstration pipeline. The two paths never
replace each other: the agent captures the desktop, the demo pipeline captures the browser.

Frames are downscaled and tiled before they reach a model, with a perceptual change threshold
rather than byte equality, because the spike showed exact-match hashing marks every tile changed.

## Verification

Live check of the shipping Electron overlay on 2026-12-24: Windows 11 Home build 26300, one
2880x1800 physical display at 200% scale, Electron 45.8.2, and FFmpeg 9.0 full build.

- The `apps/desktop` overlay was visible, reported display affinity `0x11`
  (`WDA_EXCLUDEFROMCAPTURE`), and Windows UI Automation found its rendered `Idle` text and
  `Stop` button inside its window rectangle. Its transparent `WS_EX_LAYERED` window sat at
  physical rect `1992,936,840,720`.
- Over a solid magenta backdrop, frames from both the helper's FFmpeg `ddagrab` (DXGI Desktop
  Duplication) path and its GDI `CopyFromScreen` fallback, forced by a PATH shim without
  `ddagrab`, were pixel-identical to a backdrop-only frame across the overlay rectangle: 0 of
  604,800 pixels changed, all pure magenta.
- An unprotected copy of the same overlay (same renderer, window flags and position, affinity
  `0x0`) appeared in both paths: 604,372 of 604,800 pixels changed. The real overlay has
  `WS_EX_LAYERED`, so this also revises the M0 claim that GDI cannot see layered windows for this
  window.

Result: on this configuration the Electron overlay is excluded from both shipping Windows capture
paths. Other Windows builds, multi-monitor layouts and Windows Graphics Capture remain unverified.

To repeat, run `pnpm check:overlay-capture` from the repository root on Windows. The check rebuilds
the desktop shell and helper, starts the real `apps/desktop` overlay, and checks its display
affinity (`0x11`) and rendered UI Automation elements (`Idle` and `Stop`). It covers the overlay
rectangle with a solid magenta backdrop and captures that rectangle through the helper's FFmpeg
`ddagrab` path and its GDI fallback, the latter forced by a PATH shim that hides `ddagrab`. It
also captures a backdrop-only frame and an unprotected copy of the overlay (same renderer, window
flags and position, display affinity `0x0`). The check passes only when the shipping overlay
changes 0 pixels in both captures and the unprotected copy is visible in both. It needs an
interactive Windows desktop, installed dependencies, and FFmpeg with `ddagrab` on `PATH`. The
backdrop stays topmost directly behind the shipping overlay while the check runs, the check
confirms the shipping overlay is still above it, and closes the overlay and backdrop when it ends.
Keep the pointer away from the overlay area while the check runs.

## Consequences

- Easier: the agent can see native applications, and the demonstration pipeline is untouched.
- Harder: platform-specific capture code, permissions (TCC on macOS, portals on Linux) and a
  shared frame budget. Capture must exclude the agent's own overlay.
- Revisit: when the desktop shell ships and each platform's capture is qualified with evidence.
- Capture exclusion is verified for the shipping Windows capture paths on one Windows 11
  configuration; see [Verification](#verification). Other Windows builds, multi-monitor layouts
  and Windows Graphics Capture remain unverified, so each capture method still needs a live check
  before it is qualified.
