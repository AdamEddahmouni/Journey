# Development workflow

The default way work moves through Journey, from intake to closed issue. It is risk-proportionate: a typo
does not need a design document, and a change to the browser safety boundary does not ship on a checklist
alone. For ownership, states and records when several tasks run in parallel, see
[task-coordination.md](task-coordination.md).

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

- Work on a short-lived branch from `main` (or from the parent branch for a stacked PR; see §5):
  `<type>/<short-slug>` such as `fix/scroll-target` or `docs/contributing-guide`.
- One branch, one purpose. Rebase on its base branch (`main`, or the parent branch while stacked) rather
  than merging the base into the branch when possible.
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

A useful PR is small, explained and evidenced. One PR delivers one reviewable outcome: a behavior a
reviewer can describe in one sentence, test, and revert without taking unrelated work with it.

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
- Keep the diff reviewable; use the split and stack rules below.
- Request review only when CI is green and your own review is done.

### Splitting work into PRs

Split before coding, when the outcome is still easy to reshape. List the outcomes first, then group them
into PRs that can land in order. A PR is the right size when a reviewer can read it in one sitting and
state what it changes without joining unrelated goals with "and".

Size guide (soft limits, excluding tests, docs, generated files and lockfiles):

- Aim for one behavior slice: about 400-600 changed lines or 15 changed files.
- Above about 800 changed lines or 25 changed files, split unless the change is one atomic contract
  migration, a security fix or a mechanical rename. Explain the exception in the PR body.
- Many small commits or a long body do not make a large diff easier to review. The number of outcomes
  matters more than the commit history.

Split by outcome, not by file type:

- Separate behavior-preserving refactors from behavior changes. Land the refactor first when it makes
  the behavior PR smaller; otherwise keep it out.
- Put tests and docs for an outcome in the same PR. Never leave tests, documentation or a required
  consumer for an earlier slice to a later PR.
- Keep unrelated fixes, dependency upgrades, formatting and cleanup out of a feature PR.
- Keep protocol, server and UI changes together when they form one end-to-end slice that can land
  safely. Split them only when the earlier PR is independently valid, tested and green on its base,
  such as an additive protocol field with validation tests or a new shared helper with its first
  caller.
- A follow-up that changes the outcome or adds hardening after review is a new PR. Small review fixes
  stay in the current PR and need a fresh review on the new head.

Ask these questions before opening a PR:

- Can the title name one outcome without "and"?
- Could this PR be reverted without removing a different behavior?
- Does its base branch build and pass its checks with this PR alone?
- Are there unrelated files or mechanical edits that belong in another PR?
- If the diff crosses the size guide, what is the split plan or why can it not be split?

If the answer reveals a second outcome, split it. If work grows past the size guide while a PR is open,
stop adding to it, list the remaining slices, and open a follow-up from the last green commit.

### Stacks

Stacking is for slices that cannot land independently yet, not for parking an entire campaign in one
chain. Prefer a vertical slice that merges to the target branch; use a stack only when a later slice
depends on an earlier one.

- Keep a chain to at most three open PRs. If more slices remain, land the foundation in the first PR,
  then open independent PRs against the target branch as they become possible. Do not build a chain of
  one PR per adapter, fixture or file.
- Base each child on its parent branch and set the PR base to that parent branch. The PR body must name
  the parent PR, the review order and what is included in this slice.
- Each PR in a stack contains only its own delta, is green on its base, and keeps the base branch
  releasable. Never defer the tests, documentation or required wiring for an earlier slice to a later
  PR.
- Write the PR body for the slice, not for the whole stack. Do not paste cumulative history, checks or
  limits from parent PRs into children; link the parent and state the evidence for the current head.
- When a parent merges, retarget its child to the parent's target and rebase it before more work. If a
  stack changes base branches mid-review, note the new base in the PR body and re-run checks.
- A campaign that needs an integration branch uses small lane PRs into that branch and one integration
  PR to the target. The integration PR integrates already-reviewed lanes and carries the combined
  qualification; it is not where new features are developed. When a consolidated PR replaces a stack,
  mark the old PRs as superseded with a link to the replacement and close them once the replacement is
  confirmed.

Example stack note for a PR body:

```text
Parent: #123 (feat/render-cache) -> this PR -> #125
Review order: #123, then this PR
In this PR: cache eviction and its tests
Not in this PR: clip export UI (#125)
```

### Splitting an existing PR or stack

When an open PR or stack is already past this guide, freeze it and split it into new branches instead of
continuing to add commits or rewriting a shared branch under review.

1. Stop adding commits to the old branch, except fixes needed to keep its current head green.
2. List the distinct outcomes in dependency order. Start with the smallest slice that can land on its own
   with its tests and docs.
3. Create a new branch from the PR's target branch (or from the parent branch for a follow-up). Take
   only that slice's commits or hunks, using `git cherry-pick` or a new commit. Do not carry unrelated
   changes or force-push the old branch.
4. Run the checks for the new slice and open a PR using the stack note above. Retarget any existing
   children onto the new branch and rebase them before more work.
5. Mark the replaced PR or stack as superseded with a link to the new PR, update the task records, and
   close it once the replacement is confirmed. Keep links to the original branch and evidence.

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
