# Flagship demonstrations (v0.2.0)

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Real applications, hosted locally, recorded with the actual Journey pipeline. No application
behaviour is faked and no production account or data is used.

Generated media lives under `artifacts/` (gitignored), so the videos are not in the repository
history. This document records exactly what exists, how it was made and how to play it.

## 1. Journey Studio tour - manually refined

- Video: `artifacts/showcases/runs/2026-12-13T03-20-17-119-journey-studio-tour/demo.mp4`
- Project: `artifacts/showcases/studio.journey.json`
- Source application: Journey Studio itself, served locally at
  `http://127.0.0.1:4318` (`journey studio --port 4318 --no-open`).
- Classification: **manually refined**. An automatic goal-directed plan of the empty Studio state
  only filled the objective field, so the sequence was written by hand: open a saved project,
  switch the presentation preset, undo it, edit a step and cancel the edit.
- What it shows: the Studio saved-project list, opening a project, the presentation stage
  controls with a real state change, undo, and the step editor's edit/cancel cycle.
- Programmatic inspection: H.264 1920x1080 at 30 fps, 9.2 s, 276 encoded frames from 11 captured
  frames, no recoveries. Opening-flash measurement: zero bright frames.

## 2. Journey website overview - goal-directed automatic

- Video: `artifacts/showcases/runs/2026-12-13T03-21-01-150-journey-website-overview/demo.mp4`
- Project: `artifacts/showcases/site.journey.json`
- Source application: the local Journey website, served at `http://127.0.0.1:4319`
  (`node scripts/serve-fixtures.mjs site 4319`).
- Classification: **goal-directed automatic**. The goal "show the product overview and how to
  install it" was interpreted deterministically; the plan tours the matching page sections in
  document order.
- What it shows: the landing page, the product and Studio sections, and the installation
  guidance.
- Programmatic inspection: H.264 1920x1080 at 30 fps, 5.97 s, 179 encoded frames from 144
  captured frames, no recoveries. Opening-flash measurement: zero bright frames.

## 3. Grafana Analytics walkthrough - independent third-party application

- Video: `artifacts/showcases/runs/2026-12-16T11-14-51-702-grafana-analytics-walkthrough/demo.mp4`
- Project: `examples/showcases/grafana/grafana.journey.json`
- Source application: **Grafana OSS 13.4.0** (AGPL-3.0), independently developed by Grafana Labs,
  run locally from the official Windows build with anonymous Viewer access on loopback. Setup,
  dashboard and launch script: `examples/showcases/grafana/`.
- Data: synthetic values from Grafana's built-in TestData datasource. No account, customer data or
  production system.
- Classification: **manually authored steps**. The 10-step sequence opens the dashboard, changes
  the time range to 30 minutes, zooms out, refreshes and scrolls to the error-budget panel.
- Programmatic inspection: H.264 1920x1080 at 30 fps, 12.33 s, 370 encoded frames from 84
  captured frames, 1.84 MB, no recoveries. Opening-flash measurement: zero bright frames.

## How to play them

```powershell
# Windows
start "" "artifacts/showcases/runs/2026-12-13T03-20-17-119-journey-studio-tour/demo.mp4"
start "" "artifacts/showcases/runs/2026-12-13T03-21-01-150-journey-website-overview/demo.mp4"
start "" "artifacts/showcases/runs/2026-12-16T11-14-51-702-grafana-analytics-walkthrough/demo.mp4"

# any platform with FFplay
ffplay "artifacts/showcases/runs/<run>/demo.mp4"
```

## How to reproduce

```powershell
# Terminal 1: the Studio showcase application
node apps/cli/dist/bin.js studio --port 4318 --no-open
# Terminal 2: the website
node scripts/serve-fixtures.mjs site 4319
# Terminal 3: Grafana (see examples/showcases/grafana/README.md)
.\examples\showcases\grafana\start-grafana.ps1 -GrafanaHome C:\tools\grafana-13.4.0

# Record (from the repository root)
node apps/cli/dist/bin.js record artifacts/showcases/studio.journey.json -o artifacts/showcases/runs
node apps/cli/dist/bin.js record artifacts/showcases/site.journey.json -o artifacts/showcases/runs
node apps/cli/dist/bin.js record examples/showcases/grafana/grafana.journey.json -o artifacts/showcases/runs
# Inspect any run programmatically
node scripts/inspect-run.mjs artifacts/showcases/runs/<run>
```

The Studio tour assumes a saved project exists in `artifacts/projects/`; one example
(`journey-site-tour.journey.json`) is written by the recording setup.

## Limits

- Human visual acceptance is still pending: these were inspected programmatically (media
  properties, frame distinctness, timeline events, opening-flash measurement) and by their author,
  not by independent viewers. The acceptance gate includes a pixel-level privacy inspection of the
  frames - see the procedure in the [approval register](../release/v0.2.0-approval-register.md).
- Two applications are Journey's own surfaces. Grafana is one independent third-party
  application, run in a synthetic local configuration; it does not establish compatibility with
  every web application.
- The Grafana demonstration uses a TestData dashboard, not a production deployment.
