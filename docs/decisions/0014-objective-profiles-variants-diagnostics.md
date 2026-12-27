# 0014 - Objective profiles, presentation variants and presentation diagnostics

- Status: accepted
- Date: 2026-12-27
- Supersedes: none
- Superseded by: none
- Related: [ADR 0012](0012-composition-performance.md),
  [Objective profiles and variants](../engineering/objective-profiles.md),
  [Project Velocity plan](../engineering/project-velocity-plan.md)

## Context

Journey can discover, plan, capture, compose and selectively regenerate demonstrations. The
next phase adds reusable direction presets, presentation-only presets and measurable
presentation checks. These must not silently change existing plans, recapture a recording for a
visual change, or present guesses as verified application facts.

## Decision

1. Add **objective profiles** as a standalone, versioned (`schemaVersion: 1`), Zod-validated,
   deterministic module in `packages/core/src/objectives`. Profiles are configuration, not a
   protocol change. Planning consumes them only when explicitly requested; omitted profiles keep
   the previous behavior. Focus terms, duration and step preference are wired into deterministic
   planning. Other directives are returned to future adapters and are not claimed as applied.
2. Add **presentation variants** as a standalone, versioned (`schemaVersion: 1`) module in
   `packages/core/src/variants`. A variant resolves to existing validated presentation fields and
   `exportRun` options without changing project steps or browser capture. Controls unsupported by
   the current protocol or compositor are explicitly marked partial or unsupported.
3. Add **presentation diagnostics** as a pure analyzer in `packages/core/src/diagnostics` with a
   strict split between measured `deterministic-defect` findings and model-based
   `heuristic-recommendation` findings. Findings carry evidence, timestamp, scene/step, severity
   and corrective action. Missing evidence is reported as not evaluated.
4. The CLI exposes `plan`/`generate --objective-profile`, `export --presentation-variant` and
   `diagnose [--run]`. Studio and protocol changes are not part of this decision.

## Consequences

- Existing behavior remains the default; all three capabilities are opt-in and versioned.
- Presentation-only re-rendering can reuse an existing run, but portrait output is a stage resize,
  not automatic vertical reframing; dense interfaces can remain clipped.
- Objective profile fields beyond planning terms, duration and step cap need adapters before they
  affect scenes, callouts or camera motion.
- Profile, variant and diagnostic quality beyond unit tests still requires the open quality-lab,
  Studio browser and real-application qualification lanes.
