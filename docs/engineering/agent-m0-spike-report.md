# Agent M0 spike report - retrospective

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

**Reconstructed 2026-12-25.** The original M0 spike report and its raw measurements are not in the
repository or its history. This retrospective records only facts that later repository evidence
supports. It is not the original measurement report and must not be cited as one.

## What is known

- The M0 plan ([agent-m0-spike-plan.md](agent-m0-spike-plan.md)) set out Windows capture, input,
  overlay, local-model round-trip and latency experiments. Its provisional thresholds were
  planning targets, not measured results.
- **D1 - shell: Electron.** The shell is implemented in `apps/desktop` as an Electron application
  (`apps/desktop/package.json` declares Electron `^45.0.0`; the lockfile resolves 45.8.2). The
  decision and its architecture are recorded in
  [ADR 0010](../decisions/0010-electron-desktop-shell.md). The overlay capture-exclusion check
  passed on one Windows 11 configuration on 2026-12-24 for the two shipping Windows capture paths,
  as recorded in [ADR 0008](../decisions/0008-desktop-capture-method.md#verification) and
  [capture-hardening.md](capture-hardening.md).
- **D8 - local model baseline: none qualified.** The later grounding qualification measured
  Holo1.5-7B and UI-TARS-1.5-7B on 2026-12-24. Both failed the production grounding prompt and
  the five-task gate. See [grounding-qualification.md](grounding-qualification.md) and
  [agent-m1-progress.md](agent-m1-progress.md#grounding-qualification). A live model session
  requires a user-configured OpenAI-compatible endpoint; the scripted accessibility-first path is
  the qualified path.
- **Downstream qualification.** M1 passed 13/13 live scripted checks on one Windows 11 desktop on
  2026-12-24. M3's CLI recording/projection/export path and the Electron shell's recording,
  embedded Studio, edit/save and re-export flow have live fixture evidence; the shell run used a
  scripted local endpoint. See [agent-m1-progress.md](agent-m1-progress.md) for the exact evidence
  and its limits.

## What was not recovered

- The original spike report, raw measurement logs and spike code (`spikes/agent-m0/`).
- Measured capture cadence, input latency, memory comparison against Tauri, model time-to-first-token
  and fixture grounding accuracy from the spike.
- Any committed JSON latency baseline or the original shortlist scoring table.

Those gaps are recorded as unknown. Later measurements above do not replace the missing M0
measurements, and no M0 threshold is claimed as met.

## Outcome

M0 is closed for planning purposes through this retrospective and the downstream evidence. D1 and
D8 are resolved in the [master plan](agent-master-plan.md#13-decision-register); M1 and M3 progress
is tracked in [agent-m1-progress.md](agent-m1-progress.md). If raw M0 records are recovered later,
they should be preserved as a separate historical artifact rather than merged into this account.
