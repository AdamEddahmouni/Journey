# Desktop capture hardening matrix

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Internal engineering record, 2026-12-24. This records the live display matrix
for overlay capture exclusion and geometry. It is evidence about specific
hardware and builds, not a platform-wide guarantee.

## What the check covers

`scripts/check-overlay-capture.mjs` builds the desktop shell and helper, starts
the real Electron overlay, and captures the desktop through both shipping
Windows paths: FFmpeg `ddagrab` (DXGI Desktop Duplication) and the GDI
`CopyFromScreen` fallback (forced with a PATH shim that hides `ddagrab`).

The extended check adds:

- physical display detection through `scripts/lib/overlay-check.ps1 -Action
displays` (per-monitor DPI aware: bounds and scale in physical pixels);
- a check that the helper-reported virtual-desktop bounds equal the detected
  display union and that each frame size equals the helper report;
- known solid-colour marker windows at fixed physical points on every detected
  display, sampled in both capture paths and mapped through virtual-desktop
  bounds and frame scale;
- pointer physical-coordinate mapping on the last detected display (move to a
  known point, read the coordinates back, and record the corresponding frame
  points);
- capture wall time and PNG byte size for every frame; and
- a machine-readable report at
  `artifacts/qualification/overlay-capture-report.json` by default.

The existing overlay rectangle test is unchanged: the shipping overlay must
have display affinity `0x11` (`WDA_EXCLUDEFROMCAPTURE`), change 0 pixels over a
magenta backdrop in both paths, and an unprotected positive control must be
visible in both paths.

`--detect-only` records the layout and matrix statuses without starting the
overlay. `--no-build` reuses existing desktop and core builds. `--help` prints
the options.

## Environment

- Windows 11 Home build 26300, Intel Core Ultra 7 256V, Intel Arc 140V iGPU.
- Electron 45.8.2, FFmpeg 9.0 full build with `ddagrab`, Node 22.23.5.
- Physical display layout detected on 2026-12-24:
  - `\\.\DISPLAY1`: origin `0,0`, `2880x1800`, DPI `192x192` (200%), primary.
  - Virtual desktop bounds: `0,0,2880x1800`.
  - Displays: 1. Virtual desktop origin is not negative.

## Matrix

| Cell                                                       | Status                | Evidence or reason                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows 11, single display 200%, `ddagrab`                 | Qualified             | Overlay affinity `0x11`, 0/604,800 pixels changed over the magenta backdrop, unprotected control visible (604,372/604,800 changed); ADR 0008 verification, 2026-12-24.                                                                                                                         |
| Windows 11, single display 200%, GDI fallback              | Qualified             | Same run; 0/604,800 protected pixels changed, unprotected control visible; ADR 0008 verification, 2026-12-24.                                                                                                                                                                                  |
| Windows 11, single display, bounds/frame/markers/pointer   | Qualified             | Live run 2026-12-24 (`artifacts/qualification/overlay-capture-report.json`): virtual desktop and frame `0,0,2880x1800` matched; 1 marker at (88,88) matched RGB (0,255,255); pointer target/readback 88,88 mapped to frame 88,88; overlay affinity `0x11`; 0/604,800 protected pixels changed. |
| Windows 11, two displays at 100% and 200%, negative origin | Unqualified           | Hardware absent: only one physical display on this machine; no display left of or above the primary, so the virtual desktop origin is not negative.                                                                                                                                            |
| Windows Graphics Capture (WGC)                             | Unqualified, deferred | No native WGC helper is built. `ddagrab` and GDI have no observed failure on the tested configuration.                                                                                                                                                                                         |
| macOS overlay exclusion                                    | Unqualified           | No macOS hardware; ScreenCaptureKit path is not exercised here.                                                                                                                                                                                                                                |

A cell is marked qualified only from a live run on the named configuration. A
simulated display, a geometry unit test or the layout detector alone does not
qualify the dual-display cell.

## Decisions

1. **Capture path stays `ddagrab` with GDI fallback.** On the one tested
   Windows configuration both paths exclude the overlay and show the
   unprotected control. WGC is deferred until a concrete failure in overlay
   exclusion, mixed-DPI geometry or performance requires it. The open question
   remains untested on dual-display hardware.
2. **Overlay stays on the primary work area.** `apps/desktop/src/main.ts`
   passes `screen.getPrimaryDisplay().workArea` to `createOverlayWindow`.
   Following the active window's monitor is not implemented. With one display
   its behavior cannot be qualified; if multi-monitor use needs it, add
   monitor selection in the shell and qualify it on dual-display hardware. This
   is recorded as a limitation, not a tested feature.
3. **Unqualified is a result.** The dual-display mixed-DPI cell is recorded as
   unqualified on this machine instead of being skipped or simulated.

## Reproduce

```sh
# Record the detected layout only (does not launch the overlay):
node scripts/check-overlay-capture.mjs --detect-only

# Live single-display check (needs an interactive desktop and FFmpeg with ddagrab):
node scripts/check-overlay-capture.mjs

# Write the report elsewhere:
node scripts/check-overlay-capture.mjs --report artifacts/qualification/overlay-capture-report.json

# Existing package script:
pnpm check:overlay-capture
```

The live check must run without another process moving the pointer or covering
the display. It closes the overlay, backdrop, markers and control when it ends.

## Limits

- Two displays at different scale factors with a negative virtual-desktop
  origin remain unqualified until real hardware is available.
- Only the tested Windows 11 build and GPU are covered.
- Marker and pointer checks verify physical-coordinate mapping for the
  detected layout; they do not qualify capture latency or frame rate under a
  moving workload.
- WGC is not evaluated.
