# Agent M0 spike report - retrospective

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

**Reconstructed 2026-12-25, with recovered records.** The original M0 results were recovered from
the unmerged `spike/agent-m0` branch and are preserved as a historical record in
[agent-m0-spike-results.md](agent-m0-spike-results.md). The portfolio reuse shortlist remains on
the `spike/agent-m0` branch and is not merged, matching the M0 plan's rule that only the report and
decisions merge. This retrospective records the later evidence and decisions that close M0. It is
not the original measurement report and must not be cited as one.

## What is known

- The M0 plan ([agent-m0-spike-plan.md](agent-m0-spike-plan.md)) set out Windows capture, input,
  overlay, local-model round-trip and latency experiments. Its provisional thresholds were
  planning targets, not measured results.
- **Original M0 measurements.** [agent-m0-spike-results.md](agent-m0-spike-results.md) records the
  measurements written during the spike, including overlay startup and memory, capture methods, UI
  Automation timing, model round-trip latency and 0/24 grounding accuracy for both tested local
  models. The Tauri comparison and foreground input test were blocked; no M0 threshold is claimed
  as met.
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

## What is not merged or was not measured

- The disposable probe scripts, Tauri scaffold and portfolio reuse shortlist under
  `spikes/agent-m0/` remain only on the `spike/agent-m0` branch. The M0 plan marks them disposable
  and they are not merged.
- The Tauri memory comparison and the user-priority input check were blocked or not run, as recorded
  in [agent-m0-spike-results.md](agent-m0-spike-results.md).
- Raw logs and a JSON latency baseline were not committed; the results document records the
  measurements that were written down.

Later measurements above do not replace the original M0 measurements, and no M0 threshold is
claimed as met.

## Outcome

M0 is closed for planning purposes through the recovered original records, this retrospective and
the downstream evidence. D1 and D8 are resolved in the
[master plan](agent-master-plan.md#13-decision-register); M1 and M3 progress is tracked in
[agent-m1-progress.md](agent-m1-progress.md). The recovered original records stay separate rather
than being merged into this account.
