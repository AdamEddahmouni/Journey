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

### Capture matrix extension (2026-12-24)

The check now detects the physical display layout (bounds and per-monitor DPI) and writes a JSON
report (`artifacts/qualification/overlay-capture-report.json` by default). On each capture path it
validates that the helper-reported virtual-desktop bounds equal the detected display union and
that the frame size matches the helper report; samples known solid-colour marker windows at fixed
physical points on every detected display; checks pointer coordinate mapping; and records capture
time and bytes. See [capture-hardening.md](../engineering/capture-hardening.md) for the matrix and
report shape.

On this machine the detector found one physical display (`2880x1800`, DPI 192, 200%), virtual
desktop `0,0,2880x1800`, and no negative-origin display. The two-display mixed-DPI cell is therefore
recorded as **unqualified** (only one physical display; two displays are required) and is not
simulated.

The extended check was run live on 2026-12-24 and wrote
`artifacts/qualification/overlay-capture-report.json`. On the single display both capture paths
passed every geometry check: overlay affinity `0x11`; helper bounds, captured frame and image all
`2880x1800` matching the virtual desktop; one physical marker at (88,88) matched frame point
(88,88) with RGB (0,255,255); pointer target and readback at (88,88) mapped to frame point (88,88);
the shipping overlay changed 0 of 604,800 pixels while the unprotected control changed 604,372 of
604,800. Protected capture: `ddagrab` 3365 ms and 624,153 bytes; GDI 1003 ms and 563,366 bytes.

Decisions from this verification:

- **`ddagrab` with GDI fallback stays the shipping Windows capture path.** No tested requirement
  failed, so WGC is deferred until a concrete exclusion, mixed-DPI geometry or performance failure
  requires it.
- **The overlay stays on the primary work area.** The shell passes
  `screen.getPrimaryDisplay().workArea` to `createOverlayWindow`; following the active window's
  monitor is not implemented. With one display that behavior cannot be qualified; if multi-monitor
  use needs it, add monitor selection and qualify it on dual-display hardware.

To repeat, run `pnpm check:overlay-capture` from the repository root on Windows. The check rebuilds
the desktop shell and helper, starts the real `apps/desktop` overlay, and checks its display
affinity (`0x11`, attributed to the display that contains it) and rendered UI Automation elements
(`Idle` and `Stop`). It covers the overlay rectangle with a solid magenta backdrop and captures
that rectangle through the helper's FFmpeg `ddagrab` path and its GDI fallback, the latter forced
by a PATH shim that hides `ddagrab`. It also captures a backdrop-only frame and an unprotected
copy of the overlay (same renderer, window flags and position, display affinity `0x0`), then
validates physical markers and pointer mapping. The check passes only when the shipping overlay
changes 0 pixels in both captures, the unprotected copy is visible in both, and the layout checks
pass. It needs an interactive Windows desktop, installed dependencies, and FFmpeg with `ddagrab`
on `PATH`. The backdrop stays topmost directly behind the shipping overlay while the check runs,
the check confirms the shipping overlay is still above it, and closes the overlay, backdrop,
markers and control when it ends. Keep the pointer away from the overlay area while the check
runs. Use `--detect-only` to record the layout without launching the overlay, `--no-build` to reuse
existing builds, and `--report <file>` to choose the report path.

## Consequences

- Easier: the agent can see native applications, and the demonstration pipeline is untouched.
- Harder: platform-specific capture code, permissions (TCC on macOS, portals on Linux) and a
  shared frame budget. Capture must exclude the agent's own overlay.
- Revisit: when the desktop shell ships and each platform's capture is qualified with evidence.
- Capture exclusion is verified for the shipping Windows capture paths on one Windows 11
  configuration; see [Verification](#verification). Two displays with mixed scale factors and a
  negative virtual-desktop origin are unqualified because this machine has one display; Windows
  Graphics Capture remains unbuilt and deferred. Other Windows builds remain unverified, so each
  capture method still needs a live check before it is qualified. The overlay stays on the
  primary work area and does not follow the active window's monitor.
