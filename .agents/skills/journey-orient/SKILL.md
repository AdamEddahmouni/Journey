---
name: journey-orient
description: Get oriented in the Journey repository before changing anything - find the package that owns the behavior, the docs that describe it, the tests that protect it and the commands that exercise it. Use at the start of a task in an unfamiliar area, when asked "where does X live" or "how does Journey work", or before planning a non-trivial change.
---

# Journey orientation

Goal: leave with a one-paragraph map of the area - packages, entry point, tests, command - not a full read
of the repository.

1. Read `AGENTS.md` (canonical rules) and, for anything non-trivial,
   `docs/engineering/development-workflow.md`.
2. Identify the owning area from `AGENTS.md` or `docs/architecture/overview.md`.
3. Read the entry point for that area, then the module's `*.test.ts`:
   - `packages/<pkg>/src/index.ts` (engine and protocol)
   - `apps/cli/src/bin.ts` (CLI executable)
   - `apps/studio/src/main.tsx` (Studio UI) or `apps/studio/server/app.ts` (Studio API)
4. Trace one example end to end - a test in `tests/integration` or `tests/e2e` is the fastest path.
5. Check history for the area: `git log --oneline -10 -- <path>`.
6. Check the environment after `pnpm install && pnpm build`: `git status`, and `pnpm journey doctor`
   when browser or FFmpeg behavior matters.

Then state the orientation: owning area, data in and out, tests, the command that exercises it, and
anything risky or undocumented. If the area has no tests, say so before proposing changes.
