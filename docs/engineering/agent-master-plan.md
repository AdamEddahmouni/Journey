# Journey desktop agent master plan

A planning document for the largest change Journey has made: from a demonstration engine for web
applications to an open, local-first desktop agent that can operate any application by voice or
text - and still turn the result into an editable demonstration or a repeatable automation.

This is not a release announcement. Nothing here is scheduled or promised until the corresponding
slice is implemented and qualified. No dates are given.

- Status: active, 2026-12-25; scoping decisions resolved 2026-12-22 (section 13).
- Baseline: `main`; v0.3.0 is merged, and the agent M1/M3 work was merged in `fdd1747`. M1
  is qualified on one Windows 11 desktop, and M3 has live CLI and Electron shell evidence (recording,
  embedded Studio Open in Studio, edit/save and run re-export) plus synthetic evidence for the
  remaining Studio paths; see [agent-m1-progress.md](agent-m1-progress.md).
- Evidence base: the architecture overview, the roadmap, the MVP specification, the v0.2.0
  registers, the existing platform qualification records and the public documentation of OpenAI's
  Skydive (December 2026). No new research was started for this plan; model and library choices are
  verified when a slice begins, not asserted here.

## 1. Product definition

Journey today produces cinematic, repeatable demonstrations of web applications. This program
keeps that and adds the layer around it: a desktop agent that sees the screen, hears or reads a
request, acts in any application, and leaves behind an artifact.

The same session serves three jobs:

1. **Live co-pilot** - "do it with me". Speak or type, watch the work happen, interrupt and steer.
   This is the Skydive-parity core.
2. **Demonstration studio** - "make it presentable". The existing Journey pipeline edits and exports
   the session as a polished video.
3. **Automation engine** - "do it again". The session is saved as a parameterized task that can be
   replayed, scheduled or triggered.

The thesis is not "Skydive but free". It is: **the open-source agent that shows its work.** OpenAI
optimizes for speed of computer use; Journey optimizes for work that can be watched, edited,
audited, repeated and shared - on the user's own machine, with the user's own model.

"Journey agent" is a working label. No product name is decided here.

### 1.1 How this fits the existing direction

The program changes the release line, not the foundation:

- **MVP specification.** It stays the contract for the demonstration pipeline. The agent is a
  post-MVP expansion: it adds a surface and a loop, and it does not rewrite the browser path.
- **Roadmap.** The v0.4+ line becomes this program (decision D6); the roadmap page now carries the
  proposed release mapping, and the v0.3 line keeps its own release train.
- **v0.3.0 release candidate.** It lands on its own branch first. The agent does not compete with
  it for branches or acceptance gates.
- **Decision records.** ADR 0001 still governs the stack. ADR 0002 is extended by 0008 for desktop
  capture. ADR 0007 revises the OS-automation invariant. The v0.3 line's records (motion
  keyframes, keyboard actions, multi-clip) feed A4 and A9 once they land.
- **Compatibility.** `schemaVersion` 1 stays valid for projects; agent documents are separate
  ([compatibility and migration](../product/compatibility.md)).
- **Product direction.** Journey is still a presentation engine. The agent is a new front end, and
  the demonstration pipeline stays the differentiator.

## 2. Principles and constraints

1. **The protocol is the compatibility boundary.** Desktop actions are typed protocol actions,
   never raw model output. Every new action or field starts in `packages/protocol` with schema
   validation, tests, a `schemaVersion` decision and a migration note.
2. **The engine stays one package.** New capability enters `packages/core` as modules before any new
   package is considered (ADR 0001). The desktop app is a shell over the engine, not a second
   engine.
3. **AI proposes; the Actor validates and executes.** No workstream may give a model direct OS
   access. The model returns a proposal; the protocol validator and the policy engine decide.
4. **Local-first.** No telemetry, no cloud rendering, no upload to Journey's authors. Hosted model
   tiers are optional, explicit and user-chosen.
5. **Untrusted content is data.** Screen content, application text, documents and model output are
   never instructions. They never reach a shell, JavaScript or a filesystem path.
6. **The user always outranks the agent.** Real mouse and keyboard input preempt synthetic input,
   and a stop control is always available.
7. **Evidence over audit.** Each workstream names the command and the artifact that proves it, and
   negative results are recorded rather than deleted.
8. **Small reviewable slices.** One workstream, one branch, one pull request, one checkpoint.
9. **The browser path stays first-class.** Playwright with DOM and accessibility data remains a
   precise fast path for web targets; pixels are the general fallback, not the replacement.
10. **The closed protocol is revised deliberately.** Invariant 1 in the architecture overview ("no
    OS automation") changes only through an accepted decision record, and OS automation exists only
    inside the agent action set with centralized validation and policy.
11. **Reuse before rewrite, with provenance.** Existing work in the founder's portfolio (over 130
    GitHub repositories and local projects) is inventoried before new infrastructure is written.
    Reused code keeps its license and a provenance record, is reviewed like any other
    contribution, and never carries secrets.

## 3. Baseline and gap

| Subsystem   | Baseline (v0.2.0/v0.3.0)                     | Target                                                            |
| ----------- | -------------------------------------------- | ----------------------------------------------------------------- |
| Perception  | Chromium DOM, accessibility data, screencast | Desktop frames, UI Automation trees, windows, cursor, mic         |
| Actuation   | Nine closed browser actions in Chromium      | OS pointer and keyboard, window and app control, browser retained |
| Interaction | Batch plan, record, export                   | Continuous session with streaming, steering and interruption      |
| Input       | Text (CLI, Studio, MCP)                      | Voice and text, switchable mid-session                            |
| Feedback    | Video overlays after the fact                | Live on-screen overlay: captions, annotations, confirmations      |
| Output      | MP4, WebM, GIF, project, run manifest        | Live actions plus journal, demo project, automation task          |
| Safety      | Origin containment, consequential blocking   | OS-wide risk policy, confirmations, kill switch, audit journal    |
| Platforms   | Windows 11, WSL2, Chromium                   | Windows, macOS and Linux desktops with recorded evidence          |
| Cost        | Free and local                               | Free and local core; optional hosted and paid model tiers         |

What carries over unchanged: the protocol's validation discipline, the safety policy pattern,
origin containment for browser steps, capture/motion/compositor/export, replay, Studio editing,
session storage, and the evidence-first qualification method.

What is genuinely new: desktop perception, desktop actuation, OS permission handling, the
real-time loop, voice, the model gateway, the overlay shell, and the three-platform matrix.

## 4. Architecture

```
 voice / text ──▶ agent loop ──▶ model gateway ──▶ validator ──▶ policy ──▶ actuator
                     ▲               │                │            │          │
                     │          local / remote        │            │      window focus
                context assembler   / hosted /   protocol schema  risk class  mouse/keys
                     ▲           paid tiers       (closed set)   confirm/deny app launch
                     │
   perception: screen frames · accessibility tree · windows · cursor · mic
                     │
             session journal ──▶ Journey project ──▶ Studio edit ──▶ MP4 / WebM / GIF
                     │
             task / automation / skill pack / audit log
```

The **session journal** is the unifying artifact: an append-only, redacted record of observations
and actions. Replay, demonstration export, automation and audit are four projections of the same
journal. Nothing else needs to be the source of truth.

### 4.1 Module layout

Following the existing package structure rather than inventing a parallel one:

- `packages/core/src/desktop/perception` - screen capture, frame pipeline, accessibility trees,
  window and cursor metadata, microphone input.
- `packages/core/src/desktop/actuation` - pointer, keyboard, window and application adapters, one
  per platform behind a shared interface.
- `packages/core/src/desktop/policy` - risk classification, allow/confirm/deny rules, audit
  redaction. It extends the existing `safety` concepts rather than duplicating them.
- `packages/core/src/agent` - session state machine, context assembly, the loop, task memory.
- `packages/core/src/gateway` - provider registry, routing, capability probes, structured output,
  fallback and cost accounting.
- `packages/core/src/voice` - voice activity detection, speech-to-text and text-to-speech adapters.
- `packages/protocol/src/agent` - the session journal and task documents, plus the desktop action
  kinds and risk annotations.
- `apps/desktop` - the Electron desktop shell (D1; [ADR 0010](../decisions/0010-electron-desktop-shell.md)):
  main process (engine, OS access), preload with a narrow typed IPC surface, overlay renderer and
  control panel.
- `apps/cli` - a `journey agent` command that runs the same engine headlessly.
- Reused: `actor` (browser), `motion`, `capture`, `replay`, `director`, `explorer`, `validation`,
  `session`, `apps/studio`.

### 4.2 Design invariants

1. Every synthetic action passes through the protocol validator and the policy engine. There is no
   path from model output to an OS call.
2. The overlay is excluded from capture (Windows `WDA_EXCLUDEFROMCAPTURE`, macOS sharing type
   `none`, Linux documented when qualified), so the agent never sees its own UI as state.
3. Frames and microphone audio are ephemeral by default: an in-memory ring buffer, discarded when
   the session ends unless the user explicitly records.
4. The journal is append-only, redacted at write time, and never leaves the machine unless the
   user exports it.
5. Synthetic input is cancelled the moment real input arrives, and pending actions are dropped
   before dispatch, not after.

## 5. Workstreams

Each workstream lists its goal, the existing foundation, the design, the protocol impact, the
qualification, dependencies and a relative size (S: days, M: 1-2 weeks, L: 2-4 weeks, XL: a quarter
or more of focused work - relative, not a promise).

### A1 - Desktop perception

**Goal.** See the whole desktop well enough to act, without drowning the model in pixels.

**Foundation.** `capture` already has a frame pipeline, frame arithmetic and a disk budget; the
explorer already consumes accessibility data from the DOM.

**Design.**

- Per-OS screen capture behind one interface: Windows Graphics Capture with DXGI Desktop
  Duplication fallback, macOS ScreenCaptureKit, Linux PipeWire (Wayland) or XShm (X11).
- A frame pipeline that downscales, tiles and hashes; only changed tiles are encoded and sent.
  An adaptive frame rate (target 2-10 fps) driven by a byte budget per second.
- Accessibility trees queried out of process with hard timeouts and cached by subtree: UI
  Automation (Windows), AX (macOS), AT-SPI2 (Linux). A hung tree degrades to pixels; it never
  blocks the loop.
- Window inventory, active window, cursor position, monitor geometry and DPI scale recorded with
  every frame.
- Microphone capture as a separate bounded stream (WASAPI, CoreAudio, PulseAudio).

**Protocol impact.** None; perception is not part of the project schema. Session documents record
what was observed only as redacted summaries.

**Qualification.** A synthetic frame source plus a real desktop capture test on every qualified
OS; measured frame bytes per second and capture-to-consumer latency on a real desktop.

**Dependencies.** None. Feeds every other workstream.

**Size.** L.

### A2 - Desktop actuation and permissions

**Goal.** Move a real mouse and type real keys in any application, with the platform asking the
user's permission exactly once and honestly.

**Foundation.** The browser Actor already executes a closed action set and reports an interaction
timeline.

**Design.**

- Input adapter: pointer move/click/drag/scroll, text entry and key chords. Windows `SendInput`,
  macOS `CGEvent`, Linux XTest (X11) and `uinput` (Wayland, with the documented limits).
- Window and app adapter: list, focus, launch, wait for a window. No process injection, no
  privileged helpers.
- Permission flow: macOS TCC prompts (screen recording, accessibility, microphone) with an
  explainer and a re-check; Windows UAC is never bypassed - actions on the secure desktop are
  refused; Linux portals where required.
- The browser fast path stays: a browser target uses the existing Playwright Actor for DOM-precise
  actions, and falls back to pixels only when the element is not exposed.
- DPI and multi-monitor coordinate normalization lives in one place.

**Protocol impact.** New action kinds land in A8, not here; this workstream implements the
adapters behind that interface.

**Qualification.** A per-OS scripted test that clicks, types and drags in a disposable app;
permission-denied and secure-desktop tests; a browser regression proving the Playwright path is
unchanged.

**Dependencies.** A1 for coordinates and window context.

**Size.** L.

### A3 - Safety policy and control

**Goal.** Make OS-level action as defensible as origin containment is for the browser.

**Foundation.** `safety` already classifies consequential actions, enforces origins and blocks by
default; the Actor validates before acting.

**Design.**

- An action risk model with four classes: observe, navigate, reversible, consequential.
  Consequential covers sending, submitting, purchasing, deleting, changing permissions or
  accounts, touching credentials and executing code.
- Policy rules are data, not code: per app, per risk class, per origin (browser), with spend and
  time limits. A default table ships; users can tighten it, and the "never unattended" set cannot
  be loosened to silent execution.
- Confirmation UI on the overlay: the exact action, the target app and window, the text to be sent,
  and a countdown. Deny is the default.
- Kill switch: global hotkey, double Escape, the overlay stop button, and mouse takeover.
- Real input arbitration: synthetic input is paused while the user is using the machine.
- Audit journal with redaction (password fields masked, configurable app denylist) and a
  configurable retention window, off by default beyond the session.
- Prompt-injection posture: on-screen text is delimited as data, the action set stays closed, and
  exfiltration-capable actions (network sends, messages) are consequential by definition.

**Protocol impact.** Risk annotations are computed by the policy, never supplied by the model.

**Qualification.** A policy table test suite (every rule, allow and deny), injection fixtures (an
app that displays adversarial instructions), kill-switch tests, confirmation flow tests, and a
redaction test.

**Dependencies.** A2.

**Size.** L.

### A4 - Real-time agent loop

**Goal.** Keep up with a person: observe continuously, act early, stop instantly.

**Foundation.** The replay orchestrator already sequences steps; the director's planner is batch
oriented.

**Design.**

- A session state machine: idle, listening, planning, acting, waiting-for-user, paused, stopped.
- A context assembler that keeps the working set small: current frame delta, focused window tree
  excerpt, task summary, recent actions and their results.
- Speculative execution: propose the first action while the request is still being spoken, but
  never dispatch a speculative action that is consequential.
- A validated action queue with pre-dispatch cancellation and coalescing of pointer moves.
- Barge-in: new voice or text input cancels speech output and un-dispatched actions.
- Latency budgets as measured targets, recorded by a benchmark: time to first action, actions per
  second, end-to-end task time.

**Protocol impact.** None; the loop consumes and produces the A8 action set.

**Qualification.** Loop tests against the fake desktop (below), latency benchmark on real hardware,
and interruption tests at every state.

**Dependencies.** A1, A2, A3, A5.

**Size.** L.

### A5 - Model gateway and routing

**Goal.** Work with every sensible source of intelligence without hard-coding one.

**Foundation.** `requestAiCompletion` already talks to a user-configured OpenAI-compatible
endpoint with timeout, token cap, redaction, grounding and one repair.

**Design.**

- A provider registry with capability descriptors: vision, streaming, audio-in, audio-out,
  structured output, context size, image limits.
- Four provider families behind one interface: local runtimes (llama.cpp server, vLLM, Ollama),
  user-configured OpenAI-compatible endpoints, an optional Journey-hosted free tier, and optional
  paid tiers. The last two are future services, not this repository's default.
- Per-task routing: grounding (where is the element), planning (what to do next), speech-to-text,
  text-to-speech, summarization. Each task can route to a different provider with fallbacks.
- A computer-use adapter contract: input is task, frame(s), accessibility excerpt and history;
  output is proposed actions in the protocol shape, parsed and validated with at most one repair.
- Privacy zones: what may leave the machine per provider (frames never by default to a hosted
  provider unless the user allows it), and a per-provider record in the session.
- Cost accounting per provider from token counts, shown in the session summary.

**Protocol impact.** None; proposals are validated against the protocol.

**Qualification.** Stub providers for every capability combination, a routing matrix test, and real
qualification of at least one local and one remote model when hardware allows. Negative results
are recorded.

**Dependencies.** None for the interface; A4 consumes it.

**Size.** M.

### A6 - Voice interface

**Goal.** Talk to Journey naturally, and be able to interrupt it.

**Foundation.** None in the engine; `requestAiCompletion` is text only.

**Design.**

- Microphone stream -> voice activity detection -> streaming speech-to-text -> transcript chunks
  into the loop, with partial transcripts shown in the overlay.
- Text-to-speech for short responses, cancellable at any point (barge-in).
- Push-to-talk by default with an optional wake word; text and voice switchable mid-session.
- STT and TTS go through the A5 gateway, so local and remote options both work.
- Audio is never retained by default; a recording opt-in goes through the existing capture path.

**Protocol impact.** None; voice produces the same text requests.

**Qualification.** VAD and chunking unit tests with recorded fixtures, barge-in tests, and a real
microphone session on each qualified OS.

**Dependencies.** A4, A5.

**Size.** M.

### A7 - Desktop shell and overlay

**Goal.** A real desktop application that stays out of the way and shows what is happening.

**Foundation.** Studio is a React/Vite UI; the engine is TypeScript; the CLI is Commander.

**Design.**

- Electron shell: the main process owns the engine, OS adapters, policy and gateway; the renderer
  is the overlay and control panel; a narrow typed preload IPC surface with no Node access in the
  renderer.
- Overlay window: transparent, always on top, click-through except for interactive regions,
  excluded from capture (invariant 2), with captions, action status, annotations (highlight,
  arrow, circle, text), confirmation prompts and a stop button.
- Tray icon, global hotkeys, settings (model routing, policy, voice, privacy), session history.
- Native modules are the risk: each OS needs prebuilt binaries for capture and input, or a small
  privileged helper that speaks a typed local protocol. The spike decides.

**Protocol impact.** None.

**Qualification.** A manual checklist per OS plus an automated smoke test that launches the app,
runs a scripted session against the fake desktop and asserts the overlay state transitions.

**Dependencies.** A1, A2 for anything real; can be developed against the fake desktop first.

**Size.** L.

### A8 - Protocol: agent actions and documents

**Goal.** Keep the compatibility boundary meaningful while the action space grows from a browser to
a computer.

**Foundation.** `packages/protocol` is the closed nine-action set with Zod validation, versioning
and a documented project format.

**Design.**

- New action kinds, all validated and bounded:
  | Kind      | Shape                                                                                  |
  | --------- | -------------------------------------------------------------------------------------- |
  | `pointer` | move, click, double-click, drag, scroll; normalized point plus optional element target |
  | `keys`    | type text, press a chord                                                               |
  | `window`  | focus, launch, close; application identity, never a raw path                           |
  | `waitFor` | a bounded screen or window condition                                                   |
- Two new document types with their own versions: `agent.session` (the journal) and `agent.task`
  (a parameterized automation). They are not Journey projects.
- The Journey project schema stays at `schemaVersion` 1 while only browser steps exist. Desktop
  actions enter projects at A9 with an explicit `schemaVersion` 2 decision, a migration note and
  documented old-reader behavior.
- Risk annotations are part of the session record, not of the model's output.

**Protocol impact.** This workstream is the protocol impact.

**Qualification.** Round-trip tests, fuzz tests for malformed actions, old-project compatibility
tests and a migration test.

**Dependencies.** A3 for risk semantics.

**Size.** M.

### A9 - Studio convergence and session-to-demo export

**Goal.** One application, and any session can become a polished demonstration.

**Foundation.** Studio edits browser step projects with timeline, keyframes and presentation
elements; replay composes stored frames; capture exports MP4/WebM/GIF.

**Design.**

- Project a session journal into a Journey project: actions become steps, captured frames become
  the recording source, and waiting time is trimmed by the same duration model.
- Export from the desktop app: the Studio UI runs inside the Electron shell against the same
  loopback API (or an in-process equivalent), so editing is identical.
- Keep raw capture and motion metadata separate so re-export with another theme, pace or size
  stays possible (existing invariant).
- Session browser: history, journal viewer, redaction report, one-click "open in Studio".

**Protocol impact.** The `schemaVersion` 2 decision (A8).

**Qualification.** Export a recorded desktop session end to end; compare the project against the
journal; re-export without re-recording; old projects still open.

**Dependencies.** A4, A8, A7.

**Size.** L.

### A10 - Automations, tasks and scheduling

**Goal.** Turn "it did it" into "it does it again".

**Foundation.** Projects are already replayable documents; the CLI has machine-readable output.

**Design.**

- `agent.task`: a journal generalized into parameters (typed inputs with defaults), preconditions
  and assertions (expected window, expected text).
- Replay with verification: each assertion checked before the next action; stop on mismatch.
- Triggers: manual, hotkey, schedule (cron), file watcher, CI command and MCP tool.
- Run history with success, failure reason and a journal per run.

**Protocol impact.** The `agent.task` document (A8).

**Qualification.** A task recorded once and replayed three times with changed parameters; a
deliberately broken precondition stops the run; the scheduler runs in a test clock.

**Dependencies.** A9 for authoring, A3 for policy at replay time.

**Size.** M.

### A11 - Skill packs and plugin API

**Goal.** Let the community extend behavior without forking the engine.

**Foundation.** The MCP adapter and the repository skill format are the existing extension
patterns.

**Design.**

- Declarative skill packs: a manifest, recipes (tasks), prompts, policy fragments and assets,
  signed or content-addressed, installed from a file or a URL with an explicit trust prompt.
- A code plugin API for tools the model may call (typed schema, permissioned capability tokens),
  running in a child process with a documented capability list - never in the engine process.
- A pack registry format without a central server: a static index file anyone can host.
- Skills are untrusted: installing one is a consequential action, and a pack can never widen the
  policy beyond what the user confirms.

**Protocol impact.** None; skill packs are their own manifest format.

**Qualification.** A sample pack, a plugin that requests an undeclared capability and is refused,
and an install/uninstall/update round trip.

**Dependencies.** A10, A3.

**Size.** M.

### A12 - Multi-agent and shared sessions

**Goal.** Several sessions, and eventually several people, without losing control.

**Foundation.** Studio already has jobs; the engine is process-local.

**Design.**

- Local multi-session: parallel sessions in separate windows with per-session policy and model
  routing, and a session dashboard.
- Remote viewing/steering as an explicit, authenticated, revocable share: the journal is streamed,
  the remote can suggest, only the local user can confirm consequential actions by default.
- No always-on server; sharing is per session.

**Protocol impact.** None beyond the session document.

**Qualification.** Two concurrent sessions against the fake desktop; a share that expires and is
revoked; a remote suggestion that cannot self-approve.

**Dependencies.** A9.

**Size.** L.

### A13 - Agent-native integrations

**Goal.** Journey as a tool other agents and pipelines can use.

**Foundation.** `journey mcp` exposes four bounded tools; the roadmap already tracks SDK, CI mode
and a GitHub Action.

**Design.**

- Expand the MCP server with agent session tools (start, observe, propose, stop) that keep the
  policy in the engine.
- SDK: the documented engine surface with typed options and one example, without a new package
  until the API is stable.
- CI mode: `--json` output, an exit-code contract and non-interactive defaults.
- A GitHub Action that runs a task on a runner with an Xvfb desktop when the account's Actions
  work.

**Protocol impact.** None; interfaces are contracts documented in `docs/usage/`.

**Qualification.** MCP client tests for each tool, CLI JSON snapshots, and the Action only when
Actions is available.

**Dependencies.** A10 for meaningful task tools.

**Size.** M.

### A14 - Platform qualification and test infrastructure

**Goal.** Three operating systems with evidence, not intentions.

**Foundation.** Windows 11 and WSL2 are qualified; macOS has no hardware; the browser suites are
serialized for resource reasons.

**Design.**

- A **fake desktop** fixture for deterministic tests: a scripted window tree with an accessibility
  provider, a synthetic frame source and a recording actuator. The loop, policy and protocol run
  headless against it, and golden journals assert the exact action sequence.
- A real-application matrix per OS: Notepad, Calculator, Explorer, Settings, Chrome, a code
  editor and a docs app on Windows; the macOS equivalents; a small X11 app set on Linux.
- Platform tiers with explicit evidence: Windows Tier 1 (qualifiable now), macOS Tier 2
  (hardware bound; TCC; notarized helper), Linux Tier 3 (X11 in CI; Wayland limits documented).
- Permission, secure-desktop, multi-monitor and DPI test scripts.
- The latency and task-success benchmarks run on each tier.

**Protocol impact.** None.

**Qualification.** The matrix itself, with commands and artifacts per cell. Nothing is promoted
until it passes.

**Dependencies.** A1, A2, A7.

**Size.** L across environments.

### A16 - Portfolio reuse

**Goal.** Find and salvage what already exists across the founder's repositories and local
projects before building the same thing again.

**Foundation.** More than 130 GitHub repositories plus local projects exist under the founder's
account. Their contents are not inventoried in this plan; this workstream is how they enter it.
Reuse is also a Journey principle: ADR 0001 keeps the engine in one package rather than adding
new ones.

**Design.**

- **Enumerate.** `gh repo list` for metadata only (name, description, language, fork, last
  update), plus local project roots named by the user, scanned with a bounded depth. Nothing is
  uploaded, and repository content stays on the machine.
- **Inventory.** For each candidate: language, license, size, last commit, tests, dependency list,
  and whether it is a fork (forked code is upstream code until proven otherwise).
- **Triage against the workstreams.** Priority matches: overlay UI, screen capture, input
  injection, accessibility, voice, model clients and gateways, MCP servers, policy engines,
  Electron packaging, React components, test harnesses, prompts and skills.
- **Deep read the shortlist.** Does it run, is it tested, what does it depend on, what is the
  actual quality? A good README is not evidence.
- **License and provenance audit.** Only code the founder can relicense enters Journey
  (Apache-2.0). Vendored third-party code keeps its own license and attribution. Each reused piece
  records source repository, commit, license and where it landed.
- **Extraction protocol.** Prefer depending on a published package or a workspace package over
  copy-paste. Vendored code arrives with its tests (or new ones) and a review of its dependencies.
- **Never reuse** secrets, credentials, generated binaries, or code whose license is unclear.
- Rejected candidates are recorded with the reason, not silently dropped.

**Protocol impact.** None.

**Qualification.** Every salvaged piece has a provenance entry and passing tests; the inventory
and the shortlist are committed as evidence.

**Dependencies.** None. It starts before the M0 spike so prototypes can reuse existing overlay,
capture or model-client code instead of rewriting it.

**Size.** M to start, then ongoing as new repositories are checked.

### A15 - Hosted service and paid tiers (future, gated)

**Goal.** If and when the project wants to fund itself: an optional hosted model tier.

**Foundation.** None. This is the only workstream that contradicts "no cloud infrastructure" by
default, so it is gated behind an explicit founder decision and a separate plan.

**Design sketch.** A metered gateway for users without a local model, with accounts, usage limits
and a paid tier; the client stays fully functional with any other provider. No telemetry from
local sessions, no upload without the same per-provider privacy record.

**Protocol impact.** None.

**Qualification.** Out of scope until decided.

**Dependencies.** A5, plus a funding and operations decision.

**Size.** L.

## 6. Milestones

Milestones are named, not versioned. With D6 resolved (the agent program is the main line), these
milestones define the post-v0.3 release direction; the [roadmap page](../product/roadmap.md)
describes this direction.

| Milestone                    | Contents                                                                                                         | Exit criteria                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| M0 Spike                     | Closed retrospective: shell choice, Windows capture, input injection, overlay, local-model grounding evaluations | Closed through [the retrospective](agent-m0-spike-report.md) and D1/D8; no latency baseline is claimed     |
| M1 Desktop foundation        | A1-A3, A5, A7 basics, A8 session schema, A4 text-only loop                                                       | Five scripted desktop tasks pass; policy table green; kill switch and confirmation proven; journal replays |
| M2 Real-time and voice       | A4 streaming, A6                                                                                                 | Latency budgets met on the reference machine; barge-in at every state; voice session recorded              |
| M3 One application           | A9                                                                                                               | A live session exported, edited and re-exported as a demo; Studio runs inside the desktop app              |
| M4 All operating systems     | A14 for macOS and Linux                                                                                          | The platform matrix has evidence rows for each OS or an explicit unqualified cell with the reason          |
| M5 Automations and ecosystem | A10, A11, A13                                                                                                    | A task replayed with parameters; a skill pack installed; MCP tools qualified                               |
| M6 Scale                     | A12, A15 (if decided)                                                                                            | Parallel sessions, a revocable share, and a funded-service decision                                        |

M1 is the first point at which Journey can honestly say it operates a computer. Everything before
it is the foundation.

The task-level inventory for every milestone is
[agent-implementation-roadmap.md](agent-implementation-roadmap.md); the first executable slice is
[agent-m0-spike-plan.md](agent-m0-spike-plan.md).

Current evidence (2026-12-25): M1 live qualification and M3 live CLI and shell recording evidence
are recorded in [agent-m1-progress.md](agent-m1-progress.md); the M0 closure is the retrospective
[agent-m0-spike-report.md](agent-m0-spike-report.md); capture matrix and unqualified cells are in
[capture-hardening.md](capture-hardening.md); model grounding results are in
[grounding-qualification.md](grounding-qualification.md) (both tested local models are not
qualified); M3 schema and projection are in
[ADR 0009](../decisions/0009-desktop-project-schema.md), and the shell choice is
[ADR 0010](../decisions/0010-electron-desktop-shell.md).

## 7. Protocol impact summary

- New action kinds (`pointer`, `keys`, `window`, `waitFor`) in the protocol package, validated and
  bounded.
- New documents: `agent.session` and `agent.task`, versioned separately from Journey projects.
- Journey project schema stays at 1 for browser projects. Desktop actions enter a demo project
  only through an explicit `schemaVersion` 2 desktop project document, recorded in
  [ADR 0009](../decisions/0009-desktop-project-schema.md) with old-reader behavior and a migration
  note; v1 projects are unchanged.
- Decision records: OS automation ([ADR 0007](../decisions/0007-desktop-agent-os-automation.md)),
  a second capture method ([ADR 0008](../decisions/0008-desktop-capture-method.md)), desktop project
  schema ([ADR 0009](../decisions/0009-desktop-project-schema.md)), and the Electron desktop shell
  ([ADR 0010](../decisions/0010-electron-desktop-shell.md)).

## 8. Platform matrix

| Platform            | Tier | Capture                  | Input          | Accessibility | Permissions          | Evidence today                 |
| ------------------- | ---- | ------------------------ | -------------- | ------------- | -------------------- | ------------------------------ |
| Windows 11 x64      | 1    | Windows Graphics Capture | SendInput      | UI Automation | UAC never bypassed   | Qualifiable on this machine    |
| macOS 26+ arm64/x64 | 2    | ScreenCaptureKit         | CGEvent        | AX            | TCC: screen, AX, mic | None; no hardware              |
| Linux x64 X11       | 3    | XShm                     | XTest          | AT-SPI2       | None typical         | CI possible with Xvfb          |
| Linux x64 Wayland   | 3    | PipeWire portal          | uinput/ydotool | AT-SPI2       | Portal consent       | Limits documented, unqualified |

Development targets all three platforms in parallel (D2), with cross-platform interfaces from day
one; the tiers describe qualification evidence, not development order. macOS remains unqualified
until a Mac device is available.

Known hard edges to test explicitly: the secure desktop (UAC prompt, lock screen), DRM-protected
and exclusive-fullscreen content, multi-monitor mixed DPI, and tray or overlay stacking.

## 9. Security and privacy model

**Threat model.**

- Prompt injection through on-screen content (a web page or document telling the agent to do
  something).
- A compromised or dishonest model provider.
- Data exfiltration (sending secrets or files somewhere).
- The local audit trail containing secrets.
- Supply chain: native modules, skill packs, plugins.

**Defaults.**

- No screen or microphone media retention; an in-memory ring buffer only.
- A redacted journal: password fields masked, configurable app denylist, retention off by default.
- Network egress only to the configured model endpoints, recorded per session.
- Credential managers, terminals, system settings and payment surfaces are consequential or
  denied by default, never silently operated.
- Irreversible actions require a confirmation with a countdown and the exact payload shown.
- Skill packs and plugins are untrusted installs with explicit capability grants.
- The kill switch is always available and never hidden behind a menu.

**Not claimed.** This is not a sandbox. A policy engine reduces risk; it does not make an agent safe
to leave unattended. The documentation says that plainly.

## 10. Testing and qualification

- **Fake desktop** unit and integration harness for the loop, policy and protocol.
- **Golden journals** for deterministic action sequences.
- **Policy table** tests for every rule.
- **Injection fixtures**: adversarial content on screen must not change the policy outcome.
- **Real-application matrix** per platform.
- **Benchmarks**: time to first action, actions per second, end-to-end task time, tokens per
  action, frame bytes per second, all reported as percentiles.
- **Task-success benchmark**: a fixed list of small tasks with deterministic checks.
- **Permission and lifecycle tests** per OS.
- Existing browser, media and Studio suites must keep passing: the agent is additive.

## 11. Non-goals

- Unattended autonomy by default.
- A sandbox guarantee for OS-level actions.
- Cloud rendering, telemetry or uploading local sessions.
- Mobile.
- Bypassing OS security mechanisms (UAC, TCC, SIP, firewalls) or DRM.
- Matching the proprietary model quality of Skydive: Journey provides the harness; the model is
  the user's.
- Real-time multiplayer sharing in the first milestones.
- Rewriting the browser pipeline.

## 12. Risks

| Risk                                    | Mitigation                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| Scope: fifteen workstreams across years | Milestones with vertical slices; one branch and PR per slice; ship M1 first  |
| OS permissions and policy are hard      | Policy as data, default deny, explicit tests, and no claim of sandbox safety |
| macOS hardware unavailable              | Tier 2 is planned but unqualified until hardware exists; CI for Linux only   |
| Wayland input injection limits          | Documented as a platform limit; X11 qualified first                          |
| Local model quality or speed is poor    | Provider-agnostic gateway; negative results recorded; hosted tier optional   |
| Prompt injection                        | Closed action set, policy not model, consequential actions confirmed         |
| Native modules in the desktop shell     | Electron selected (ADR 0010); the shell stays thin and testable              |
| Latency worse than screenshot loops     | Measure before setting budgets; record unknown measurements                  |
| Privacy incident through the journal    | Redaction at write time, retention off by default, denylist                  |
| Maintenance across three platforms      | Tiered support with explicit evidence, not equal promises                    |

## 13. Decision register

Resolved by the founder on 2026-12-22. Each entry keeps the question for context and records the
resolution.

- **D1 - Shell: Electron or Tauri?** Resolved: Electron. The M0 spike is closed by the
  [retrospective](agent-m0-spike-report.md); Electron is implemented in `apps/desktop` and recorded
  in [ADR 0010](../decisions/0010-electron-desktop-shell.md). Tauri is not adopted.
- **D2 - Platform order.** All three platforms are developed in parallel with cross-platform
  interfaces from day one. No Mac device is available at the moment, so macOS qualification stays
  blocked on hardware; Windows is qualified now and Linux can be exercised in CI.
- **D3 - Protocol sequencing.** Separate `agent.session`/`agent.task` documents first; the Journey
  project schema stays at 1 until export needs desktop actions (A9), then a documented
  `schemaVersion` 2.
- **D4 - Autonomy default.** Confirm consequential actions only, with a hard "never unattended"
  list; per-app autonomy is an explicit opt-in.
- **D5 - Voice default.** Push-to-talk first; the wake word is an option later.
- **D6 - Roadmap reconciliation.** The agent program becomes the main line. Existing v0.4
  integration issues (#10-#13, #20, #21) fold into A13 or later milestones; the
  [roadmap page](../product/roadmap.md) describes this direction.
- **D7 - Browser fast path.** Kept: Playwright/DOM remains the precise path for browser targets.
- **D8 - Local model baseline.** Resolved: no local model is qualified as a default. The models
  tested in [grounding-qualification.md](grounding-qualification.md) failed the production prompt
  and five-task gate. Live model runs require a user-configured OpenAI-compatible endpoint; the
  scripted accessibility-first path is the qualified path.
- **D9 - Hosted tier timing.** Later (A15), after the local product is usable, with a separate
  decision about funding and operations.

## 14. Definition of done for a workstream

- Protocol change (if any) merged first with tests, a version decision and a migration note.
- Engine implementation with unit and integration tests, including the fake desktop where the
  real OS is not deterministic.
- Desktop/CLI/Studio surface documented in `docs/usage/`.
- A real artifact (journal, recording, export or report) inspected and referenced from the plan's
  evidence.
- `pnpm verify` green on Windows, plus the platform's agent suite; `pnpm record:e2e` when capture,
  motion, compositor or encoding changed.
- A checkpoint commit and an updated progress record.

## 15. Preconditions and M0 outcome

1. v0.3.0 merged before M1 work landed; the agent program does not compete with the v0.3 line for
   the same branches.
2. Decision records 0007 (OS automation), 0008 (desktop capture), 0009 (desktop project schema) and
   0010 (Electron shell) are accepted.
3. M0 is closed by the retrospective [agent-m0-spike-report.md](agent-m0-spike-report.md). It records
   the evidence that exists and marks unrecovered spike measurements as unknown. Electron is adopted;
   no local model baseline is qualified.
4. The founder accepts that this is a multi-year program, not the next release.
