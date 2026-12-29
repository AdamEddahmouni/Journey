# Contributor onboarding and project board

> Status: **current** · Last reviewed 2026-12-28

This page is the one-screen view a new contributor needs: what is planned, where to start, how to
claim work, how to get a first pull request merged and how contributions are recognized. It
supplements [CONTRIBUTING.md](../../CONTRIBUTING.md) and the
[roadmap execution ledger](roadmap-execution-ledger.md).

## Roadmap at a glance

| Horizon      | Themes                                                                                                                                                                          | Canonical tracking                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **Now**      | Release integrity and one-candidate publishing; first-run demo and doctor; drift baselines; project format compatibility; contributor paths; session privacy and CI integration | Ledger workstreams A, B, C, D, H, K, L, Q, S with baseline `done`/`partial` |
| **Next**     | Planning transparency, explorer robustness, incremental caching, Studio recovery, browser and viewport coverage, media decode checks, captions, templates                       | Ledger workstreams F, G, I, J, M, N, O, P                                   |
| **Later**    | Artifact caching at scale, multi-format capture, self-hosted examples, release authority growth                                                                                 | Ledger `open` items with no blocking external dependency                    |
| **Deferred** | Suggestions, IDE extension, plugin ABI, desktop-shell revisit, hosted rendering, telemetry                                                                                      | Ledger workstream T (needs named user demand)                               |
| **Blocked**  | Private-cloud reconciliation, macOS/Windows/ARM64 hardware, screen reader passes, Blood benchmarks                                                                              | Ledger workstreams E, J6, M2–M4, N6, R1/R5/R6, Q5                           |

One canonical issue or pull request tracks each deliverable; the ledger row is the evidence map.
Issue #166 (the public roadmap thread) should be refreshed from this table when a maintainer with
GitHub access edits the live issue and pins it; that live verification could not be done from the
offline workspace used for the 28 December 2026 pass.

## Starter tasks

| Task                                                        | Input / files                                             | Smallest check                                                  | Expected output                                           | Reviewer          |
| ----------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------- | ----------------- |
| Add a regression fixture case to the protocol edge corpus   | `packages/protocol/fixtures/edge-cases/manifest.json`     | `pnpm exec vitest run packages/protocol/src/migrations.test.ts` | New fixture accepted or rejected with the documented code | protocol engineer |
| Document one troubleshooting entry with a real error string | `docs/usage/troubleshooting.md`                           | `pnpm check:docs`                                               | Entry with symptom, cause, fix and link                   | maintainer        |
| Add a CLI help option row if one is missing                 | `docs/usage/cli-reference.md`, `apps/cli/src/commands.ts` | `pnpm exec vitest run scripts/cli-help.test.mjs`                | Help snapshot and table match                             | CLI engineer      |
| Add a redaction pattern with synthetic fixtures             | `packages/core/src/secret-scan.ts` + its test             | `pnpm exec vitest run packages/core/src/secret-scan.test.ts`    | Pattern, redaction test, no real secret in the fixture    | security engineer |
| Add a drift mask example to the cookbook                    | `docs/usage/cookbook.md`                                  | `pnpm check:docs`                                               | Copy-pasteable recipe using existing CLI options          | core engineer     |

Good starter tasks have a named input, the file to change, one small check, the expected output
and a reviewer, as in the table. Keep a starter task under one day of work.

## Claiming and releasing work

1. Comment on the issue that you are taking it, with the approach in two or three sentences.
2. A maintainer assigns the issue and adds the `claimed` label; the ledger owner column is not a
   reservation.
3. If a claimed task has no update for 14 days and the contributor does not respond to one
   reminder within 7 days, a maintainer releases the claim and says so on the issue. Work already
   pushed on a branch keeps its authorship.
4. Compatibility reports and bug reports are **never** auto-closed for age. They close only when a
   fix ships, a maintainer confirms the report is unreproducible with a stated reason, or the
   reporter asks.
5. If you must drop a task, say so on the issue; a short note is enough and no explanation is owed.

## Two paths to a first pull request

**Docs-only path** (no browser build needed):

```sh
pnpm install --frozen-lockfile
pnpm check:docs
pnpm exec vitest run scripts/docs.test.mjs
```

Expected time on the Linux cloud VM used for the December 2026 pass: a few seconds for the two
doc checks after install. Edit a page, register a new page in `docs/manifest.json`, run
`pnpm docs:sync`, then repeat the checks.

**Browser-fixture path** (run one browser test without recording a video):

```sh
pnpm install --frozen-lockfile
pnpm --filter @journey/core exec playwright install chromium
pnpm exec vitest run tests/integration/discover-plan.test.ts
```

The same VM ran that single browser test file in about half a minute including browser start.
Do not run the whole browser suite for a docs fix. The full list is in
[CONTRIBUTING.md](../../CONTRIBUTING.md).

## Two-minute pull request walkthrough

1. Reproduce the failing fixture or missing behaviour with the smallest command; copy the failure.
2. Branch from the current default branch and make one focused change.
3. Add or update the smallest test beside the changed code (unit test first; a browser fixture only
   when the change needs a browser).
4. Run that one test file, then `pnpm format:check` and `pnpm lint` for files you touched.
5. Commit with a Conventional Commit subject, for example `fix(cli): keep exit code on missing baseline`.
6. Open the pull request. The title must follow the same form as the squash subject and should
   describe the result, not the process (`docs: add cookbook recipe for drift baselines`).
7. Fill the template: what changed, why, how you checked it, and what you could not check. Request
   a review from the owner in the starter table or the ledger.
8. Keep the branch current with the default branch; a maintainer merges when required checks pass
   and one review approves.

## Triage, review and recognition

- Maintainer target while coverage is available: first response within two working days and a
  review decision within five working days. When coverage is unavailable, the issue or pull
  request says so and gives the next expected date instead of staying silent.
- Weekly triage looks at new issues, unlabeled bugs, stale review requests and released claims.
- Recognition covers code, docs, fixtures, reproductions, translations, accessibility notes,
  reviews and community answers. Release notes name every contributor kind.
- Promotion from a fork or another repository keeps the original author's commits and trailers.
  Shadow reviews pair a new reviewer with an experienced one before review rights are granted.
