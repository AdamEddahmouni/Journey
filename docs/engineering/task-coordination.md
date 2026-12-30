# Task coordination and ownership

A lightweight way to run several workstreams at once without losing track of who owns what, which revision
a change was built on, and what "done" means. It applies to humans and coding agents. It adds no runtime
dependency and no external service: records are plain JSON or Markdown kept with the work, outside tracked
public branches when they contain private material.

For the change lifecycle itself see [development-workflow.md](development-workflow.md). For the risk
classes and required evidence see the same document.

## States

Each active task is in exactly one state. Moving to a later state needs the evidence named beside it.

| State       | Meaning                                                                                         | Exit evidence                                                    |
| ----------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `Proposed`  | Idea recorded; outcome and owner may be unclear.                                                | Named outcome and scope.                                         |
| `Ready`     | Outcome, acceptance criteria, base SHA and required tests are written; no one is editing yet.   | An owner and a branch/worktree.                                  |
| `Active`    | Implementation is in progress by the owner.                                                     | A pushed commit and PR-ready diff.                               |
| `Review`    | Owner work is complete; CI and an independent reviewer are evaluating the exact head SHA.       | Review result on that SHA; checks passing or failures explained. |
| `Merged`    | Change is on the destination branch.                                                            | Merge commit or squash SHA.                                      |
| `Qualified` | The merged revision has evidence for the affected behavior, on the platforms named in the task. | Evidence link and commands.                                      |
| `Released`  | Qualified revision is in a published artifact or tag.                                           | Release identifier and digest.                                   |
| `Blocked`   | Cannot progress now.                                                                            | Concrete blocker, owner and revisit condition.                   |
| `Deferred`  | Deliberately not doing it now.                                                                  | Reason and revisit condition.                                    |

`Blocked` and `Deferred` are not silent parking places: without a reason and a revisit condition the record is
incomplete. A merged change is not automatically qualified or released.

## Task record

Keep one compact record per active task. A JSON file per task, or an array of the same objects in one private
ledger, is enough. Do not put private records or internal references in the public repository.

```json
{
  "id": "TASK-2026-12-29-actor-ambiguity",
  "outcome": "Ambiguous replay targets stop the run with a typed terminal error and never click.",
  "motivation": "PR #214 CI failure and ambiguous paused/terminated semantics.",
  "owner": "agent-actor",
  "reviewer": "independent reviewer or unassigned",
  "class": "standard",
  "baseSha": "c0998e0242278878d9c67db65539384cd9263061",
  "headSha": "696cf79b6214f21a1d342f9194704c324d68d784",
  "branch": "fix/actor-ambiguity-contract",
  "worktree": "isolated checkout outside the main tree",
  "claimedPaths": [
    "packages/core/src/actor",
    "apps/cli/src/ci.test.ts",
    "tests/integration",
    "docs/usage"
  ],
  "dependsOn": ["PR #214"],
  "acceptance": [
    "Typed error code and message",
    "Zero clicks on ambiguous target",
    "CLI exit code 1"
  ],
  "requiredTests": ["pnpm verify", "focused real-browser replay tests"],
  "risks": ["error-message compatibility"],
  "evidence": "PR #243; verification recorded on the PR",
  "status": "Review",
  "nextSafeAction": "Re-qualify on the Node matrix after #214 lands."
}
```

Field notes:

- `id` - stable within the campaign; date prefix keeps it sortable.
- `outcome` - user-visible or operator-visible result, not an implementation step.
- `motivation` - reproduction, issue or failing check that justifies the work.
- `owner` / `reviewer` - one writer, one independent reviewer. The owner never fills in their own work as
  independently reviewed; "unassigned" is honest.
- `class` - trivial, standard, significant, critical or release, from `development-workflow.md`.
- `baseSha` / `headSha` - exact commits; the reviewer evaluates `headSha`, and a moved head needs re-review.
- `claimedPaths` - files or modules the owner will write. Shared surfaces need explicit coordination.
- `dependsOn` - PRs, tasks or branches that must land first; note competing PRs that touch the same surface.
- `evidence` - commands with versions and actual results, or a link to where they are recorded.
- `nextSafeAction` - the smallest next step someone can take without re-discovering context.

## Ownership and shared surfaces

- One writer per worktree and per task. Separate tasks use separate branches and worktrees.
- Only one integration coordinator merges or pushes shared integration branches and resolves cross-task
  conflicts.
- These surfaces are shared: Studio app routes and UI, CLI command registration, protocol schemas, shared
  package entry points, dependency lockfiles, generated documentation (`docs/README.md`, engineering index,
  release status), release manifests and CI workflows. Claim them in the task record before editing; if two
  active tasks need the same surface, sequence them or split the change.
- A task that changes a dependency lockfile should not run in parallel with another lockfile change.
- If a task must be split, every extracted piece keeps a link to its source branch and commit so authorship
  and evidence are preserved.

## Parallel work limits

Start small: at most four `Active` tasks and two tasks waiting in `Review`, with one integration coordinator.
Raise concurrency only when review and verification capacity can keep up with it. Prefer one reviewable
change over a deep stack of dependent PRs; when a stack is unavoidable, base each follow-up on its parent
branch and say so in the PR body.

## Integration sequencing and verified pushes

- One integration owner merges lane branches in dependency order and resolves shared-file conflicts
  centrally. Record the order and the exact source and destination SHAs in the campaign ledger.
- After a squash merge replaces an integration branch, do not rewrite shared lane branches. Record
  ancestry with `git merge -s ours <destination>` when the lane tree already contains the merged
  destination tree, or transplant unique commits onto a fresh branch. Confirm the lane tree is
  unchanged before pushing. Never force-push a shared branch.
- Every push needs a verified source commit and destination branch. Check the workspace `HEAD`
  equals the intended SHA, push, then query the remote independently with `git ls-remote` and compare
  the returned SHA. Restore the integration checkout only after the match is recorded.
- Run lane tests and the combined qualification suite on the integrated head. Passing lanes do not
  prove that their interaction is correct; test the combined behaviors explicitly and keep
  individual, integrated, merged and released states separate.
- Record benchmark evidence with workload, environment, warm-up rules and paired repeated results
  (medians and variability), not single-run claims. Keep superseded PRs and provider branches in a
  reconciliation register with the exact commit and evidence that replaces them.
- Verify release identity after merge: commit, tree, rebuilt artifact digest and CI checks on the
  merged commit. Do not tag or publish without separate authorization.

## Handoff and resumption

Before pausing or handing off, update the record with the current `headSha`, what ran and its result, what was
not checked, open risks and the `nextSafeAction`. A resumed session reads the records first instead of
repeating discovery. When a task reaches `Merged`, `Qualified` or `Released`, replace the head SHA with the
merge, qualification or release identifier so the trail stays reproducible.
