# Desktop agent (`journey agent`)

`journey agent <instruction>` runs one bounded desktop-agent session. A model - or a scripted
list of actions - proposes one action at a time, the policy classifies it, you confirm what is
consequential, and Journey performs it on the desktop and journals the result. The session loop is
separate from the browser demonstration pipeline: no browser is involved. A session can be
recorded opt-in and projected into a schemaVersion 2 desktop project for Studio editing and
export; ordinary sessions do not store frames.

Status: **experimental**. The loop, policy, protocol and fake desktop are covered by tests. The
scripted Windows input path was qualified live on one Windows 11 desktop (13/13 checks in
[Agent M1 progress](../engineering/agent-m1-progress.md)), and overlay capture exclusion is
verified only on one Windows 11 configuration. The real model-driven grounding and task path is
not qualified: both local models tested on 2026-12-24 failed the production grounding prompt and
the five-task gate (see
[Grounding qualification](../engineering/grounding-qualification.md#production-prompt-and-model-driven-qualification-2026-12-24)).
Read [Security posture](#security-posture) before pointing it at a real machine.

## Run it

Like the rest of the CLI, the agent requires Node.js LTS lines only: 22.13+, 24, or 26 (26
recommended), and pnpm 11+.

```sh
# Exercise the loop and the policy: no model, no real desktop
pnpm journey agent "open notepad" --fake --script actions.json --json

# A real Windows session (needs JOURNEY_AI_* and an interactive terminal)
pnpm journey agent "open notepad and type a greeting" --max-actions 5
```

`actions.json` is a JSON array of actions in the desktop action protocol:

```json
[{ "kind": "window", "id": "x", "operation": "launch", "app": "notepad.exe" }]
```

The scripted planner replays the array in order. Its ids are ignored: the loop re-ids every
accepted action as `a1`, `a2`, ... before it reaches the desktop.

## Options

```text
journey agent <instruction> [options]
```

| Option                  | Default   | Meaning                                                             |
| ----------------------- | --------- | ------------------------------------------------------------------- |
| `--max-actions <count>` | `10`      | Hard bound on the session loop (integer >= 1)                       |
| `--script <file>`       | none      | JSON array of proposed actions instead of a model                   |
| `--fake`                | off       | Use the in-memory fake desktop instead of the real Windows desktop  |
| `--no-frames`           | frames on | Do not capture or send a screen frame to the model                  |
| `--record <dir>`        | off       | Save opt-in session frames and timeline into a runs directory       |
| `--out <file>`          | none      | Write the `agent.session` journal to this file                      |
| `--json`                | off       | Print the session document instead of a one-line-per-action summary |
| `-h, --help`            | -         | Show the command help                                               |

`--max-actions` bounds proposals, so it also bounds dispatched actions: at most that many
actions can ever run. The bound ends the session; when its last allowed action runs, the outcome
is `stopped`.

Without `--script`, the command needs the same configured provider as AI planning:
`JOURNEY_AI_PROVIDER` with its API key variable and `JOURNEY_AI_MODEL`, or the legacy
`JOURNEY_AI_BASE_URL`, `JOURNEY_AI_API_KEY` and `JOURNEY_AI_MODEL` (see
[AI providers and API keys](ai-providers.md)). The endpoint is reported before the session starts. `--script` needs no model; `--no-frames` is accepted and
ignored with `--script`. With a model, `--no-frames` disables every screenshot: the one sent with
each proposal and the one used by the pixel fallback. The agent declares vision capability, so
without `--no-frames` choose a model that accepts image inputs.

## What happens in a session

1. The desktop surface reports the front window and the open windows.
2. The planner proposes one action: the model, with one screenshot unless `--no-frames`, or the
   next scripted action.
3. The loop validates the proposal against the closed action set (`pointer`, `keys`, `window`,
   `waitFor`), re-ids it, and classifies it with the policy.
4. The policy allows it, asks you, or denies it.
5. Allowed and confirmed actions are performed; the result is journaled.
6. Steps repeat until the planner reports the task is done, the script is exhausted,
   `--max-actions` is reached, or a proposal cannot be validated.

Raw model output never reaches the operating system: only a validated action the policy has
allowed (or you confirmed) is dispatched.

## What the model sees

Each proposal request contains the instruction, the front window, the list of open windows with
their titles, the last ten journaled actions with their results, and - unless `--no-frames` - one
PNG frame of the screen. When accessibility grounding refuses an element target as `not-found`
and frames are enabled, one extra request sends a screenshot to locate the point; an
unverified click needs confirmation and is denied when unattended. Window titles and on-screen
content are untrusted data: the model is instructed to propose actions, and the loop, not the
model, decides what may run.

## The session journal (`agent.session`)

The journal is a versioned document of its own (schema version 1), not a Journey project. It is
printed with `--json` and written with `--out`; it never stores frames or other media.

| Field           | Meaning                                                         |
| --------------- | --------------------------------------------------------------- |
| `schemaVersion` | `1`                                                             |
| `kind`          | `"agent.session"`                                               |
| `id`            | Session id, `session-<timestamp>`                               |
| `createdAt`     | ISO timestamp                                                   |
| `platform`      | `windows`, `macos` or `linux` (the CLI records `windows` today) |
| `instruction`   | The instruction you gave (at most 2000 characters)              |
| `model`         | `{ provider, name }` - `script`/`scripted` for `--script`       |
| `entries`       | The action journal, in order                                    |
| `outcome`       | `completed`, `stopped` or `failed`                              |
| `outcomeDetail` | Why the session stopped or failed, when it did not complete     |

Each action entry records:

| Field        | Meaning                                                             |
| ------------ | ------------------------------------------------------------------- |
| `action`     | The validated action, with the loop-assigned id                     |
| `app`        | Application that was in front, recorded by the agent, not the model |
| `startedAt`  | When the entry was journaled, from the agent's clock                |
| `risk`       | `observe`, `navigate`, `reversible` or `consequential`              |
| `decision`   | `allow`, `confirm` or `deny`                                        |
| `result`     | `executed`, `refused`, `failed` or `cancelled`                      |
| `durationMs` | How long the action took, when it was performed                     |
| `grounding`  | How an element target was resolved (strategy, element, confidence)  |

An element proposal that grounding refuses is journaled as its own entry shape with `refused`
(the target query, gesture and refusal reason), `app`, `startedAt` and `result: "refused"`; it has
no action, risk or decision because nothing was classified or performed.

Action ids are unique within a session, and a `deny` entry can only be recorded as `refused` -
both invariants are enforced when the document is parsed.

## Tasks (`agent.task`)

A session can be turned into a reusable `agent.task`: a named automation with typed inputs and
an ordered list of actions. The engine keeps executed entries only - an unverified vision click is
left out because a task cannot carry its confirmation gate - renumbers the rest from `a1`, and
later resolves `{{name}}` placeholders from supplied values or declared defaults before replay.
A task with typed inputs is a document like:

```json
{
  "schemaVersion": 1,
  "kind": "agent.task",
  "id": "session-lx3k2",
  "name": "Open notepad",
  "createdAt": "2026-12-23T00:00:00.000Z",
  "platform": "windows",
  "inputs": [{ "name": "greeting", "type": "string", "defaultValue": "hello" }],
  "steps": [
    { "action": { "kind": "window", "id": "a1", "operation": "launch", "app": "notepad.exe" } }
  ]
}
```

The CLI records `agent.session`; projecting a session into a desktop demonstration is a separate
command (`journey session project`), not a conversion to `agent.task`. Replaying an `agent.task`
remains an engine operation under the policy engine and has no dedicated CLI command yet.

## Recording and desktop demonstrations

Recording is opt-in. Pass `--record <dir>` to save frames at action boundaries, plus `frames.json`,
`timeline.json`, `recording.json` and a copy of `session.json` in a run directory. Without
`--record`, frames are captured only for a proposal or the vision fallback and are discarded.

```sh
pnpm journey agent "fill the note" --record artifacts/runs
pnpm journey session project artifacts/runs/<run>/session.json \
  --recording artifacts/runs/<run> \
  -o artifacts/projects/desktop-demo.journey.json \
  --run-dir artifacts/runs
pnpm journey export artifacts/runs/<projected-run> --format webm
```

Projection writes a [schemaVersion 2 desktop project](project-format.md#desktop-projects-schemaversion-2) (`kind: "desktop"`) and a run directory with
copied frames, a compacted timeline, the redacted session and a manifest whose source is
`desktop`. It keeps executed entries only, trims long idle gaps, maps grounding rectangles to
normalized focus regions, and carries the redaction report (ADR 0009). Old schemaVersion 1
browser projects remain valid and are not rewritten.

Studio opens v2 desktop projects in a dedicated editor for steps, timeline, scenes, holds,
presentation elements and the redaction report, and shows recorded focus regions. Playback and
export use the captured frames and timeline only; they never dispatch desktop actions to the
operating system. Re-executing OS
actions remains an `agent.task` operation under the policy engine. The desktop shell adds a
record toggle, an agent sessions panel with Open in Studio, and an embedded Studio window.

On 2026-12-24 a live Windows fixture session was recorded with `journey agent --record`, projected
with `journey session project`, and exported to MP4, WebM and GIF with a byte-identical cache-hit
re-export. On 2026-12-25 a live Electron shell run used the control window's record toggle for
3 actions (window focus, element click, `waitFor`), opened the embedded Studio window, and used
Open in Studio to load the projected 3-step schemaVersion 2 project. In that window it edited the
project (name `Edited desktop shell flow`, step 1 scene `Fixture shell`, step 2 hold 1234 ms,
presentation preset 1280x720), saved it as a Studio project, and re-exported the projected run to
a 125,913-byte H.264 MP4 at 1280x720 @ 30 fps (280 frames, 9.33 s) that the Demonstration video
player loaded. Saving wrote the edited project into the source run and rebuilt its timeline
(ended 7576 to 8132 ms) and all 6 frame times; the saved project keeps the `runId` link. Studio
did not dispatch desktop actions: the fixture state was unchanged and the stored recording kept
3 journal entries and 6 frames. The shell run used a loopback OpenAI-compatible scripted stub,
not a real model (`scripts/qualify-m3-shell.mjs`, `artifacts/m3/shell-live/evidence.json`);
model grounding remains unqualified.

## Policy and confirmation

Every action gets a risk class before anything happens:

| Risk            | Examples                                                                           |
| --------------- | ---------------------------------------------------------------------------------- |
| `observe`       | pointer movement, `waitFor`                                                        |
| `navigate`      | focusing or launching a window, scrolling                                          |
| `reversible`    | a click or typed text in an ordinary application, a chord that cannot commit       |
| `consequential` | clicks and typing in high-risk applications, Enter/Delete chords, closing a window |

High-risk applications are recognized by name - password managers, terminals, banking and
settings windows - so any click or keystroke there is consequential. This is a heuristic: an
ordinary-looking application can still hold your money or your data.

The decision follows the risk:

- non-consequential actions are allowed;
- a consequential action is **confirmed** when a human can answer;
- a consequential action is **denied** when the run is unattended - a piped stdin, a CI job, or
  any non-interactive terminal. There is no override flag.

On an interactive terminal the prompt is:

```text
Allow window (window focus): {"kind":"window","id":"a1","operation":"focus","app":"notepad.exe"} [y/N]
```

The line starts with the action kind and the policy's reasons, then the exact action as compact
JSON, cut at 200 characters with `...`. Only `y` or `yes` confirms; everything else refuses. A
refused action is journaled and the session moves on to the next proposal rather than stopping.

The engine also has an input arbiter - real input pauses synthetic dispatch and an engaged
arbiter stops the session - but the CLI does not bind a global kill switch; Ctrl+C is the way out.

## Privacy

- **Frames are not stored by default.** Without `--record`, a screenshot is captured locally for
  one proposal and discarded; it never enters the journal, a project, a run directory or any other
  artifact. With `--record`, frames and a timeline are saved locally in the chosen runs directory
  for projection and export; review and delete them as confidential media. They still never enter
  the `agent.session` journal.
- **Frames are sent to the model unless `--no-frames`.** The frame is part of the proposal
  request, so with a remote endpoint the image leaves the machine. Use a local endpoint or
  `--no-frames` when the screen is sensitive. Journey has no server of its own: the AI endpoint
  you configure is the only network destination.
- **The journal is redacted at write time, not read time.** Typed text into high-risk
  applications becomes `[redacted N chars]`, and window title matches become `[redacted]`.
  Redaction is targeted, not a guarantee: text typed elsewhere, app names and the instruction are
  kept as-is. Review the journal before sharing it.
- **The instruction is yours to protect.** It is stored in the journal and sent to the model;
  keep it free of secrets and under 2000 characters.
- **The API key is not printed.** The CLI reports the endpoint origin, never the key.

## Security posture

A policy is not a sandbox. The operating system gives the agent no origin boundary: once an
action is dispatched, it is a real mouse or keyboard event in whatever application is in front.

- **Prompt injection is in scope.** On-screen text, window titles and documents are untrusted
  input to the model; a hostile page or message can try to steer it. The policy and your
  confirmation are the mitigations, and neither understands intent.
- **Misclassification is possible.** App-name heuristics miss unknown password managers and can
  fire on innocent names; a click the policy calls reversible can still delete work.
- **Elevation is a wall, not a guarantee.** The agent cannot cross the UAC secure desktop, and
  Windows integrity rules block synthetic input into elevated windows - but it can act in any
  non-elevated application you can.
- **What is enforced:** the closed action set, protocol validation before dispatch, the policy
  decision, a bound on actions, and an audit journal. No shell, no arbitrary code, and application
  identity is a name rather than a path.

Practical advice: run it in a dedicated VM or a low-privilege account, keep `--max-actions`
small, stay at the keyboard, keep password managers, terminals and banking windows out of the
session, and read the journal afterwards. Use `--fake` to rehearse a script safely.

## Experimental status and known limits

- **Capture exclusion is verified on one Windows 11 configuration.** On Windows 11 Home build 26300,
  the real Electron overlay was absent from both FFmpeg `ddagrab` and GDI `CopyFromScreen`
  frames, while an unprotected copy appeared in both. The extended live check on 2026-12-24 also
  passed geometry, physical marker and pointer-mapping checks on that single 2880x1800 display; see
  [ADR 0008](../decisions/0008-desktop-capture-method.md#verification) and
  [capture hardening](../engineering/capture-hardening.md). Other Windows builds and Windows
  Graphics Capture remain unverified. The overlay stays on the primary work area.
- **Multi-monitor and mixed-DPI capture is unqualified.** Two displays with different scale factors
  and a negative virtual-desktop origin are not available on this machine, so that cell is recorded
  as unqualified and is not simulated. The GDI fallback has been exercised live only on a single
  display.
- **Live shell recording and embedded Studio edit/save/re-export are qualified on one
  configuration with a scripted endpoint.** The CLI pipeline is verified live on the Windows
  fixture (recording, projection and MP4/WebM/GIF re-export). On 2026-12-25 the Electron control
  window's record toggle, the embedded Studio window, Open in Studio, editing and saving the
  project, and re-exporting the projected run passed a live fixture run. Saving updated the
  source run's stored project, timeline and frame timing, and re-export rendered those saved
  edits (1280x720 @ 30 fps) from the stored frames. The proposals came from a local scripted
  stub, not a real model; model grounding is still unqualified. Other Studio paths use
  fake-desktop and synthetic-frame evidence.
- **Scripted input is qualified on one live desktop; model-driven input is not.** The Windows
  input adapter passed the five scripted M1 tasks with real input and the live overlay. The real
  model path did not pass: Holo1.5-7B and UI-TARS-1.5-7B both scored below usable grounding
  accuracy and failed all five model-driven tasks before dispatching any action. Scripted
  accessibility-first runs remain the practical path.
- **Model grounding is unqualified.** On the 24-fixture production benchmark, Holo1.5-7B scored
  0/24 and UI-TARS-1.5-7B scored 1/24 (4.2%) with repair; both failed the five-task gate (0/5).
  The tested models did not follow the production JSON and action contracts reliably, and
  UI-TARS also echoed untrusted screen content into its reply. A stronger model or a model-specific
  adapter is required before unattended model-driven use; see
  [Grounding qualification](../engineering/grounding-qualification.md).
- **One frame per proposal.** There is no tiling, change detection or multi-frame history in the
  CLI path.
- **The real surface is Windows-only.** The CLI constructs the Windows adapter; macOS and Linux
  adapters exist in the engine but are not wired here.
- **This CLI command does not launch the desktop shell.** The Electron overlay, control window,
  record toggle and embedded Studio belong to `apps/desktop`; `journey agent` uses the CLI surface.

## Common failures

| Message                                             | Cause and fix                                                         |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| `The agent needs a model. ...`                      | Set `JOURNEY_AI_*` or pass `--script`.                                |
| `The script must be a JSON array of actions.`       | The script file parsed but is not an array.                           |
| `--max-actions must be an integer >= 1`             | Fix the option value.                                                 |
| Consequential actions show as `refused` immediately | Unattended run: stdin is not a terminal, so nothing can be confirmed. |

## See also

- [CLI reference](cli-reference.md) - the other commands and the AI environment variables
- [Privacy and data handling](../product/privacy.md)
- [Decision 0007 - Desktop agent OS automation](../decisions/0007-desktop-agent-os-automation.md)
- [Decision 0008 - Second capture method for desktop perception](../decisions/0008-desktop-capture-method.md)
- [Agent M1 progress](../engineering/agent-m1-progress.md)
