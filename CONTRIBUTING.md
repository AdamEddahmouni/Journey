# Contributing to Journey

Thanks for helping. Journey turns real websites into cinematic, repeatable product demonstrations, and it
is built to stay understandable by one maintainer and many contributors - human or AI-assisted.

You do **not** need an AI agent, a subscription or any proprietary tool to contribute. A terminal, Node and
curiosity are enough.

## Code of conduct

Be decent. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). For security reports, use [SECURITY.md](SECURITY.md),
never a public issue.

## Ways to contribute

- Report a bug with the issue template (include version, environment, steps, logs).
- Propose a feature, or improve the docs, examples or website.
- Pick a `good first issue` or a `help wanted` issue ([contributor progression](docs/engineering/contributor-progression.md)).
- Improve a demonstration, add a fixture, or write tests.
- Review a pull request.

For anything larger than a small fix, **open an issue first**. It saves you from building something the
project will not merge. Significant design work should follow the
[RFC and ADR process](docs/engineering/rfc-and-adr-process.md). **Release and qualification state**
are authoritative in [`docs/releases.json`](docs/releases.json) and the generated
[repository status](docs/engineering/status.md) — not hard-coded version sentences in this file.
The [roadmap](docs/product/roadmap.md), [CHANGELOG.md](CHANGELOG.md), and issue tracker carry open
work; per-release notes under `docs/release/` are snapshots for a named cut.

## Set up

Prerequisites:

- **Node.js 22.13+, 24 or 26** (LTS lines only; 26 recommended) and **pnpm 11+**
- **FFmpeg** (with `ffprobe`) on `PATH` - needed to record and export video
- A supported OS: Windows 11 (x64) and Linux (x64, WSL2 Ubuntu, with FFmpeg) are qualified; macOS, ARM64 and native Linux are not. On Linux, add `--with-deps` to the Playwright install (CI does). The experimental desktop agent is Windows-only in the CLI.

```sh
git clone https://github.com/AdamEddahmouni/Journey
cd Journey
pnpm install
pnpm build
pnpm --filter @journey/core exec playwright install chromium
pnpm journey doctor
```

Optional: `pnpm hooks:install` runs the formatting and documentation checks before each commit.

## Commands

| Command                      | What it does                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| `pnpm build`                 | Build all workspace packages                                                                            |
| `pnpm lint`                  | ESLint                                                                                                  |
| `pnpm format`                | Prettier write; `format:check` verifies without writing                                                 |
| `pnpm typecheck`             | Strict TypeScript across the workspace                                                                  |
| `pnpm test`                  | Vitest unit and browser projects: engine, CLI, Studio API/UI, desktop and script tests                  |
| `pnpm record:e2e`            | Opt-in full recording pipeline (Chromium + FFmpeg, about a minute)                                      |
| `pnpm record:e2e:keep`       | Same, keeping the video and frames under `artifacts/e2e/`                                               |
| `pnpm check:overlay-capture` | Windows: live overlay exclusion check for DXGI and GDI capture                                          |
| `pnpm verify`                | Local verify gate: build, lint, format, docs, typecheck and tests (same core gate as the CI verify job) |
| `pnpm check:links`           | Verify local Markdown links and heading anchors resolve                                                 |
| `pnpm check:docs`            | Validate release data, document classification, ADR metadata, CLI docs, indexes and links               |
| `pnpm check:site`            | Check the local website at desktop, mobile and narrow widths (starts a temporary local server)          |
| `pnpm docs:sync`             | Regenerate the generated documentation sections                                                         |
| `pnpm release:check`         | Verify every version source agrees                                                                      |
| `pnpm hooks:install`         | Use the repository git hooks for this checkout                                                          |
| `pnpm journey ...`           | Run the CLI from the repo root (`doctor`, `plan`, `record`, ...)                                        |
| `pnpm studio`                | Studio UI with hot reload; needs `pnpm journey studio` for the API                                      |

Run `pnpm verify` before opening a pull request. CI also runs the Windows helper and website checks.
On `main` and manual dispatch, the recording job runs the shared media qualification workflow. On
pull requests the `Media qualification` gate always reports, runs it when media paths change, and
is required on `main` before merge. See
[What CI runs](docs/engineering/tooling.md#3-what-ci-runs) for triggers, artifacts and all required
checks. If you changed the capture, motion, compositor or encoder path, also run `pnpm record:e2e`
and watch the result.

## Make a change

1. Open or find an issue and say you are taking it (for anything non-trivial).
2. Branch from `main` (or from the parent branch for a stacked PR): `git switch -c fix/short-slug`. If
   the work needs several PRs, split it by outcome before coding; see
   [splitting and stacking PRs](docs/engineering/development-workflow.md#splitting-work-into-prs).
3. Implement the smallest correct change. Add a test that protects the behavior.
4. Run `pnpm verify` (and `pnpm record:e2e` when relevant).
5. Read your own full diff. Remove debug output and unrelated edits.
6. Commit with a conventional message (`fix:`, `feat:`, `docs:`, `test:`, `chore:` ...).
7. Open a pull request using the template: what, why, how you verified it, and screenshots or video for
   visible changes.

Reviewers look for correctness, scope, tests, readability and honest evidence. Keep the PR focused - one
outcome per PR. See [docs/engineering](docs/engineering/README.md) for the full standard, workflow and
procedures.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org) are required. The `commit-msg` hook checks them with commitlint once `pnpm hooks:install` has run:

```
feat(capture): keep the final frame when the page is static
docs: explain the recording qualification command
fix(protocol)!: rename the step timeout field
```

- Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore`, `ci`, `build`, `style`, `revert`.
- The scope is optional: `fix(capture): ...`.
- Subject in the imperative, lowercase, no trailing period. Put the reason in the body, reference issues
  (`Fixes #12`).
- A breaking change is marked with `!` after the type or scope and explained in a `BREAKING CHANGE:` footer.
- Merge and revert commits are exempt.

## Pull request expectations

- Keep each PR to one outcome and the size guide in
  [development-workflow.md §5](docs/engineering/development-workflow.md#5-pull-requests). Split
  refactors, cleanup, unrelated fixes and follow-up features into their own PRs.
- If a PR is stacked, follow [development-workflow.md §5](docs/engineering/development-workflow.md#5-pull-requests)
  for the stack-depth limit and base rules. Name the parent PR, review order and out-of-scope slices in
  the body.
- CI must be green; a red PR is not ready for review.
- The PR title follows the commit convention - it becomes the squash commit message. The Conventional Commits GitHub Actions check uses commitlint on the title, including title edits. Keep breaking-change footers in the squash commit body.
- Explain how you tested it - real command output, not a description of intent.
- New protocol actions or fields start in `packages/protocol` with validation and tests.
- Update docs when behavior or commands change.
- Do not commit secrets, personal data or generated media (`artifacts/` is ignored).
- Backward compatibility matters: the project file format and CLI are contracts.

## AI-assisted contributions

The consolidated policy is [docs/engineering/ai-contribution-policy.md](docs/engineering/ai-contribution-policy.md).
AI assistance is welcome. The responsibility is yours, not the model's:

- Understand every line you submit and be able to answer review questions about it.
- Verify the behavior yourself; do not trust an agent's claim that tests pass.
- Disclose significant agent involvement in the PR description if it helps review (for example,
  "generated with <agent>, reviewed and tested by me").
- Ensure you have the rights to the code you submit and that it contains no copied incompatible material.
- Low-quality, unreviewed agent output may be closed without detailed review.

You never have to reveal private agent conversations or use a particular agent to contribute.

## Licensing

Journey is licensed under the [Apache License 2.0](LICENSE), with attribution notices in
[NOTICE](NOTICE). Machine-readable licensing is in [REUSE.toml](REUSE.toml) and
[LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt). Run `reuse lint` after changing licenses or annotations.
No CLA or DCO is required: by submitting a contribution you agree it is provided
under the license (Apache-2.0 section 5), the same terms as the project itself.

## Getting stuck

Open a discussion or an issue. Include the command, the full error and your environment - that is usually
enough for someone to help.
