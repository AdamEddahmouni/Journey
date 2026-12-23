# 0007 - Desktop agent OS automation

- Status: proposed
- Date: 2026-12-22
- Supersedes: none (revises invariant 1 of the architecture overview)
- Superseded by: none

## Context

The architecture overview states that the protocol is closed: "no arbitrary code execution,
uploads or OS automation", and that destructive and purchase actions are blocked by default.
Those invariants made the browser pipeline trustworthy: the worst a plan can do is navigate
approved origins and interact with a page.

The agent program ([agent-master-plan.md](../engineering/agent-master-plan.md)) requires the
opposite surface: real mouse, keyboard and window actions in any application. Unlike a browser,
the operating system gives no origin boundary around the actions, so the safety has to come from
the action model, the policy and the user's confirmation instead of from a sandbox.

The foundation exists: a closed action set, a validator, a policy engine with explicit risk
classes, and a journal that records what was decided.

## Decision

OS automation is permitted **only** inside the agent action set, as typed actions that the
protocol validates and the policy engine gates. The Journey project schema and the browser
pipeline remain closed.

Specifically:

- Desktop actions are the four kinds in `packages/protocol/src/agent`: `pointer`, `keys`,
  `window` and `waitFor`. Nothing outside that set can be executed.
- Every action passes `agentActionSchema` and `decidePolicy` before dispatch. Model output never
  reaches an OS API directly.
- Consequential actions require confirmation; unattended sessions deny them.
- Application identity is a name, never a filesystem path. There is no shell and no arbitrary
  code.
- The overlay is excluded from capture, and screen and microphone media are ephemeral by
  default.

## Consequences

- Easier: one validated path for desktop actions, testable without an operating system through
  the fake desktop; the journal gives an audit trail for every decision.
- Harder: the OS has no sandbox for us. Prompt injection through on-screen content, secure
  desktops, elevated windows and misclassification are real risks. The policy is a mitigation,
  not a sandbox guarantee, and the documentation must say so.
- Revisit: when desktop actions enter a Journey project (`schemaVersion` 2, milestone M3), and
  when autonomy per application is offered (explicit opt-in only).
