# Agent M1 progress

Status: engine, shell and CLI slices landed, 2026-12-22. Branch `feat/agent-m1`. The plan is
`docs/engineering/agent-m1-protocol-plan.md` and the program is
`docs/engineering/agent-master-plan.md` (both on the planning branch).

## Landed

| Area                           | Contents                                                                                                                                                                                                                                                                   | Tests |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Protocol (A8)                  | `agent/` module: primitives, the closed desktop action set (pointer, keys, window, waitFor), the journal entry with the deny-refused invariant, the `agent.session` document with unique action ids, the `agent.task` document, package exports and the compatibility note | 38    |
| Policy (A3)                    | Four risk classes, allow/confirm/deny decisions, never-unattended denial of consequential actions, an input arbiter (real-input cooldown, kill switch) and write-time redaction of sensitive text and window titles                                                        | 16    |
| Surface and loop (A4, A14)     | The `DesktopSurface` contract, a deterministic `FakeDesktop`, and a bounded loop that validates model output, re-ids actions, applies the policy, confirms, performs and journals                                                                                          | 10    |
| Model gateway (A5)             | Provider registry with per-task routing, usage ledger, an OpenAI-compatible provider that reuses the endpoint transport rule, and a computer-use adapter with one repair attempt                                                                                           | 13    |
| Windows surface (A1, A2)       | The embedded PowerShell/C# helper (window list, focus with `AttachThreadInput`, close, click, move, drag, scroll, type, capture, launch) behind the injectable runner, plus chord and SendKeys translation                                                                 | 13    |
| Voice (A6)                     | Energy VAD, transcript assembler and a barge-in controller that cancels speech when the user speaks; the microphone and speaker adapters are intentionally elsewhere                                                                                                       | 14    |
| Sharing and sessions (A12)     | A share registry that can only suggest (no approve or execute API), with expiry, revocation and bounded queues; a session manager with isolated per-lane journals                                                                                                          | 16    |
| Session review (A9 groundwork) | Session summary and a replay planner that re-applies the policy, so a consequential action is confirmed again                                                                                                                                                              | 4     |
| Automations (A10)              | Parameterized `agent.task` resolution, recording executed actions from a session, and a task planner that drives the bounded loop                                                                                                                                          | 20    |
| Desktop shell (A7)             | `apps/desktop`: Electron overlay (click-through, content-protected, excluded from capture), control window, tray, global shortcut, typed preload IPC, and the confirmation queue that is the only path to an answer                                                        | 4     |
| CLI (M1-42)                    | `journey agent <instruction>` with `--fake`, `--script`, `--max-actions`, `--out` and `--json`, so the loop and policy run without a model                                                                                                                                 | 2     |
| ADRs (M1-43, M1-44)            | [0007 OS automation](../decisions/0007-desktop-agent-os-automation.md) and [0008 desktop capture](../decisions/0008-desktop-capture-method.md), both accepted                                                                                                              | docs  |

`pnpm verify` passes on the branch: 451 tests passed, 11 skipped across 51 test files. That is 73
more tests than the first M1 commit.

## Informed by the M0 spike

The spike (branch `spike/agent-m0`) found that image resolution dominates latency, that
general-purpose VLMs are not UI-grounded, that GDI capture is invalid, and that a background
process cannot steal focus on Windows. Those findings shape the remaining work rather than being
rediscovered.

## Known limits

- The Windows capture command prefers FFmpeg's `ddagrab` (DXGI Desktop Duplication) and falls back
  to GDI only when `ddagrab` is unavailable. A live run listed 9 windows, found the front window
  and captured a 680 KB frame. The real Electron overlay was later verified absent from both
  `ddagrab` and GDI `CopyFromScreen` on Windows 11 Home build 26300, with an unprotected copy visible
  in both; see [ADR 0008](../decisions/0008-desktop-capture-method.md#verification).
- The Windows input adapter is covered by unit tests with a fake runner; it has not been exercised
  end to end on a live desktop in this environment.
- The desktop shell compiles and its confirmation queue is tested. Its overlay was launched on a
  real Windows 11 display for the capture-exclusion check, but the full shell flow has not been
  qualified on a live desktop.
- The local VLM measurements from the spike (0/24 grounding for two general models, 2.5 s TTFT at
  1024 px) mean a UI-specialized model is still required for useful grounding.

## Remaining

| Item                                              | Why it is not landed here                                                                                               |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| WGC/DXGI capture helper                           | Needs a native capture helper; the GDI stopgap is documented above.                                                     |
| macOS and Linux adapters (M4)                     | Hardware-gated: no Mac device, and Linux needs a desktop environment. The `DesktopSurface` interface is ready for them. |
| ADR acceptance                                    | The founder accepts 0007 and 0008; they are proposed.                                                                   |
| Real-desktop qualification of the shell and input | Requires a human at an interactive desktop.                                                                             |
