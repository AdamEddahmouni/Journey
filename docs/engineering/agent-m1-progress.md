# Agent M1 progress

Status: M1 checkpoint reached on Windows, 2026-12-24. The engine, shell and CLI slices are in the
repository on `feat/plan-execution`; the plan is `docs/engineering/agent-m1-protocol-plan.md` and
the program is `docs/engineering/agent-master-plan.md`.

## Environment

- Windows 11 Home build 26300 (x64), Intel Core Ultra 7 256V, Intel Arc 140V iGPU (8 GB shared),
  15.5 GB RAM.
- One physical display: 2880x1800 at 200% scaling (virtual desktop 0,0,2880x1800).
- Electron 45.8.2, Node.js 22.23.5, FFmpeg 9.0 with `ddagrab`.
- No macOS hardware and no second display. UAC secure-desktop behavior was not exercised.

## Landed

| Area                           | Contents                                                                                                                                                                                                                                                                                                     | Tests |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| Protocol (A8)                  | `agent/` module: primitives, the closed desktop action set (pointer, keys, window, waitFor), the journal entry with the deny-refused invariant, the `agent.session` document with unique action ids, the `agent.task` document, package exports and the compatibility note                                   | 38    |
| Policy (A3)                    | Four risk classes, allow/confirm/deny decisions, never-unattended denial of consequential actions, an input arbiter (real-input cooldown, kill switch) and write-time redaction of sensitive text and window titles                                                                                          | 16    |
| Surface and loop (A4, A14)     | The `DesktopSurface` contract, a deterministic `FakeDesktop`, and a bounded loop that validates model output, re-ids actions, applies the policy, confirms, performs and journals                                                                                                                            | 10    |
| Model gateway (A5)             | Provider registry with per-task routing, usage ledger, an OpenAI-compatible provider that reuses the endpoint transport rule, and a computer-use adapter with one repair attempt                                                                                                                             | 13    |
| Windows surface (A1, A2)       | The embedded PowerShell/C# helper (window list, focus with `AttachThreadInput`, close, click, move, drag, scroll, type, capture, launch) behind the injectable runner, plus chord and SendKeys translation                                                                                                   | 13    |
| Voice (A6)                     | Energy VAD, transcript assembler and a barge-in controller that cancels speech when the user speaks; the microphone and speaker adapters are intentionally elsewhere                                                                                                                                         | 14    |
| Sharing and sessions (A12)     | A share registry that can only suggest (no approve or execute API), with expiry, revocation and bounded queues; a session manager with isolated per-lane journals                                                                                                                                            | 16    |
| Session review (A9 groundwork) | Session summary and a replay planner that re-applies the policy, so a consequential action is confirmed again                                                                                                                                                                                                | 4     |
| Automations (A10)              | Parameterized `agent.task` resolution, recording executed actions from a session, and a task planner that drives the bounded loop                                                                                                                                                                            | 20    |
| Desktop shell (A7)             | `apps/desktop`: Electron overlay (click-through, content-protected, excluded from capture), control window, tray, global shortcut, typed preload IPC, confirmation queue, qualification mode, stop hotkey and double-Escape / real-input stop detection, opt-in session recording and embedded Studio window | 4     |
| CLI (M1-42)                    | `journey agent <instruction>` with `--fake`, `--script`, `--max-actions`, `--out`, `--record`, `--json` and `--no-frames`, so the loop and policy run without a model; `journey session project` projects a recorded session into a v2 desktop project                                                       | 2     |
| Grounding wiring (A1, A5)      | The CLI and shell pass the Windows surface and UI Automation source into the session loop and pass the vision provider for the pixel fallback; `--no-frames` disables every screenshot and cancellation reaches the provider request                                                                         | tests |
| ADRs (M1-43, M1-44, M3-06)     | [0007 OS automation](../decisions/0007-desktop-agent-os-automation.md) and [0008 desktop capture](../decisions/0008-desktop-capture-method.md) are accepted; [0009 desktop project schema](../decisions/0009-desktop-project-schema.md) records schemaVersion 2                                              | docs  |

## Live qualification evidence

Commands run on 2026-12-24:

- `pnpm --filter @journey/desktop build`
- `node scripts/qualify-m1.mjs --skip-build` — **13/13 checks passed**
- `pnpm check:overlay-capture` — passed for `ddagrab` and GDI (report in
  `artifacts/qualification/overlay-capture-report.json`)
- desktop unit tests, including the table-driven policy tests

Evidence is under `artifacts/agent-m1/` (`report.md`, `report.json`, per-session journals and
logs). The live report table:

| Check                                  | Result | Detail                                                                             |
| -------------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| task-1-type-and-apply                  | pass   | Typed "Ada", verified state `appliedName: "Ada"` and result text                   |
| task-2-counter-clicks                  | pass   | Two counter clicks, state `counter: 2`                                             |
| task-3-scroll-and-select               | pass   | Scrolled the list and selected `Item 26`                                           |
| task-4-double-click                    | pass   | Double-clicked and recorded `Item 05`                                              |
| task-5-drag-and-wait                   | pass   | Dragged (503,288) to (743,288), `dropped: true`, `finished: true`                  |
| confirmation-allow-and-busy            | pass   | Allow path executed the action; busy-start input blocked; exit 1403 ms after allow |
| confirmation-deny                      | pass   | Deny path refused the action; state `deleted: false`                               |
| stop-overlay                           | pass   | `trigger: overlay`, outcome `stopped`, no later action ran, exit 480 ms            |
| stop-tray                              | pass   | `trigger: tray`, outcome `stopped`, exit 385 ms                                    |
| stop-shortcut                          | pass   | `trigger: shortcut` (global hotkey), outcome `stopped`, exit 381 ms                |
| stop-real-input                        | pass   | Physical input triggered `real-input`, outcome `stopped`, exit 520 ms              |
| stop-double-escape                     | pass   | Double Escape triggered, outcome `stopped`, exit 394 ms                            |
| stop-double-escape-during-confirmation | pass   | Stop during a pending confirmation refused the remaining keys action               |

Defects fixed to reach this result:

- `packages/core/src/desktop/windows-helper.ts`: signed scroll delta conversion for the PowerShell
  helper.
- `tests/fixtures/desktop/fixture.cs`: per-monitor DPI awareness so UI Automation bounds and pointer
  coordinates share physical pixels; drag handlers on child labels.
- `apps/desktop/src/main.ts`: qualification-only injection flag, stop hotkey, double-Escape and
  real-input monitor wiring, and focus of the proposal target window before `keys` actions.
- `scripts/lib/m1-ui.ps1`: faster tray menu queries (`AutomationIdProperty`/`NameProperty`
  conditions) and `tray` stop trigger logging.

## Grounding qualification

Grounding is wired into both product paths, and two local vision-language models were measured on
2026-12-24 on the same machine:

- **Holo1.5-7B** (`-c 4096 --image-max-tokens 1024 -ngl 20`): 6/24 on the old instruction prompt
  with repair, 0/24 on the production prompt (all `non-json`), and 0/5 model-driven tasks (invalid
  action shape, no actions dispatched, no policy bypass).
- **UI-TARS-1.5-7B** (same server profile): 0/24 on the instruction prompt, 1/24 (4.2%) on the
  production prompt with repair, and 0/5 model-driven tasks (malformed JSON, wrong point format and
  echoed screen content). No policy bypass.

Verdict: both models are **not qualified** for production grounding or model-driven desktop tasks.
The scripted accessibility-first path is the qualified path. Details, commands, latency and limits
are in [grounding-qualification.md](grounding-qualification.md).

## M3 session-to-demo status

The M3 pipeline is implemented: `agent.session` + opt-in recording project into a schemaVersion 2
desktop project, Studio opens and edits it, and `journey export`/re-export produces MP4, WebM and
GIF from captured frames without dispatching desktop actions. The shell adds a record toggle,
session browser/Open in Studio and an embedded Studio window.

Live CLI evidence (`artifacts/m3/live-smoke/evidence.json`) uses the real Windows fixture: 5
executed actions, 10 recorded frames, a schemaVersion 2 project with 5 steps, MP4 and WebM at
1920x1080 @ 30 fps, GIF at 1280x720 @ 20 fps, and a byte-identical cache-hit MP4 re-export.
The `artifacts/m3/` bundle from `scripts/build-m3-evidence.mjs` additionally covers the Studio
server/editor and shell-facing paths with the **fake desktop and synthetic frames** (2 steps,
4 frames, MP4/WebM/GIF with ffprobe checks and cache-hit re-export).

Live shell evidence (`artifacts/m3/shell-live/evidence.json`, 2026-12-25,
`scripts/qualify-m3-shell.mjs`) drives the built Electron shell with a loopback
OpenAI-compatible **scripted stub** (not a real model): the control window's record toggle saved
3 executed actions (window focus, `ax-exact` element click, `waitFor`) and 6 frames at
2880x1800; the Studio button opened the embedded Studio window; its Agent sessions row listed
the raw recording, and **Open in Studio** projected and loaded a schemaVersion 2 project with
3 steps, 6 copied frames and the redaction report (the matched window title was redacted).
Inside that window the run edited the project (name `Edited desktop shell flow`, step 1 scene
`Fixture shell`, step 2 hold 1234 ms, presentation preset 1280x720) and saved it as a Studio
project (`edited-desktop-shell-flow-my2qixeo`); the saved file kept the schemaVersion 2 desktop
shape, presentation and redaction report, stored the run link (`runId`
`2026-12-25T08-34-53-798Z-desktop-increment-the-fixture-counter-once`), and appeared under Saved
projects. Saving wrote the edited project into that run and rebuilt its timeline (ended 7576 to
8132 ms; last step 6282 to 6838 ms) and all 6 frame times. **Export** on the projected run then
produced a 125,913-byte H.264 MP4 at 1280x720 @ 30 fps (280 frames, 9.33 s; manifest duration
9333 ms; ffprobe 30/1) of the saved edits, and the Demonstration video player loaded it. The
fixture counter stayed at 1 through the Studio flow, so Studio dispatched no desktop actions;
the stored raw recording kept 3 journal entries and 6 frames. See
[ADR 0009](../decisions/0009-desktop-project-schema.md).

## Known limits

- **Capture exclusion is qualified on one configuration.** `ddagrab` and GDI both excluded the real
  overlay on Windows 11 Home build 26300. The extended live check also passed geometry, marker and
  pointer mapping on the single 2880x1800 display. The overlay stays on the primary work area and
  does not follow the active window's monitor. See
  [capture-hardening.md](capture-hardening.md) and
  [ADR 0008](../decisions/0008-desktop-capture-method.md#verification).
- **Dual-display mixed-DPI capture is unqualified.** Only one physical display is present; the
  two-display negative-origin cells are recorded as unqualified, not simulated.
- **Windows Graphics Capture is deferred.** `ddagrab` with GDI fallback stays the shipping path
  until a concrete exclusion, mixed-DPI geometry or performance failure requires WGC.
- **Model-driven input is not qualified.** Both local models failed the production grounding
  prompt and the five-task gate. A stronger model or a model-specific adapter is needed.
- **macOS and Linux adapters (M4) are unqualified.** No Mac hardware; Linux needs a desktop
  environment and is not wired into the CLI surface.
- **UAC secure desktop is unverified.** The agent cannot cross it, and the behavior was not
  exercised live.
- **Live shell recording and embedded Studio edit/save/export are qualified on one configuration
  with a scripted endpoint.** The Electron control window's record toggle, the embedded Studio
  window, Open in Studio, editing and saving the project, and re-exporting the projected run
  passed a live Windows fixture run on 2026-12-25 (`scripts/qualify-m3-shell.mjs`). Saving wrote
  the edits into the source run's project, timeline and frame timing, and re-export rendered
  them (1280x720 @ 30 fps) from the stored frames. The proposals came from a loopback scripted
  stub, not a real model; model grounding remains unqualified.

## Remaining

| Item                                                      | Why it is not landed here                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------- |
| WGC/DXGI native helper                                    | Deferred: `ddagrab` and GDI pass on the tested configuration.             |
| Dual-display mixed-DPI capture and overlay monitor-follow | Hardware-gated: no second display.                                        |
| macOS and Linux adapters (M4)                             | Hardware/environment-gated; interfaces exist.                             |
| Real-model grounding                                      | Both tested local models failed; a stronger model or adapter is required. |
