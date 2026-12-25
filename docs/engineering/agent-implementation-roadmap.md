# Journey agent implementation roadmap

> **For agentic workers:** This roadmap is the task inventory for the program in
> [agent-master-plan.md](agent-master-plan.md). Each task is an independently testable deliverable
> and is intended to become one issue. The first executable slice is
> [agent-m0-spike-plan.md](agent-m0-spike-plan.md), written in full step detail. Line-level plans
> for later milestones are written at their gate, because the spike settles the shell and model
> decisions those plans depend on.

- Status: active, 2026-12-25. M1 is qualified on one Windows 11 desktop; the M3 CLI recording/projection/export path and the Electron shell's recording, embedded Studio Open in Studio, edit, save and run re-export flow are verified live (the shell run used a scripted local endpoint); other Studio and shell paths have synthetic evidence.
- Baseline: `main`; the agent M1/M3 work was merged in `fdd1747` (with v0.3.0 already on `main`).
- Sizing: relative, not a promise. The program is XL.

## 1. Gates

A milestone is not "done" because its tasks are checked; it is done when its gate evidence exists.

| Gate | Milestone | Question answered                                 | Exit evidence                                                             |
| ---- | --------- | ------------------------------------------------- | ------------------------------------------------------------------------- |
| G0   | M0        | Shell and model baseline decided; latency unknown | Retrospective report; D1 and D8 resolved; missing measurements as unknown |
| G1   | M1        | Journey can operate a computer under control      | Five scripted desktop tasks pass; policy table green; kill switch proven  |
| G2   | M2        | Journey keeps up with a person                    | Latency budgets met; barge-in at every state; a voice session recorded    |
| G3   | M3        | A session becomes a polished, repeatable artifact | Export, edit, re-export; Studio embedded; old projects still open         |
| G4   | M4        | The platform claim is evidence-backed             | Matrix rows per OS or explicit unqualified cells with reasons             |
| G5   | M5        | The ecosystem exists                              | A parameterized task replays; a skill pack installs; MCP tools qualified  |
| G6   | M6        | It scales                                         | Parallel sessions, a revocable share, and a hosted-tier decision          |

Gate evidence recorded on 2026-12-24 and 2026-12-25: **G1 met** on one Windows 11 desktop (five
scripted tasks, policy table and kill switch; [agent-m1-progress.md](agent-m1-progress.md)).
**G3 CLI path and embedded Studio flow verified live** on the Windows fixture: the CLI run
recorded 5 actions and 10 frames, projected a schemaVersion 2 project, exported MP4/WebM/GIF with
a byte-identical cache-hit re-export; a live Electron shell run recorded 3 actions and 6 frames
from the control window's record toggle, opened the embedded Studio window, loaded the projected
3-step project through Open in Studio, edited it (including a 1280x720 presentation preset) and
saved it, and re-exported the projected run to a 125,913-byte H.264 MP4 at 1280x720 @ 30 fps
(280 frames, 9.33 s; scripted local endpoint). Saving wrote the edited project into the source
run and rebuilt its timeline and 6 frame times, so the export rendered the saved edits. Other
Studio/editor and shell paths have fake-desktop and synthetic-frame evidence; G2 and G4 remain
open (model grounding is not qualified; macOS and dual-display hardware are absent).

## 2. Tracks

Milestones are dependency-ordered, but five tracks run in parallel:

- **Track R (reuse):** starts before M0 and feeds every other track (A16).
- **Track A (core):** M1 -> M2 -> M3.
- **Track P (platforms):** starts when the A1/A2 adapter interfaces are stable; macOS is hardware
  bound, Linux can run in CI, Windows is qualified.
- **Track E (ecosystem):** starts after M3 (needs task authoring); A11 and A13.
- **Track S (scale):** M6, last.

### Track R - Portfolio reuse (A16)

The founder's portfolio has more than 130 GitHub repositories plus local projects. This track
inventories them and feeds usable pieces into the milestones. The M0 spike checks the shortlist
before writing any prototype.

| ID   | Task                                                            | Evidence                             | Depends    |
| ---- | --------------------------------------------------------------- | ------------------------------------ | ---------- |
| R-01 | Enumerate GitHub repositories with metadata only                | Repo inventory JSON, forks marked    | -          |
| R-02 | Collect local project roots from the user and scan them bounded | Local inventory                      | -          |
| R-03 | Inventory: language, license, size, tests, dependencies         | Inventory table                      | R-01, R-02 |
| R-04 | Relevance triage against the workstreams                        | Prioritized shortlist with reasons   | R-03       |
| R-05 | Deep read the shortlist: runs, tests, dependencies              | Per-candidate notes                  | R-04       |
| R-06 | License and provenance audit                                    | Provenance register                  | R-05       |
| R-07 | Extraction protocol: package before copy; tests required        | Documented rule                      | R-06       |
| R-08 | Integrate the first salvaged pieces where they fit              | Provenance entry and tests per piece | R-07       |
| R-09 | Record rejected candidates with reasons                         | Evidence ledger                      | R-05       |

## 3. M0 - Spike

Full plan: [agent-m0-spike-plan.md](agent-m0-spike-plan.md).

| ID    | WS  | Task                                                      | Evidence                                     | Depends   |
| ----- | --- | --------------------------------------------------------- | -------------------------------------------- | --------- |
| M0-01 | A7  | Minimal shell with a transparent overlay window           | Screenshot; overlay interaction log          | -         |
| M0-02 | A7  | Overlay capture exclusion verified on Windows             | Capture without the overlay; affinity result | M0-01     |
| M0-03 | A7  | Tauri comparison: window, capture, memory, sidecar cost   | Measurement table                            | M0-01     |
| M0-04 | A1  | Windows screen capture prototype                          | fps, capture latency, bytes/frame            | -         |
| M0-05 | A1  | Frame delta prototype: tile, hash, encode changed tiles   | Bytes per idle and busy second               | M0-04     |
| M0-06 | A1  | UI Automation probe with timeout and hang behavior        | Tree size, query time, timeout result        | -         |
| M0-07 | A2  | Input injection prototype in a disposable app             | Click/type log; user-priority check          | -         |
| M0-08 | A5  | Local model round trip over an OpenAI-compatible endpoint | TTFT, tokens/s, parsed action JSON           | M0-04     |
| M0-09 | A5  | Model shortlist scored on fixture screens                 | Grounding accuracy and speed table           | M0-08     |
| M0-10 | A4  | End-to-end latency baseline                               | Not recovered; recorded as unknown           | M0-02..09 |
| M0-11 | All | Spike report, ADR updates, M1 go/no-go                    | Retrospective merged; D1/D8 recorded         | M0-01..10 |

M0 is closed by the [retrospective](agent-m0-spike-report.md). The original measurements are not in
the repository and the M0-10 latency baseline was not recovered; those values remain unknown and no
M0 threshold is claimed as met. D1 (Electron) and D8 (no qualified local model default) are
resolved in the [master plan](agent-master-plan.md#13-decision-register).

## 4. M1 - Desktop foundation

### 4.1 Protocol (A8)

| ID    | Task                                                             | Evidence         | Depends   |
| ----- | ---------------------------------------------------------------- | ---------------- | --------- |
| M1-01 | `pointer` action schema: move, click, double-click, drag, scroll | Zod tests; docs  | -         |
| M1-02 | `keys` action schema: type text, press chord                     | Zod tests; docs  | -         |
| M1-03 | `window` action schema: focus, launch, close                     | Zod tests; docs  | -         |
| M1-04 | `waitFor` action schema: bounded screen or window condition      | Zod tests; docs  | -         |
| M1-05 | `agent.session` document schema and round trip                   | Round-trip tests | M1-01..04 |
| M1-06 | Compatibility note: project schema unchanged                     | Docs check       | M1-05     |

### 4.2 Policy and control (A3)

| ID    | Task                                                | Evidence                                        | Depends |
| ----- | --------------------------------------------------- | ----------------------------------------------- | ------- |
| M1-07 | Risk classifier with the four classes               | Table-driven tests                              | M1-01   |
| M1-08 | Policy engine: allow/confirm/deny rule data         | Every rule tested, allow and deny               | M1-07   |
| M1-09 | Confirmation payload contract and overlay rendering | Contract tests; browser test                    | M1-08   |
| M1-10 | Input arbitration and kill switch                   | Tests for hotkey, double-Esc, takeover          | M1-08   |
| M1-11 | Journal redaction and retention                     | Redaction fixtures; retention test              | M1-05   |
| M1-12 | Injection fixture suite                             | Adversarial screen content cannot change policy | M1-08   |

### 4.3 Actuation and permissions (A2)

| ID    | Task                                           | Evidence                             | Depends |
| ----- | ---------------------------------------------- | ------------------------------------ | ------- |
| M1-13 | Input adapter interface and fake adapter       | Interface tests                      | M1-01   |
| M1-14 | Windows SendInput adapter                      | Click/type/drag integration test     | M1-13   |
| M1-15 | Window adapter: list, focus, launch, wait      | Integration test in a disposable app | M1-13   |
| M1-16 | Windows permission preflight and refusal paths | Secure-desktop refusal test          | M1-14   |
| M1-17 | Browser fast-path regression                   | Existing browser suites green        | -       |

### 4.4 Perception (A1)

| ID    | Task                                                 | Evidence                         | Depends |
| ----- | ---------------------------------------------------- | -------------------------------- | ------- |
| M1-18 | Capture interface and fake frame source              | Interface tests                  | -       |
| M1-19 | Windows capture adapter                              | Real capture test; bytes/latency | M1-18   |
| M1-20 | Frame pipeline: downscale, tile, hash, delta, budget | Unit tests; budget report        | M1-18   |
| M1-21 | UI Automation reader with timeout and cache          | Hang test; tree fixture          | -       |
| M1-22 | Window, cursor, monitor and DPI metadata             | Multi-monitor test               | M1-19   |

### 4.5 Model gateway (A5)

| ID    | Task                                              | Evidence                  | Depends |
| ----- | ------------------------------------------------- | ------------------------- | ------- |
| M1-23 | Provider registry and capability descriptors      | Registry tests            | -       |
| M1-24 | Local OpenAI-compatible provider with streaming   | Stub server tests         | M1-23   |
| M1-25 | Computer-use adapter: parse, validate, one repair | Malformed output fixtures | M1-24   |
| M1-26 | Per-task routing configuration                    | Routing matrix test       | M1-23   |
| M1-27 | Usage accounting per provider                     | Token accounting test     | M1-24   |

### 4.6 Agent loop (A4)

| ID    | Task                                                  | Evidence                                            | Depends             |
| ----- | ----------------------------------------------------- | --------------------------------------------------- | ------------------- |
| M1-28 | Session state machine                                 | State transition tests                              | M1-05               |
| M1-29 | Context assembler                                     | Snapshot tests for the working set                  | M1-20, M1-21        |
| M1-30 | Validated action queue with pre-dispatch cancellation | Cancellation tests at each state                    | M1-28               |
| M1-31 | Text loop end to end against the fake desktop         | Golden journal test                                 | M1-25, M1-30, M1-37 |
| M1-32 | Speculative first action, non-consequential only      | Tests proving consequential actions never speculate | M1-31               |

### 4.7 Desktop shell and overlay (A7)

| ID    | Task                                                  | Evidence                                | Depends      |
| ----- | ----------------------------------------------------- | --------------------------------------- | ------------ |
| M1-33 | Overlay renderer: status, caption, confirmation, stop | Browser test of state transitions       | M1-09        |
| M1-34 | Typed preload IPC surface                             | Contract tests; no Node in the renderer | M1-33        |
| M1-35 | Tray, global hotkey and settings                      | Manual checklist; hotkey test           | M1-34        |
| M1-36 | Session history and journal viewer (basic)            | Browser test                            | M1-11, M1-34 |

### 4.8 Test infrastructure (A14)

| ID    | Task                                                                             | Evidence                          | Depends      |
| ----- | -------------------------------------------------------------------------------- | --------------------------------- | ------------ |
| M1-37 | Fake desktop harness: window tree, AX provider, frame source, recording actuator | Harness self-tests                | M1-13, M1-18 |
| M1-38 | Golden journal tests                                                             | Deterministic runs twice          | M1-37        |
| M1-39 | Latency benchmark script                                                         | Committed report                  | M0-10        |
| M1-40 | Five scripted desktop tasks                                                      | Pass/fail table                   | M1-31        |
| M1-41 | Policy and injection end to end                                                  | Fixture app with adversarial text | M1-12        |

### 4.9 Documents and checkpoint

| ID    | Task                                                    | Evidence                 | Depends |
| ----- | ------------------------------------------------------- | ------------------------ | ------- |
| M1-42 | `journey agent` CLI command and usage docs              | CLI tests; docs check    | M1-31   |
| M1-43 | ADR: OS automation, revising the architecture invariant | Accepted decision record | M1-01   |
| M1-44 | ADR: second capture method                              | Accepted decision record | M1-19   |
| M1-45 | M1 checkpoint record with evidence                      | Checkpoint doc           | All M1  |

## 5. M2 - Real-time and voice

| ID    | WS  | Task                                                | Evidence                         | Depends      |
| ----- | --- | --------------------------------------------------- | -------------------------------- | ------------ |
| M2-01 | A4  | Streaming frame consumer with an adaptive budget    | Bytes/s and dropped-frame report | M1-20        |
| M2-02 | A4  | Event-driven context: AX events plus frame deltas   | Snapshot tests                   | M1-29        |
| M2-03 | A4  | Speculative pipeline with the consequential guard   | Interleaving tests               | M1-32        |
| M2-04 | A4  | Barge-in cancels speech and un-dispatched actions   | Tests at every state             | M1-28        |
| M2-05 | A6  | Microphone capture and VAD adapter                  | Fixture tests                    | -            |
| M2-06 | A6  | STT provider adapter with partial transcripts       | Stub and real provider tests     | M2-05        |
| M2-07 | A6  | TTS provider adapter with cancellation              | Cancellation tests               | M2-06        |
| M2-08 | A6  | Push-to-talk hotkey and text/voice switching        | Manual checklist                 | M2-05        |
| M2-09 | A7  | Voice overlay states: listening, thinking, speaking | Browser test                     | M2-04, M2-07 |
| M2-10 | A4  | Latency budgets and benchmark report                | Committed report                 | M2-01..04    |
| M2-11 | A14 | Interruption matrix tests                           | Every state covered              | M2-04        |
| M2-12 | A3  | Audio retention tests: nothing stored by default    | Filesystem assertion             | M2-05        |
| M2-13 | A14 | macOS and Linux voice stubs (compile-only until M4) | CI green                         | M2-07        |

## 6. M3 - One application

| ID    | WS  | Task                                                          | Evidence                              | Depends |
| ----- | --- | ------------------------------------------------------------- | ------------------------------------- | ------- |
| M3-01 | A9  | Journal-to-project projection                                 | Project validates from a real journal | M1-05   |
| M3-02 | A9  | Desktop frames into the project recording source              | Frames and timeline reconcile         | M3-01   |
| M3-03 | A9  | Studio embedded in the desktop shell                          | Browser test                          | M1-34   |
| M3-04 | A9  | Session browser and "open in Studio"                          | Browser test                          | M3-03   |
| M3-05 | A3  | Redaction report in the session view                          | Fixture journal                       | M1-11   |
| M3-06 | A8  | `schemaVersion` 2 decision, ADR and migration note            | Accepted decision record              | M3-01   |
| M3-07 | A8  | Desktop actions in the project schema and old-reader behavior | Round-trip and migration tests        | M3-06   |
| M3-08 | A9  | Export MP4, WebM and GIF from a desktop session               | ffprobe on each format                | M3-02   |
| M3-09 | A9  | Re-export without re-recording                                | Cache hit report                      | M3-08   |
| M3-10 | A9  | Old projects still open                                       | Regression suite                      | M3-07   |

## 7. M4 - All operating systems

Track P; can start after M1 and runs alongside M2/M3. macOS rows are blocked until hardware exists.

| ID    | WS  | Task                                                               | Evidence              | Depends      |
| ----- | --- | ------------------------------------------------------------------ | --------------------- | ------------ |
| M4-01 | A14 | Platform capability audit: nothing OS-specific above adapters      | Code review checklist | M1-14, M1-19 |
| M4-02 | A1  | macOS capture adapter (ScreenCaptureKit)                           | Real capture test     | M4-01        |
| M4-03 | A2  | macOS input adapter (CGEvent)                                      | Click/type test       | M4-01        |
| M4-04 | A1  | macOS AX reader                                                    | Tree fixture          | M4-01        |
| M4-05 | A2  | macOS TCC permission flow                                          | Manual checklist      | M4-02..04    |
| M4-06 | A7  | macOS overlay capture exclusion                                    | Capture test          | M4-02        |
| M4-07 | A14 | macOS packaging, signing and notarization                          | Installed build       | M4-05        |
| M4-08 | A1  | Linux X11 capture adapter                                          | Real capture test     | M4-01        |
| M4-09 | A2  | Linux X11 input (XTest)                                            | Click/type test       | M4-01        |
| M4-10 | A1  | Linux AT-SPI2 reader                                               | Tree fixture          | M4-01        |
| M4-11 | A14 | Linux CI desktop harness (Xvfb)                                    | CI job green          | M4-08, M4-09 |
| M4-12 | A14 | Wayland research and documented limits                             | Limits doc            | M4-08        |
| M4-13 | A14 | Platform matrix rows with evidence and explained unqualified cells | Matrix doc            | M4-01..12    |
| M4-14 | A14 | Per-OS latency benchmark                                           | Reports per OS        | M4-13        |

## 8. M5 - Automations and ecosystem

| ID    | WS  | Task                                                | Evidence                             | Depends |
| ----- | --- | --------------------------------------------------- | ------------------------------------ | ------- |
| M5-01 | A8  | `agent.task` schema with typed parameters           | Round-trip tests                     | M3-01   |
| M5-02 | A10 | Task recorder: journal to parameterized task        | Record and edit a task               | M5-01   |
| M5-03 | A10 | Replay with assertions and stop on mismatch         | Broken precondition stops the run    | M5-02   |
| M5-04 | A10 | Scheduler and triggers: cron, hotkey, file, CLI     | Test clock; trigger tests            | M5-03   |
| M5-05 | A10 | Run history with a journal per run                  | UI and filesystem test               | M5-04   |
| M5-06 | A11 | Skill pack manifest and installer with trust prompt | Install/uninstall/update round trip  | M5-02   |
| M5-07 | A11 | Plugin host process with capability tokens          | Undeclared capability refused        | M5-06   |
| M5-08 | A11 | Sample pack and documentation                       | Docs check                           | M5-07   |
| M5-09 | A13 | MCP session tools: start, observe, propose, stop    | MCP client tests                     | M5-03   |
| M5-10 | A13 | SDK surface and one example                         | Typecheck and example run            | M5-03   |
| M5-11 | A13 | CI mode: JSON output and exit codes                 | Snapshot tests                       | M5-10   |
| M5-12 | A13 | GitHub Action                                       | Blocked until Actions runs; recorded | M5-11   |

## 9. M6 - Scale

| ID    | WS  | Task                                               | Evidence                     | Depends |
| ----- | --- | -------------------------------------------------- | ---------------------------- | ------- |
| M6-01 | A12 | Multi-session manager with isolation               | Two sessions at once         | M3-03   |
| M6-02 | A12 | Session dashboard                                  | Browser test                 | M6-01   |
| M6-03 | A12 | Share protocol: auth, expiry, revocation           | Expiry and revoke tests      | M6-01   |
| M6-04 | A12 | Remote viewer of the journal stream                | Loopback and LAN test        | M6-03   |
| M6-05 | A12 | Remote suggestion only; local confirmation         | A remote cannot self-approve | M6-04   |
| M6-06 | A15 | Hosted gateway design and funding decision         | Decision record              | M6-05   |
| M6-07 | A15 | Accounts, usage and billing plan, only if approved | Separate plan                | M6-06   |
| M6-08 | A15 | Security review of the hosted tier                 | Review record                | M6-07   |

## 10. Dependency notes

- Track R feeds M0 and M1: the spike checks the reuse shortlist before writing a prototype, and
  every salvaged piece is reviewed like new code.
- Protocol tasks come first in every milestone that changes the action set: policy and loop tests
  are written against the schema.
- The fake desktop (M1-37) is deliberately early: the loop, policy and protocol can then be tested
  without a real OS, and the real adapters stay thin.
- Track P (M4) can proceed in parallel after M1, but macOS rows require hardware that does not
  exist yet. The matrix records "unqualified, no hardware" rather than skipping the row.
- M5 needs M3 because task authoring uses the session-to-project projection.
- M6 is last and partially gated on a funding decision (D9).

## 11. Evidence ledger

Every milestone checkpoint records, in one place: the commands run, the reports produced, the
matrix cells qualified, and the tasks that failed or were skipped with the reason. A task is never
marked done from code alone; it needs its evidence row.

### Current evidence (2026-12-24)

- **M1:** [agent-m1-progress.md](agent-m1-progress.md) records the environment, commands and
  pass/fail table for the five scripted desktop tasks, confirmation allow/deny, and stop controls
  (13/13 live checks; report under `artifacts/agent-m1/`). [capture-hardening.md](capture-hardening.md)
  and ADR 0008 record the live single-display `ddagrab` and GDI overlay-exclusion, geometry, marker
  and pointer results.
- **M3:** [ADR 0009](../decisions/0009-desktop-project-schema.md) records schemaVersion 2,
  projection and migration. A live Windows fixture smoke test recorded 5 actions and 10 frames,
  projected a 5-step v2 project and exported MP4/WebM/GIF with a byte-identical cache-hit re-export
  (`artifacts/m3/live-smoke/evidence.json`). `scripts/build-m3-evidence.mjs` covers Studio and the
  shell-facing paths with the fake desktop and synthetic frames. `scripts/qualify-m3-shell.mjs`
  records a live shell session (3 actions, 6 frames), opens the embedded Studio window, loads
  the projected project through Open in Studio, edits it (name, scene, hold 1234 ms, 1280x720
  preset) and saves it into the source run, and re-exports the projected run to a 125,913-byte
  H.264 MP4 at 1280x720 @ 30 fps (280 frames, 9.33 s; `artifacts/m3/shell-live/evidence.json`);
  its proposals come from a loopback scripted stub, not a real model.
- **Grounding:** [grounding-qualification.md](grounding-qualification.md) records Holo1.5-7B and
  UI-TARS-1.5-7B production-prompt and five-task results. Both are not qualified; no task action
  was dispatched and no policy bypass occurred.

## 12. Issue mapping

Each task row becomes one GitHub issue in its milestone, with the ID in the title
(`[M1-14] Windows SendInput adapter`). A task blocked by an environment (macOS hardware, Actions)
carries that block in the issue, not in a comment later.

## 13. What this roadmap does not contain

- Line-level TDD plans for M1 and later. They are written per slice at their gate, after the spike
  resolves the shell and the model, following the same format as the M0 plan.
- Estimates in calendar time. Sizes are in the master plan.
- Any commitment to a hosted tier. That is D9 and a separate decision.
