# 0005 - Semantic keyboard actions for common application workflows

- Status: proposed
- Date: 2026-12-17
- Supersedes: none
- Superseded by: none
- Context: v0.3.0 keyboard research (Track C / issue #49 follow-up, the TodoMVC finding)
- Related: [0004 - Motion keyframes](0004-motion-keyframes.md),
  [0006 - Multi-clip presentation composition](0006-multi-clip-composition.md),
  [0009 - Desktop project schema version 2](0009-desktop-project-schema.md), the closed action
  protocol (`packages/protocol/src/schema.ts`), the safety policy (`packages/core/src/safety`)

Status detail: proposed for research only. No protocol change is made until this record is accepted.

## Context

The TodoMVC qualification (v0.2.0, continued in v0.3.0 Track C) found a real limit: a TodoMVC
item is added only when the input receives Enter, and the protocol has no way to express a key
press. Today the demonstration shows the empty state and typing, not the result. The same gap
appears in dialogs (Escape), menus and tabs (arrow keys), and toggles (Space).

The action protocol is deliberately closed and is the compatibility boundary: nine actions,
no arbitrary JavaScript, no shell, no file uploads. A keyboard action is the most powerful
addition considered so far, because one key can submit a form, activate a focused button,
close a dialog or move focus somewhere the planner never grounded. It therefore needs a
written contract and a safety review before any code.

## Required use cases

| Use case                                | Key    | Why the existing actions cannot express it             |
| --------------------------------------- | ------ | ------------------------------------------------------ |
| Add a todo item                         | Enter  | The input has no submit button; Enter is the only path |
| Submit a search field                   | Enter  | Same: implicit submission, no visible control          |
| Close a dialog, menu or overlay         | Escape | No dismiss action                                      |
| Move between tabs, menu items, radio    | Arrows | Tabs are clickable, but roving focus is not            |
| Toggle a checkbox or switch by keyboard | Space  | Click covers most cases; Space is the keyboard idiom   |
| Step through a form's focus order       | Tab    | No focus-order action                                  |

## Proposed representation

A new action, not a modifier on an existing one:

```json
{
  "id": "step-006",
  "action": "press",
  "key": "Enter",
  "target": { "strategy": "label", "name": "New todo" }
}
```

- `key` is a closed enum: `Enter`, `Escape`, `Space`, `ArrowUp`, `ArrowDown`, `ArrowLeft`,
  `ArrowRight`. `Tab` is deliberately excluded from the first version (see below).
- No modifiers. `Control`, `Meta`, `Alt` and `Shift` combinations are not expressible, so the
  action cannot trigger application shortcuts such as `Ctrl+Enter` or `Ctrl+S`.
- `target` is mandatory: the Actor focuses the grounded element, verifies focus landed on it,
  then presses the key. A key press is never sent to "whatever has focus".
- One key per step. Sequences are ordinary consecutive steps, so each one is validated,
  budgeted and visible in the timeline.

## Compatibility implications

Adding an action is a **major protocol change**: `ACTION_NAMES` grows and the browser Journey
project schema version must move to the next free version, because a v0.2 reader cannot execute
a `press` step and silently dropping it would change the demonstration. The project format's
documented rule is that a new action or a changed meaning bumps the version.

**Schema allocation note (2026-12-24).** [ADR 0009](0009-desktop-project-schema.md) assigns
literal `schemaVersion: 2` to desktop projects (`kind: "desktop"`). A browser project with `press`
therefore cannot use version 2. If this record is accepted, it takes the next free browser project
schema version (currently 3) and includes a migration note.

This is the main reason the record is proposed rather than accepted. Options:

1. Move to the next free schema version (currently 3) with a migration note (v1 projects remain
   readable; projects with the new version are rejected by old readers with a clear message). This
   is the honest option.
2. Extend `type` with `submit: true`. It changes the meaning of an existing action and is
   therefore also a version bump, with a worse contract.
3. Do nothing and keep the documented TodoMVC limit. The demonstration still teaches the
   empty state and the field.

No option is implemented now.

## Safety boundaries

- **Grounded target only.** The target must resolve uniquely on the current page and be
  focusable. The Actor focuses it and records the active element before dispatching.
- **Sensitive fields are refused**, exactly as for `type`: password, payment, OTP, secret and
  token fields can never be focused by a press step.
- **Enter is treated as a potential submission.** Before pressing Enter on a form field, the
  Actor reads the owning form's submit control. If it is absent, Enter is allowed. If it exists,
  its accessible name goes through the same consequential-action policy as a click: a "Send
  message", "Delete", "Buy" or "Pay" submitter blocks the step unless consequential actions
  were explicitly allowed.
- **No shortcuts.** Single keys only; function keys and `Delete`/`Backspace` are not in the
  enum, so the action cannot erase content or trigger global shortcuts.
- **Tab is excluded.** Tab moves focus away from the grounded target, so the next step's target
  is no longer the one the planner validated. Demonstrating focus order needs a focus
  assertion the protocol does not have yet; that is a separate proposal.
- **Arrows are restricted by role.** Only on widgets where arrow keys are the documented
  interaction: `slider`, `spinbutton`, `listbox`, `menu`, `menubar`, `tablist`, `tree`, `grid`,
  `radiogroup`. On a text field an arrow key only moves the caret, which is harmless but
  meaningless; on the body it scrolls, which `scroll` already expresses.
- **Space is restricted by role.** Only `checkbox`, `switch`, `radio`, `button` and `tab`.
- **Escape is allowed on any grounded target**, but it can only dismiss; it never confirms.
- Every press is recorded in the timeline as its own event with the key, the target box and the
  dispatched time probe, so replay and motion treat it like any other interaction.

## Validation and behavioral tests

The prototype (once accepted) needs, at minimum:

- Protocol: key enum, target required, unknown keys rejected, old projects unchanged.
- Validation: press on a sensitive field is an error; Enter on a form whose submitter is
  consequential is an error unless allowed; arrows on a textbox are a warning; press on a
  non-focusable target is an error.
- Actor: Enter adds a TodoMVC item; Enter activates a button; Escape closes a dialog; arrows
  change a slider; Space toggles a checkbox; focus is verified before dispatch; a blocked
  submitter throws `SafetyError`; a missing target fails the existing recovery path.
- Replay: a timeline with a press event re-exports.

## Consequences

- The TodoMVC demonstration becomes complete only if the version bump is accepted.
- The closed protocol stays closed: the enum is small, there are no modifier combinations and
  no raw key codes.
- Risk: Enter's implicit submission is context-dependent and the safety check depends on
  reading the form correctly. That is why the check happens in the browser at press time, not
  only in the static plan.
- Revisit with a focus-order proposal (Tab) if keyboard accessibility demonstrations become a
  goal; that needs an assertion primitive first.

## Prototype outcome (v0.3.0 continuation)

A bounded prototype now exists in `packages/protocol/src/experimental/keyboard.ts` with its tests.
It is deliberately **not** exported from the protocol index, and `press` is not in `ACTION_NAMES`
or the step union: no project can contain one and no reader can execute one. The prototype covers
the two questions that are cheap to settle in code:

- the closed key contract (seven keys, no modifiers, no Tab/Delete/Backspace, mandatory grounded
  target) as a standalone schema, and
- the safety rules as a pure decision: sensitive fields refused, Enter blocked by a consequential
  submitter unless explicitly allowed, arrows/Space restricted by role, Escape dismiss-only.

The compatibility evaluation is recorded in the module: a `press` writer needs the next free
schema version (currently 3; schema version 2 is reserved for desktop projects by ADR 0009), v1
projects stay readable and unchanged, and an old reader must reject the new version with a clear
message rather than drop the step. The prototype was written before ADR 0009 and its original
version-2 note is superseded by the allocation rule above. `supportsKeyboardPress(version)` is the
smallest useful capability check; a full negotiation mechanism is not justified by one action.

What was not prototyped, and why: the Actor-side focus verification, trusted key dispatch and
timeline event need an accepted ADR first, and a real browser qualification (TodoMVC) would run
model-free but is another protocol version. The measured cost is small; the compatibility risk
is the reason to wait.

## Disposition

Research documented; the safety contract is prototyped in isolation, with no protocol change and
nothing integrated into the Actor. Promote it only when this record is accepted and the next free
schema version is assigned; the finding stays recorded as a known limitation of the current
protocol.
