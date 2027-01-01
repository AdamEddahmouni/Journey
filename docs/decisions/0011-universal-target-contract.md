# 0011 - Universal target contract and document versioning

- Status: accepted
- Date: 2026-12-31
- Supersedes: none
- Superseded by: none
- Related: [0007 - Desktop agent OS automation](0007-desktop-agent-os-automation.md),
  [0009 - Desktop project schema version 2](0009-desktop-project-schema.md)

## Context

Journey has two qualified target surfaces: browser demonstrations, which drive schemaVersion 1
projects through the Playwright Actor, and the Windows desktop agent, which uses the closed
desktop action set of ADR 0007, `agent.session`/`agent.task` documents and schemaVersion 2
desktop projects played back from captured frames (ADR 0009).

Adding a target family by copying the desktop loop would create a second engine and duplicate
policy. Letting a playback surface call an adapter would blur recorded playback with live
execution. Protocol documents also lack one rule for when a change needs a new schema version,
so a reader could silently skip a variant it does not understand.

## Decision

Keep two artifact kinds, put every target family behind one adapter contract, and apply one
versioning rule to every protocol document.

### Two artifact kinds

- **Playback projects** are Journey projects. They are stored, replayable demonstration
  documents and never dispatch live target actions.
  - A v1 browser project is a closed browser action script. It executes only through the
    existing Playwright Actor under origin containment and the browser safety policy; the
    browser fast path stays first-class (decision D7).
  - A v2 desktop project is a captured-media recording. Studio playback and export show its
    steps from stored frames and never re-execute OS actions (ADR 0009).
  - `schemaVersion` 3 is reserved for surface recordings from other target families.
- **Execution documents** describe or record live work. `agent.session` is the journal,
  `agent.task` is a recorded automation, and `journey.orchestration` sequences playback and live
  steps. Execution documents are not Journey projects, carry no media, and are versioned on
  their own.

Playback and execution may share presentation, timing, storage and export code. They never
share action dispatch: captured-media playback calls no target adapter, and browser project
execution uses only the Actor's closed browser action set. Live target actions go only through
the agent loop and the policy engine.

### One target adapter contract

`packages/core` defines one `TargetAdapter` contract for live target execution. Every live target
family implements it, and the loop, the policy engine and orchestration call only this contract.
A target family is one surface Journey can observe or drive live, such as a desktop, a terminal
or a later device family. The browser fast path remains the Playwright Actor (decision D7); when
the agent loop or orchestration addresses a browser target through the contract, the browser
family delegates to that Actor so DOM-precise behavior is kept. The ten operations are:

| Operation        | Purpose                                                                | Rules                                                                                              |
| ---------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `capabilities`   | Report supported operations, platform details and limits.              | No side effects. Callers fail closed when an operation is unsupported, and never simulate it.      |
| `discover`       | List candidate targets and their bounded identities.                   | Reads only. Returns identities and metadata, never filesystem paths or secrets.                    |
| `launchOrAttach` | Attach to an existing target or start a new one.                       | Starting a process or application is consequential; the policy engine decides.                     |
| `observe`        | Read target state: accessibility, text, window metadata or pixels.     | Untrusted, bounded and redacted data. It never becomes an instruction or reaches a shell or path.  |
| `interact`       | Perform one validated action from the target's closed action set.      | The protocol validator and the policy engine run first. Adapters never choose or widen an action.  |
| `capture`        | Capture frames or redacted surface state for observation or recording. | Bounded by geometry, redaction and byte budgets; only the redacted state when a target defines it. |
| `synchronize`    | Wait for one bounded target condition after or before an action.       | Literal conditions and bounded timeouts only.                                                      |
| `verifyState`    | Check a precondition or assertion and return a typed result.           | No mutation. A failed check stops the dependent action.                                            |
| `reset`          | Return a target to a declared starting state.                          | Only when the target supports it and the policy allows it; never run automatically on failure.     |
| `cleanup`        | Release handles, connections and owned processes.                      | Always called, including after failure, cancellation and stop.                                     |

- Adapters execute validated actions and report results. They never call a model, dispatch raw
  model output, or compute policy decisions.
- Risk classification stays with the policy engine, using the four risk classes (observe,
  navigate, reversible, consequential). The model and the adapter never supply it.
- Each target family defines its own closed, bounded action set in `packages/protocol`. The
  desktop set stays `pointer`, `keys`, `window` and `waitFor` (ADR 0007). Later families add
  their set under the versioning rule below.
- Existing browser and desktop behavior stays as it is: the Actor and the desktop adapters move
  behind the contract in later steps, without changing the desktop action set or the policy
  tables. The terminal family implements the contract first.

### Orchestration document

Add the `journey.orchestration` execution document: `kind` is `orchestration`, its own
`schemaVersion` starts at 1, and it is defined in
`packages/protocol/src/agent/orchestration.ts`.

- It holds ordered steps. A playback step references a Journey project by identifier and
  schemaVersion, never by path, resolves it through the project store, and plays it through its
  normal playback path: stored frames for a desktop or surface recording, or the Actor's closed
  browser script for a v1 project. A playback step never calls a target adapter. A live step
  binds to a declared target and carries one operation from that target's closed action set.
- Version 1 defines playback steps, terminal steps and browser steps. It declares target
  bindings and one failure policy, `stop` (the default) or `continue`. A terminal target
  declares a private profile identifier and an exact-match command allowlist, never program
  paths, environment values or secrets; policy refuses secret-bearing allowlist entries. A
  browser target declares a starting URL without credentials whose origin is the only origin
  live navigation may reach; a browser step carries one action from the closed browser action
  set plus its step id. The new `browser` target family and step kind are variants old readers
  reject at parse, so schemaVersion 1 stays valid under the versioning rule below.
- The command allowlist covers only the `command` operation. `type` and `key` are interactive
  terminal input and are never allowlist-authorized; policy rules classify them, and input that
  commits a command (Enter) is consequential and denied unattended.
- Execution goes through the engine loop and the policy engine. Orchestration adds no dispatch
  path and no automatic retry of live actions.

### Project schema version 3 is reserved

`schemaVersion` 1 (browser) and 2 (desktop) stay unchanged. `schemaVersion` 3 is reserved for
surface recordings from target families other than desktop. No version 3 document is defined by
this record. Current readers reject version 3 explicitly at `schemaVersion`, and the target
family's decision record defines the shape before any version 3 document ships.

### Versioning rule

Every document kind and closed action set is versioned on its own: projects, `agent.session`,
`agent.task`, `orchestration` and each target family's action set do not bump each other. A
change stays inside the same schemaVersion only when an old reader strips it or rejects it, and
can never misread it.

| Change                                                                                    | Same schemaVersion allowed?         | Requirement                                                                                                       |
| ----------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Additive optional field that does not change behavior when absent                         | Yes                                 | Old readers strip it; re-saving with an old reader drops it.                                                      |
| New variant in a closed set (action kind, step kind, target family, platform, entry type) | Only if every old reader rejects it | Unknown variants fail closed at parse. A reader that would skip, ignore or guess the variant needs a new version. |
| New required field, changed meaning, or changed behavior that an old reader would strip   | No                                  | New schemaVersion or new document kind, with old-reader behavior and a migration note.                            |
| New document kind                                                                         | Its own version starts at 1         | A new kind never changes the version of an existing kind.                                                         |

- Readers reject unknown versions, kinds, action kinds and variants with an explicit error.
  They never skip a step they do not understand and never reinterpret a newer version as an
  older one.
- The decision record for each new version states old-reader behavior and the migration note;
  [compatibility](../product/compatibility.md) records the supported versions.

## Rejected alternatives

- **One private adapter shape per target family.** Duplicates the loop, policy, confirmation
  flow and tests, and lets target families drift in safety behavior.
- **One open-ended live action such as a generic shell, script or invoke command.** It breaks the
  closed action set and the policy boundary. Each family keeps its typed, bounded set.
- **Let playback or orchestration call adapters directly.** It turns a playback surface into an
  execution entry point and breaks the guarantee of ADR 0009 that Studio playback never
  dispatches OS actions.
- **Embed projects or media inside execution documents.** It duplicates the project store,
  breaks the no-media rule for execution documents and creates silent copies that drift.
- **Bump the version for every additive optional field.** It breaks readers and stored files for
  changes that are already safe. **Never bump the version.** A reader would silently skip a new
  required behavior or variant.
- **Let readers ignore an unknown variant in the same version.** Skipping a step or guessing an
  action is a silent misread. Reject it, or use a new schemaVersion.

## Consequences

- Easier: new target families implement one interface; the loop, policy and confirmation stay
  centralized; playback stays deterministic and adapter-free; version decisions follow one
  written rule.
- Harder: each target family must implement the ten operations or report them unsupported; new
  variants need fail-closed tests; the protocol must keep old-reader tests for every version
  boundary.
- Limits: only the browser and Windows desktop adapters exist today. The contract is unproven
  for other target families until one implements it and qualifies it; macOS and Linux desktop
  adapters stay unqualified. Live actions and playback actions are split in the protocol:
  `agentActionSchema` is the single live action union and accepts the `terminal` action kind,
  while `desktopActionSchema` is the closed four-kind playback set stored in schemaVersion 2
  desktop projects. The desktop proposal schema and v2 desktop projects reject `terminal`;
  `agent.session` and `agent.task` keep version 1 because old readers reject the unknown action
  kind. The core orchestration runner executes orchestration documents with policy checks,
  stop/continue failure policy, no retry or reset, and cleanup; the A17 terminal target has a
  deterministic fake adapter and a real `node-pty` adapter (`PtyTerminalAdapter`, loaded lazily)
  that starts a new local terminal with local profile fields; attaching to an existing terminal
  is deferred. It also has an in-memory streaming terminal redactor with a value-free report;
  `waitFor` matches the redacted stream, so text held in the redactor's trailing-word carry
  buffer needs trailing whitespace, a newline or a stream flush. The `TargetAdapter` contract in
  core (ten operations with typed fail-closed `unsupported` results) and shared conformance tests
  are in place, and the fake and PTY terminal adapters are the first family behind it. Both
  implement `capabilities`, `launchOrAttach`, `interact`, `synchronize` and `cleanup`; `discover`,
  `observe`, `capture`, `verifyState` and `reset` return a typed `unsupported` failure. The
  orchestration runner dispatches `waitFor` steps through `synchronize`. The temporary
  `TerminalTargetAdapter` interface is removed. The browser family is wrapped around the existing
  Playwright Actor in `packages/core/src/actor/target-adapter.ts`: `BrowserTargetAdapter`
  implements `capabilities`, `launchOrAttach`, `interact`, `synchronize`, `verifyState`, `reset`
  and `cleanup`, while `discover`, `observe` and `capture` return a typed `unsupported` failure.
  `interact`, `synchronize`, `verifyState` and `reset` validate protocol steps and delegate them to
  `Actor.run`. Launch opens one new guarded Chromium session at a blank page (or uses an injected
  session opener); with a binding `attach.cdpEndpoint`, it connects through the Chrome DevTools
  Protocol and opens a new guarded context and page inside the running browser, which stays up
  after cleanup. Reset navigates back to the binding's starting URL. Each contract call builds a
  fresh Actor on the attached page so per-call cancellation uses Actor's existing signal option;
  Actor recovery context and the duration bound apply to one call. The Actor fast path used by
  preview, record and presentation is unchanged. Unsupported host platforms report only
  `capabilities` and `cleanup` and fail closed for live operations. The desktop family is wrapped
  by `DesktopTargetAdapter` in `packages/core/src/desktop/target-adapter.ts`: it wraps an existing
  `DesktopSurface` and implements `capabilities`, `discover`, `launchOrAttach`, `observe`,
  `interact`, `capture`, `synchronize` and `cleanup`, while `verifyState` and `reset` return a
  typed `unsupported` failure. It attaches to the current desktop or to one window identity from
  `discover`, returns bounded window identities without paths, observes bounded window state and
  an optional accessibility excerpt, captures within a byte budget and performs only validated
  closed desktop actions; the policy engine still classifies actions before dispatch.
  `journey orchestrate <file>` is the first CLI consumer: it runs terminal steps from
  an orchestration document through the runner, the PTY adapter and the redactor with private
  local profile files. Profile validation (types, env names, secret names and NUL bytes) lives in
  one core parser shared by the PTY adapter and the CLI. Playback steps resolve project ids
  through explicit local `--project <id>=<path>` mappings before step 1: a schemaVersion 1 browser
  project runs through the normal preview path, and a schemaVersion 2 desktop project renders its
  stored frames and timeline through the normal export path; playback never creates or calls an
  adapter. The CLI streams live step lines and escaped redacted output as steps run and can save
  the JSON report with `--out`. Version 1 documents can run browser live steps through
  `BrowserTargetAdapter`: the runner routes navigation and interaction steps to `interact`, wait
  steps to `synchronize` and assert steps to `verifyState`, classifies each step through the
  policy engine (origin, sensitive fields and consequential labels) and confirms consequential
  steps only when a human is present. A local `--attach <targetId>=<cdpEndpoint>` option connects a
  browser target to a running browser through the Chrome DevTools Protocol (the endpoint is
  validated as plain http(s)/ws(s) without credentials, query or fragment, and never enters the
  document or report). `journey orchestrate --dry-run` validates the document, profiles, project
  and attach mappings and policy decisions without playing projects, connecting to a browser,
  creating adapters or asking for confirmation. Studio has a read-only review surface for orchestration documents
  (`POST /api/orchestrations/plan` and an Orchestration documents panel): it applies the schema
  and static policy checks and never reads files, resolves local profiles or projects, or
  dispatches actions; execution stays with `journey orchestrate`. The terminal policy rules are
  enforced through the shared policy engine.
- Revisit when a Studio consumer lands, and before any version 3 project ships.
