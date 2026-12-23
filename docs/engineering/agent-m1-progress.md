# Agent M1 progress

Status: in progress, 2026-12-22. Branch `feat/agent-m1`. The plan is
[agent-m1-protocol-plan.md](agent-m1-protocol-plan.md) and the program is
[agent-master-plan.md](agent-master-plan.md).

## Landed

| Area                       | Contents                                                                                                                                                                                                                                        | Tests |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Protocol (A8)              | `agent/` module: primitives, the closed desktop action set (pointer, keys, window, waitFor), the journal entry with the deny-refused invariant, the `agent.session` document with unique action ids, package exports and the compatibility note | 30    |
| Policy (A3)                | Four risk classes, allow/confirm/deny decisions, never-unattended denial of consequential actions, an input arbiter (real-input cooldown, kill switch) and write-time redaction of sensitive text and window titles                             | 16    |
| Surface and loop (A4, A14) | The `DesktopSurface` contract, a deterministic `FakeDesktop`, and a bounded loop that validates model output, re-ids actions, applies the policy, confirms, performs and journals                                                               | 10    |
| Model gateway (A5)         | Provider registry with per-task routing, usage ledger, an OpenAI-compatible provider that reuses the endpoint transport rule, and a computer-use adapter with one repair attempt                                                                | 13    |

`pnpm verify` passes on the branch: 378 tests passed, 11 skipped.

## Informed by the M0 spike

The spike (branch `spike/agent-m0`) found that image resolution dominates latency, that
general-purpose VLMs are not UI-grounded, that GDI capture is invalid, and that a background
process cannot steal focus on Windows. Those findings shape the remaining work rather than being
rediscovered.

## Remaining

| Item                           | Why it is not landed here                                                                                                                     |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Real OS adapters (A1, A2)      | They must reuse the C# capture/audio/focus helper found in Lumen; hand-rolling another GDI adapter would repeat a measured failure.           |
| Desktop shell and overlay (A7) | The overlay prototype exists in the spike, but the shell decision (D1) is still open and the confirmation UI needs the policy contract wired. |
| `journey agent` CLI (M1-42)    | A command without real adapters would only drive the fake desktop.                                                                            |
| ADRs (M1-43, M1-44)            | The OS automation and second capture method records need the shell decision first.                                                            |
| Checkpoint (M1-45)             | Follows the remaining slices.                                                                                                                 |
