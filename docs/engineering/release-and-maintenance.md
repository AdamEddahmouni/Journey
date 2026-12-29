# Release and maintenance

How Journey is versioned, released, repaired and kept healthy between releases. Releases are a
maintainer-only activity and always require explicit authorization.

## Versioning

- [Semantic Versioning](https://semver.org) for the product (`0.MINOR.PATCH` while pre-1.0).
- The project schema (`demo.journey.json`) is versioned independently (`schemaVersion`). A breaking
  protocol change requires a schema version bump, a migration note and backward-read support where feasible.
- [Keep a Changelog](https://keepachangelog.com) format in `CHANGELOG.md`; the `[Unreleased]` section is
  updated as user-visible work lands, not reconstructed at release time.
- Git tags are annotated (`v0.1.0`) and match the released commit.
- Release state is recorded in [`docs/releases.json`](../releases.json). The current product version
  needs an entry there whose date matches `CHANGELOG.md`; `pnpm check:docs` fails otherwise.

## Release Please

[Release Please](https://github.com/googleapis/release-please) prepares a draft release PR based on
Conventional Commits merged to main. It uses the actual pinned Google action, the root
`.release-please-manifest.json` and `release-please-config.json`. Journey releases as one
version; it does not release its internal workspace packages separately.

- The [Release Please workflow](https://github.com/AdamEddahmouni/Journey/actions/workflows/release-please.yml)
  is manually dispatched on main. It proposes a release PR, not a tag or an npm upload.
- It uses the built-in `GITHUB_TOKEN`. In repository **Settings → Actions → General**, enable
  **Allow GitHub Actions to create and approve pull requests** if needed. Do not grant auto-approval.
- Pull requests opened or updated by the workflow use `GITHUB_TOKEN`. GitHub queues
  `pull_request` workflows on those PRs (`opened`, `synchronize`, `reopened`) in an
  **approval-required** state; a maintainer with write access must choose **Approve workflows to run**
  on the release PR before branch CI (including `conventional-title`) runs. Pushes from the same token
  do **not** start `push` workflows. Public repositories now block new `pull_request_target` workflows
  by default, so `conventional-title` uses `pull_request` like the other checks. To run workflows
  without manual approval, the release PR would need a different credential (for example a GitHub App
  installation token or PAT) — Journey keeps the built-in token so publication stays approval-gated.
- After a release PR merges with `skip-github-release: true`, the workflow relabels merged
  `release-please--branches--main…` pull requests from `autorelease: pending` to `autorelease: tagged`
  so the next Release Please run is not blocked.
- It starts only from a tagged, publicly published stable version whose source record, workspace
  version and manifest agree. For an existing manually prepared candidate, finish that release
  before running Release Please. Never fabricate a tag or a publication record to bootstrap it.
- `feat:` proposes a feature release, `fix:` and `perf:` propose patches, and breaking changes
  (marked with `!` or `BREAKING CHANGE:`) follow the configured pre-1.0 versioning policy.
  The generated [conventional commit history](../release/conventional-history.md) is separate
  from the curated changelog. Review its scope and edit the candidate release notes before approval.
  Local qualification on 2026-12-29 with `release-please@17.13.1` (`release-pr --dry-run --local`
  against synthetic histories on `0.3.0`, a local bare remote and a loopback API stub; no GitHub
  state changed): `feat` proposed `0.4.0`, `fix` proposed `0.3.1`, a docs-only commit proposed
  `0.3.1` because the `docs` changelog section is visible, and `feat!` with `BREAKING CHANGE:`
  proposed `0.4.0`. If docs-only changes should not trigger a release, hide the `docs` section in
  `release-please-config.json` and re-run this qualification.
- The workflow adapts the generated PR to Journey's release registry and docs. Review the draft,
  approve CI if requested, and complete the release procedure below. Tag and publish only after
  the maintainer explicitly authorizes the exact qualified commit. The npm trusted publisher stays
  restricted to `publish-npm.yml`.

Require the `conventional-title` check in **main** branch protection and configure squash merges to use
the PR title and description. This preserves the commit semantics consumed by Release Please.
Do not force-merge a draft release PR or automatically publish on every main push.

## Release procedure

A release is a **release-class** change: every step is checked, and the maintainer signs off. Do the
preparation on a clean branch, starting from a clean working tree.

1. **Scope** - confirm the version and what it contains. No unreviewed work rides along.
2. **Version and changelog** - run `pnpm release:set <version>` to update every workspace manifest,
   `CORE_VERSION` and the README badge in lockstep while keeping an `[Unreleased]` section. Then run
   `pnpm release:cut` to date the release section. Regenerate the lockfile if dependencies moved.
3. **Release notes** - write `docs/release/<version>.md`: what is new, installation, platform
   support, known limitations, troubleshooting, upgrade notes.
4. **Docs and release record** - update README, quick start, changed command docs and the website
   when their claims change. Add a `docs/releases.json` entry for `<version>` with the matching
   changelog date, qualification, notes, evidence, `tag: null` and `githubRelease: false` until
   tagging and publication are approved. Run `pnpm docs:sync`; run `pnpm check:site` when site
   claims change.
5. **Recording qualification** - `pnpm record:e2e` must pass on a machine with Chromium and FFmpeg.
   Inspect the produced MP4 (`ffprobe`: the presentation size, H.264, fps, no audio) and watch a
   sample. If the release does not change capture/motion/encoding, cite the latest recorded
   qualification with its date and commit; a release that changes the pipeline always re-runs it.
6. **Verify and commit** - run `pnpm install --frozen-lockfile` if the lockfile changed, then
   `pnpm release:check` and `pnpm verify`. Read the whole release diff for secrets, artifacts and
   accidental files. Commit the release preparation and run `pnpm verify` again on that exact commit.
   `pnpm check:docs` rejects stale generated docs (run `pnpm docs:sync` instead of editing them) and
   `pnpm release:check` rejects any workspace version mismatch.
7. **Rehearsal** - with a second reviewer, run the rehearsal checklist in the
   [release runbook](../release/release-runbook.md). Record the reviewer, exact commit, candidate
   digest and any exceptions in the release PR or issue.
8. **Local packaging integrity** (when distribution candidates are prepared) - on the exact release
   commit with a clean working tree, run `pnpm package:local`. The script writes candidates under
   `artifacts/packaging/` (gitignored): CLI deployment archive, per-package tarballs, a
   `git archive` source tarball, CycloneDX SBOM (`sbom.cdx.json`), `provenance.json` (version and git
   commit), `SHA256SUMS`, and `inventory.json`. Confirm `pnpm package:verify` passes; optionally pass
   `--commit <sha>` to require a specific revision. Attach the checksum file, SBOM and provenance
   record to the release evidence alongside the binaries. The manual
   [Release candidate (local)](../../.github/workflows/release-candidate.yml) workflow builds the same
   tree on Windows after `pnpm verify`; it does not publish anything.
9. **Tag and validate** - create the annotated `v<version>` tag on the verified release commit and
   push it. Before any publish dispatch, run
   `node scripts/validate-release.mjs --publish --tag v<version> --commit <sha> --main-ref origin/main`
   on the tag checkout; it writes nothing and exits non-zero until every release, tag, ancestry and
   workflow-policy check passes.
10. **Publish** - dispatch the manual npm workflow on the tag with `confirm=publish`; the pack job
    re-runs the release validation. Create the GitHub Release when the maintainer authorizes it.
    Publishing packages or binaries happens only when a distribution mechanism has been approved. Then
    record the tag and publication state in `docs/releases.json`, run `pnpm docs:sync`, confirm
    `pnpm check:docs` passes, and commit the post-release record on `main`.
11. **Post-release verification** - install from the documented instructions in a clean directory and
    run `journey doctor` plus one example. Confirm the GitHub Release and docs links.
12. **Close out** - milestone closure, confirm the empty `[Unreleased]` section is ready for new work,
    and announce where appropriate.

## Local packaging artifacts

`scripts/package-local.mjs` (`pnpm package:local`) is the authoritative local packager. It refuses a
dirty tree, builds from the frozen lockfile, checks the deployed CLI graph against `pnpm list`, collects
third-party license material, and emits:

| Artifact                                 | Purpose                                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| `journey-cli-<version>.tar.gz` or `.zip` | Self-contained CLI deployment with licenses and `deployment-manifest.json`              |
| `journey-<version>-source.tar.gz`        | Tracked source at `HEAD` via `git archive`                                              |
| `tarballs/*.tgz`                         | Per-workspace packages (inspected; forbidden paths rejected)                            |
| `sbom.cdx.json`                          | CycloneDX 1.5 SBOM of the deployed CLI graph (also copied to `artifacts/sbom.cdx.json`) |
| `provenance.json`                        | Product version, full git commit, build timestamp, Node and OS                          |
| `SHA256SUMS` / `inventory.json`          | SHA-256 of every distributable file (archives, brand PNGs, SBOM, provenance)            |
| `package-contents.json`                  | Tarball entry lists for reviewer spot checks                                            |

`pnpm package:verify` (`scripts/verify-package-local.mjs`) checks that `SHA256SUMS` and
`inventory.json` agree, re-hashes every listed file, validates the SBOM metadata version, and confirms
the source archive matches `git archive` at the commit recorded in `provenance.json`. Nothing in this
step publishes or uploads artifacts.

## npm distribution

The `npm package` GitHub Actions workflow builds one `journey-demo` tarball from the selected
revision and qualifies that same file on Linux, Windows and macOS. The installed executable is
`journey`. Internal workspace packages are included in the distribution, while third-party
dependencies are installed by npm.

### First publication and trusted publishing

- Review the initial package in [npm](https://www.npmjs.com/package/journey-demo). If npm staged
  the upload, approve the intended version in your account's Staged Packages tab using 2FA.
  The `0.0.0-stage` placeholder is not an installable Journey release.
- When the next version is ready to publish, open the package's Settings on npm and add a
  GitHub Actions trusted publisher.
- Set organization/user to `AdamEddahmouni`, repository to `Journey`, workflow filename to
  `publish-npm.yml` and environment to `npm`. Enable direct `npm publish` for this workflow.
  No npm token is required. Keep the repository's `npm` environment limited to approved releases.
- Complete the first successful trusted publish within two days of creating the connection.
  If it expires, recreate the trusted publisher before the next attempt.

See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) and
[staged publishing](https://docs.npmjs.com/staged-publishing/) for account-side details.

### Publish an approved version

Complete the release procedure above first. From a clean checkout of the reviewed release commit
on `main`, an authorized maintainer can create and push its version tag and dispatch the workflow.
For a prepared version 0.4.0, for example:

```sh
git tag -a v0.4.0 -m "Journey 0.4.0"
git push origin v0.4.0
gh workflow run publish-npm.yml --repo AdamEddahmouni/Journey --ref v0.4.0 -f confirm=publish
```

GitHub CLI authentication uses `gh auth login` once per device. Alternatively, choose the
version tag in the [npm package workflow](https://github.com/AdamEddahmouni/Journey/actions/workflows/publish-npm.yml)
and enter `publish`. The workflow verifies the tag and its ancestry, builds and tests the
tarball, publishes with scoped OIDC authentication, then checks that the public registry lists
the intended version and the tested tarball's integrity. The stable release tag is `latest`;
prereleases use `next`. A successful upload alone does not prove public availability.

```sh
npm view journey-demo version
npx journey-demo --version
```

If the registry has staged the release, inspect the pending version and approve it with 2FA.
Allow for registry propagation. If the desired version is publicly available but the expected
stable tag still points to the staging placeholder, a maintainer can correct it through npm's
package Versions tab or with `npm dist-tag add journey-demo@<version> latest`. Do not retag an older
release over a newer stable version. A published npm version is immutable; use a new version for
corrections.

## Release validation and candidate provenance

Two small scripts enforce the release boundary without publishing anything:

- `node scripts/verify-distribution.mjs [staged-package-dir]` checks a staged npm distribution before it is
  packed. It refuses a `private` manifest, dependencies on private `@journey/*` workspace packages,
  `workspace:`/`file:`/`link:` ranges, unpinned runtime dependencies, `devDependencies`, missing runtime
  entry files and unrewritten `@journey/*` imports. The npm workflow runs it after `stage-npm.mjs`; the local
  packager applies the same non-portable-range rule to the CLI deployment manifest.
- `node scripts/npm-candidate.mjs record <tarball> <record.json> [--version <v>] [--commit <sha>]` writes the
  single candidate's SHA-256, byte size, version and source commit. `verify` re-checks the artifact against
  that record (and against an expected version/commit). The npm workflow records the tarball once in `pack`,
  verifies the same bytes in every `qualify` OS job, re-verifies digest, version and commit in `publish`
  before running `npm publish`, and verifies again before checking the public registry. A swapped or modified
  artifact therefore fails closed.
- `node scripts/validate-release.mjs [--tag vX.Y.Z] [--commit <sha>] [--main-ref <ref>] [--publish] [--json]`
  validates an approved release tag and manual publish path in validation mode. It checks version lockstep,
  the dated changelog section, release-registry entry, notes and evidence files, the annotated tag, its commit
  and ancestry on `main` (`--publish` also requires a clean tree), and the publish workflow policy (protected
  `npm` environment, explicit `confirm=publish` input on a tag, `id-token: write` scoped to the publish job,
  no stored npm token, pinned actions). It creates no tag and publishes nothing; exit 0 means ready, exit 1
  lists blockers, exit 2 is a usage error.

Recovery exercises for a bad dist-tag, a failed upload, a shipped regression and verifying the previous
pinned install are in the [release runbook](../release/release-runbook.md).

## Release gates at a glance

| Gate                      | Required for every release | Notes                                                                                  |
| ------------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| `pnpm verify` green       | Yes                        | On the exact release commit                                                            |
| Recording qualification   | Yes                        | `pnpm record:e2e`; re-run if the pipeline changed                                      |
| Media inspection          | Yes                        | `ffprobe` + watch the output                                                           |
| Docs current              | Yes                        | README, release notes, changelog, release record                                       |
| Site check                | When site claims change    | `pnpm check:site` (desktop, mobile, zoomed, narrow)                                    |
| Second-reviewer rehearsal | Yes                        | Checklist and record in [release runbook](../release/release-runbook.md)               |
| Maintainer sign-off       | Yes                        | Explicit, named, for the exact commit; no automatic release                            |
| Packaging integrity       | When candidates are built  | `pnpm package:local` then `pnpm package:verify` on the release commit                  |
| Release validation        | Before publish dispatch    | `node scripts/validate-release.mjs --publish ...` exits 0                              |
| Candidate provenance      | For every npm candidate    | `scripts/npm-candidate.mjs` digest and source commit verified before and after publish |
| Public distribution       | Only when approved         | License and packaging are founder decisions                                            |

## Incident response and rollback

1. **Contain** - stop the bleeding: revert the bad merge on `main` (revert first, diagnose second) or mark
   the release as withdrawn; do not rewrite shared history.
2. **Assess** - what is broken, who is affected, is data or security at risk? Open a private issue for
   security matters.
3. **Communicate** - a short issue/note stating impact, workaround and status. No speculation about cause.
4. **Recover** - restore the last known good state; verify with `pnpm verify` and, when relevant, the
   recording qualification.
5. **Learn** - root cause, missing test, and the follow-up fix. Add the regression test before closing.
   Write a postmortem from [templates/postmortem.md](templates/postmortem.md) for anything that affected
   users or security.

A rollback of a published artifact is only possible where the distribution channel allows it; immutable
publishes are addressed by publishing a fixed version.

## Maintenance cadence

- **Every change** - Verify; keep `main` releasable.
- **Weekly (when active)** - review Dependabot PRs, triage new issues, check CI health.
- **Before every release** - the release procedure and the second-reviewer rehearsal in the
  [release runbook](../release/release-runbook.md).
- **Quarterly or at launch milestones** - re-evaluate deferred tools, stale docs and the roadmap;
  prune merged branches.
- **On a security advisory** - incident procedure immediately.

## Standing repository and release rules

- **Repository visibility** - public.
- **Security reports** - GitHub private vulnerability reporting is enabled. No dedicated security
  email address is published; use the repository's Security tab. See [SECURITY.md](../../SECURITY.md).
- **License** - Apache-2.0. `LICENSE` and `NOTICE` exist, and every workspace package declares the
  license. Copyright holder: Adam Eddahmouni.
- **Contribution rights** - neither DCO nor CLA; Apache-2.0 section 5 covers inbound contributions.
- **Distribution** - the source remains available. The npm workflow prepares a single package and
  publishes only after authorized release dispatch. Publishing packages or
  binaries requires a separate, explicit approval of the distribution mechanism.
- **Publication authorization** - tagging a release, creating a GitHub Release, or deploying is a
  maintainer decision. A version on `main` is not a tagged release until the release procedure creates
  the tag; it is not published until the approved publication step is complete.
- **Release state** - recorded in [`docs/releases.json`](../releases.json) and shown in
  [repository status](status.md). Do not restate transient release state in policy documents.
- **GitHub settings** - branch protection, secret scanning, CodeQL, Pages and similar settings are
  owned by the maintainer and checked in repository settings when needed. This document does not
  record their current state.
