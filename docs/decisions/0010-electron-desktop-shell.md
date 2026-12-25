# 0010 - Electron desktop shell

- Status: accepted
- Date: 2026-12-25
- Supersedes: none
- Superseded by: none
- Related: [0007 - Desktop agent OS automation](0007-desktop-agent-os-automation.md),
  [0008 - Desktop capture method](0008-desktop-capture-method.md),
  [0009 - Desktop project schema](0009-desktop-project-schema.md)

## Context

The desktop agent program planned to choose its shell (D1) after an M0 spike comparing Electron
and Tauri. The M0 spike records were not retained. Later M1 and M3 work implemented the shell in
`apps/desktop`, but the OS automation and project-schema decisions (ADRs 0007 and 0009) did not
record the shell choice or its security boundary. The accepted architecture needs one record for
that choice.

## Decision

Use Electron for the Journey desktop shell in `apps/desktop`.

- The main process owns window creation, agent sessions, the model provider, confirmation
  handling and the local Studio server. It runs the Studio server on loopback (`127.0.0.1`) with
  an ephemeral port and its per-process session token.
- The overlay and control renderers run with `contextIsolation: true` and
  `nodeIntegration: false`. The narrow preload bridge exposes only start, status, confirmation,
  stop and open-Studio operations. The embedded Studio window runs with sandboxing enabled.
- The shell supports one active agent run at a time. Stop, the tray command and the confirmation
  queue are owned by the main process.
- The implemented shell is wired for Windows only. macOS and Linux adapters remain unqualified
  and are not wired into the shell or CLI.

The decision is implemented in `apps/desktop/src/main.ts`, `apps/desktop/src/preload.ts` and
`apps/desktop/src/session.ts`. The M0 closure is recorded in
[agent-m0-spike-report.md](../engineering/agent-m0-spike-report.md), and current progress and
limits are in [agent-m1-progress.md](../engineering/agent-m1-progress.md).

## Rejected alternatives

- **Tauri.** The M0 spike was meant to compare memory, capture and sidecar costs, but its
  measurements were not retained. Reusing the existing Node engine, local Studio server and typed
  preload bridge in an Electron shell was the path actually implemented and qualified. Tauri is
  not adopted; a move to it needs a new decision backed by evidence.
- **Native shells per operating system.** Separate native shells would duplicate the overlay,
  IPC, tray, update and Studio embedding work on every platform before the Windows path is
  qualified. Rejected for the current stage.

## Consequences

- Easier: one JavaScript/TypeScript runtime for the engine, CLI, Studio and shell; the embedded
  Studio and the agent loop reuse existing packages; the preload boundary is small and testable
  without Electron.
- Harder: the shell ships a large runtime dependency (Electron 45.8.2 in the lockfile), and the
  renderer/preload boundary must stay narrow. Electron needs a display for live checks, so the
  full shell is not started in automated tests or CI; the capture-exclusion check stays an
  on-demand Windows check.
- Unqualified: macOS and Linux shell qualification, Electron packaging, and dual-display capture.
  Revisit at M4 platform qualification and before any packaged distribution.
