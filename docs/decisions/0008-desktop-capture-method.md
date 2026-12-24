# 0008 - Second capture method for desktop perception

- Status: accepted
- Date: 2026-12-22
- Supersedes: none (extends 0002)
- Superseded by: none

## Context

[ADR 0002](0002-capture-method.md) chose one production capture method: Playwright's screencast
for browser demonstrations. The desktop agent must see native applications, which Playwright
cannot capture, so a second method is unavoidable.

The M0 spike measured the candidates on Windows 11:

- GDI `CopyFromScreen` is not a valid desktop capture method: it cannot see layered windows and
  returned stale frames even while the screen changed.
- `desktopCapturer` thumbnails (DWM) work but cost 220-305 ms per frame, too slow for real time.
- Content protection (`WDA_EXCLUDEFROMCAPTURE`) is honored by DWM-based capture and not by GDI.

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

## Consequences

- Easier: the agent can see native applications, and the demonstration pipeline is untouched.
- Harder: platform-specific capture code, permissions (TCC on macOS, portals on Linux) and a
  shared frame budget. Capture must exclude the agent's own overlay.
- Revisit: when the desktop shell ships and each platform's capture is qualified with evidence.
- Capture exclusion is verified per method: it is proven for DWM-based capture (control:
  visible unprotected, absent protected) and was **not established** for DXGI duplication. The
  overlay must be verified against every capture method before that method is qualified.
