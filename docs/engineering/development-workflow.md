# Development workflow

The default way work moves through Journey, from intake to closed issue. It is risk-proportionate: a typo
does not need a design document, and a change to the browser safety boundary does not ship on a checklist
alone.

## 1. Task classes

Pick the class at intake and re-check it if scope grows. When in doubt, take the higher class.

| Class           | Examples                                                                                                             | Required evidence                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Trivial**     | Typo, broken link, comment fix, formatting-only change                                                               | The change itself; `pnpm format:check` (or `pnpm exec prettier --check <file>`).                                                     |
| **Standard**    | Ordinary bug fix, focused feature, docs improvement, small test addition                                             | `pnpm verify` green; a test for the behavior; PR description with what/why.                                                          |
| **Significant** | Major internal refactor, discovery/planning change, new rendering capability, protocol change                        | A short design note (issue or PR section): problem, options, decision, acceptance criteria; before/after evidence; deeper review.    |
| **Critical**    | Browser security boundary, protocol compatibility, authentication, sensitive data, CI security, privileged execution | Maintainer authorization before starting; risk assessment; targeted security tests or a written manual analysis; independent review. |
| **Release**     | Version tag, changelog, published artifact                                                                           | Full release checklist in [release-and-maintenance.md](release-and-maintenance.md); explicit maintainer sign-off.                    |

Protocol note: an additive, backward-compatible change is significant; anything that can break an existing
project file or client is critical.

## 2. The standard sequence

1. **Intake** - read the issue, reproduce the problem or understand the request. Ask when the goal is ambiguous.
2. **Scope** - decide what is in and out. Name the task class.
3. **Inspect** - read the existing code, tests and docs before designing. Search for a solution that already exists.
4. **Research** - only when the decision is not obvious; follow the build-versus-reuse policy
   ([engineering-standard.md §6](engineering-standard.md#6-build-versus-reuse)).
5. **Design** - choose the simplest justified solution. Significant work records the alternative and why it lost.
6. **Acceptance criteria** - write what "done" means and how it will be validated.
7. **Implement** - on an isolated branch, in small coherent commits.
8. **Validate** - behavior, regression, edge cases, and the relevant quality dimensions.
9. **Review the diff** - read your own complete diff before asking anyone else to. Remove debug noise.
10. **Resolve findings** - from self-review, CI and reviewers. Re-run the affected checks.
11. **Pull request** - prepare it with context, evidence and known limitations.
12. **Approval** - a maintainer approves. Critical changes need explicit authorization.
13. **Integrate and verify** - merge, then check `main` CI and, for recording-affecting changes, the
    recording qualification.
14. **Close out** - update docs, changelog if user-visible, and the issue. Note follow-up work.

## 3. Branches

- Work on a short-lived branch from `main`, or a declared public integration base for stacked PRs:
  `<type>/<short-slug>` such as `fix/scroll-target` or `docs/contributing-guide`.
- One branch, one purpose. Rebase on the actual PR base rather than merging it into the branch when possible.
- Delete the branch after merge.
- Never rewrite `main` or a shared branch. Force-push only your own feature branch, and never while someone
  else is reviewing it without telling them.

## 4. Commits

- [Conventional Commits](https://www.conventionalcommits.org) are required, matching the repository
  history: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `perf:`, `chore:`, `ci:`, `build:`, `style:`,
  `revert:`. The `commit-msg` hook enforces them with commitlint (`pnpm hooks:install`).
- The scope is optional: `fix(capture): keep the last frame on static pages`.
- Subject: imperative, lowercase, no trailing period. Body: why, not what the diff already shows.
- A breaking change is marked with `!` after the type or scope and explained in a `BREAKING CHANGE:` footer.
- Keep commits coherent. A commit that formats unrelated files or contains a half-finished idea makes
  review and revert harder.
- Reference issues in the body (`Refs #12`, `Fixes #12`). Do not close an issue from a commit that does not
  actually complete it.

## 5. Pull requests

A useful PR is small, explained and evidenced.

**Required**

- A clear, descriptive title (a conventional prefix is recommended, matching history).
- What changed, why, and how it was verified.
- The task class when it is significant or critical.
- Test evidence: the commands run and their real result. Never paste an expected result you did not see.
- Visual evidence for UI or output changes (screenshot, frame, or exported video).
- Security notes when permissions, origins, untrusted input, secrets or dependencies change.
- Backward-compatibility notes for protocol, CLI or project format changes.
- Known limitations and follow-ups.

**Recommended**

- Link the issue.
- Keep the diff reviewable; split unrelated refactors into their own PR.
- Request review only when CI is green and your own review is done.

PRs that are unreviewed agent output, duplicate an existing fix, fail to build, or ignore the issue they
reference may be closed without detailed review.

## 6. Review and merge

- Every non-trivial change gets a review from a maintainer. Critical changes get an independent review
  (a second person, or a scoped read-only agent audit disclosed as such).
- Reviewers check correctness, scope, tests, readability, security and evidence - in that order of
  blocking priority.
- Authors resolve or explicitly decline findings with a reason.
- Merge with **squash** by default so `main` history stays one commit per change; keep a merge commit when
  preserving the individual commits is genuinely useful.
- After merge, confirm `main` CI. Revert first, diagnose second, when a broken main blocks others.

## 7. Issue linkage and hygiene

- Bug reports and feature proposals use the issue templates.
- A feature PR should exist only for an accepted proposal or an explicitly invited change; open an issue first
  when the direction is uncertain.
- `good first issue` means scoped, self-contained and documented - not merely easy-looking.
- Keep `main` releasable at all times. Large work that cannot land incrementally behind an unchanged contract
  is a design smell, not a reason to break `main`.

## 8. Evidence honesty

- Do not claim a check passed unless it ran in this session or the evidence is linked.
- If a browser, encoder or platform is unavailable, say so and mark the item unverified.
- A skipped test is a skipped test: report it, do not count it as passing.
- Simulations are labeled as simulations.

## Parallel work on an integration candidate

Use short-lived branches and narrowly scoped draft PRs. Establish a reviewed integration base before
assigning dependent features, and target the declared integration branch until its own upstream PR
is ready. Independent dependency and maintenance updates can still target `main` directly.

Recommended independent lanes include outcome planning, cinematography, regeneration, Studio,
performance, CI, qualification fixtures and documentation. Keep experimental browser and external
rendering research separate from production defaults. Each lane owns its changed files, tests and
exact-head evidence; the integrator owns merge order and combined verification. Do not count a lane
as qualified when its external dependency or fresh-run evidence is missing.
