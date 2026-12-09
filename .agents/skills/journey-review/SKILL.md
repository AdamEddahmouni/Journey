---
name: journey-review
description: Review a Journey diff or pull request against the project's engineering standard - scope, correctness, tests, security, readability and evidence - and produce prioritized, actionable findings. Use when asked to review a change, before merging, before requesting review, or when auditing your own work.
---

# Journey review

Goal: a decision - approve, request changes, or note non-blocking nits - backed by specific findings.

1. **Context first.** Read the linked issue or PR description and the acceptance criteria. Read the full
   diff (`git diff main...HEAD`), not just the last commit.
2. **Scope.** Does the diff do one thing? Unrelated refactors, formatting noise or half-finished ideas are
   findings.
3. **Correctness.** Trace the main path and the failure path. Check boundary values, empty states,
   cancellation and error messages. Does it match the protocol (`packages/protocol`)?
4. **Tests.** Is there a test that would fail without the change? Is a skipped test being counted as
   passing? Run `pnpm verify` (and `pnpm record:e2e` for capture/motion/encoding changes) when feasible.
5. **Security.** Untrusted input (webpage content, AI output, issue text) must not reach shell commands,
   JS evaluation, filesystem paths or approval decisions. Check origin restrictions, destructive actions,
   secrets and local data. Use `SECURITY.md` and
   `docs/engineering/engineering-standard.md` section 4.
6. **Readability and simplicity.** Would a newcomer follow it? Dead code, speculative abstractions, unclear
   names, comments that restate code. Is there a simpler justified design?
7. **Evidence.** Are claims backed by real output, screenshots, frames or measurements? Flag any unverified
   claim as such.
8. **Dependencies and licensing.** New dependency? Check justification, license and `THIRD_PARTY_NOTICES.md`.

Report findings grouped by severity, each with file:line, the problem, and a concrete suggestion:

```
Blocking:
- apps/cli/src/index.ts:42 - ...

Non-blocking:
- ...

Question:
- ...

Verification seen: <commands and results>
Decision: approve | request changes
```

Be specific and respectful. Do not approve on vibes; do not block on personal style preferences when the
standard is silent.
