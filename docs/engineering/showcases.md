# Flagship demonstrations (v0.2.0)

Real applications, hosted locally, recorded with the actual Journey pipeline. No
application behaviour is faked and no production account or data is used.

Generated media lives under `artifacts/` (gitignored), so the videos are not in
the repository history. This document records exactly what exists, how it was
made and how to play it.

## 1. Journey Studio tour - manually refined

- Video: `artifacts/showcases/runs/2026-12-12T20-30-31-981-journey-studio-tour/demo.mp4`
- Project: `artifacts/showcases/studio.journey.json`
- Source application: Journey Studio itself, served locally at
  `http://127.0.0.1:4318` (`journey studio --port 4318 --no-open`).
- Classification: **manually refined**. An automatic goal-directed plan of the
  empty Studio state only filled the objective field, so the sequence was
  written by hand: open a saved project, switch the presentation preset to
  square, undo it, edit step 2 and cancel the edit.
- What it shows: the Studio's saved-project list, opening a project, the
  presentation stage controls with a real state change, undo, and the step
  editor's edit/cancel cycle.
- Programmatic inspection: H.264 1920x1080 at 30 fps, 9.8 s, 295 encoded frames,
  one navigate, four click and one select event, four distinct sampled frames.

## 2. Journey website overview - goal-directed automatic

- Video: `artifacts/showcases/runs/2026-12-12T20-27-05-970-journey-website-overview/demo.mp4`
- Project: `artifacts/showcases/site.journey.json`
- Source application: the local Journey website, served at `http://127.0.0.1:4319`
  (`node scripts/serve-fixtures.mjs site 4319`).
- Classification: **goal-directed automatic**. The goal "show the product
  overview and how to install it" was interpreted deterministically; the plan
  tours the matching page sections in document order.
- What it shows: the landing page, its product sections and the installation
  guidance.
- Programmatic inspection: H.264 1920x1080 at 30 fps, 9.6 s, 288 encoded frames,
  one navigate and three scroll events, four distinct sampled frames.

## How to play them

```powershell
# Windows
start "" "artifacts/showcases/runs/2026-12-12T20-30-31-981-journey-studio-tour/demo.mp4"
start "" "artifacts/showcases/runs/2026-12-12T20-27-05-970-journey-website-overview/demo.mp4"

# any platform with FFplay
ffplay "artifacts/showcases/runs/<run>/demo.mp4"
```

## How to reproduce

```powershell
# Terminal 1: the Studio showcase application
node apps/cli/dist/bin.js studio --port 4318 --no-open
# Terminal 2: the website
node scripts/serve-fixtures.mjs site 4319
# Record (from the repository root)
node apps/cli/dist/bin.js record artifacts/showcases/studio.journey.json -o artifacts/showcases/runs
node apps/cli/dist/bin.js record artifacts/showcases/site.journey.json -o artifacts/showcases/runs
# Inspect any run programmatically
node scripts/inspect-run.mjs artifacts/showcases/runs/<run>
```

The Studio tour assumes a saved project exists in `artifacts/projects/`; one
example (`journey-site-tour.journey.json`) is written by the recording setup.

## Limits

- Human visual acceptance is still pending: these were inspected
  programmatically (media properties, frame distinctness, timeline events) and
  by their author, not by independent viewers.
- Both applications are Journey's own surfaces. They prove the pipeline on
  real, non-trivial React/Fastify applications, but they are not third-party
  showcases.
