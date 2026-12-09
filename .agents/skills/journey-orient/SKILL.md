---
name: journey-orient
description: Get oriented in the Journey repository before changing anything - find the package that owns the behavior, the docs that describe it, the tests that protect it and the commands that exercise it. Use at the start of a task in an unfamiliar area, when asked "where does X live" or "how does Journey work", or before planning a non-trivial change.
---

# Journey orientation

Goal: leave with a one-paragraph map of the area - packages, entry point, tests, command - not a full read
of the repository.

1. Read `AGENTS.md` (canonical rules) and, for anything non-trivial,
   `docs/engineering/development-workflow.md` (task classes and the change sequence).
2. Identify the owning package from the layout:
   - `packages/protocol` - action and project schema, validation.
   - `packages/core` - engine modules: `explorer`, `director`, `actor`, `motion`, `capture`, `replay`, `safety`.
   - `apps/cli` - the `journey` command. `apps/studio` - UI plus loopback API.
   - `tests/` - fixtures, integration and E2E tests.
3. Read the owning package's entry point (`src/index.ts`) and the module's `*.test.ts`. Read
   `docs/architecture/overview.md` for the data flow; `docs/product/mvp-spec.md` for the product contract.
4. Trace one example end to end - a test in `tests/integration` or `tests/e2e` is the fastest path.
5. Check history for the area: `git log --oneline -10 -- <path>` and `git log -p -1 -- <path>`.
6. Check the working environment: `git status`, `pnpm journey doctor` when browser/FFmpeg behavior matters.

Then state the orientation: owning package, data in/out, tests, command to exercise it, and anything that
looks risky or undocumented. If the area is not covered by tests, say so before proposing changes.
