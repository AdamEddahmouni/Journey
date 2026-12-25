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

## Release procedure

A release is a **release-class** change: every step is checked, and the maintainer signs off.

1. **Scope** - confirm the version and what it contains. No unreviewed work rides along.
2. **Green baseline** - `pnpm install --frozen-lockfile`, then `pnpm verify` on the release commit.
3. **Recording qualification** - `pnpm record:e2e` must pass on a machine with Chromium and FFmpeg. Inspect
   the produced MP4 (`ffprobe`: the project's presentation size, H.264, its fps, no audio) and watch a sample. If the release does
   not change capture/motion/encoding, the latest recorded qualification may be cited with its date and
   commit; a release that changes the pipeline always re-runs it.
4. **Docs** - README, quick start, release notes, `CHANGELOG.md`, and any changed command are accurate.
   Update the release record in `docs/releases.json` (qualification, notes, evidence, tag and
   publication state) and run `pnpm docs:sync`. Update the public website when its claims change and
   run `pnpm check:site`.
5. **Version bump** - `pnpm release:set <version>` updates every workspace manifest, `CORE_VERSION` and the
   README badge in lockstep and keeps an `[Unreleased]` changelog section; regenerate the lockfile if
   dependencies moved. When the changelog section is final, `pnpm release:cut` dates it.
6. **Release notes** - `docs/release/<version>.md`: what is new, installation, platform support, known
   limitations, troubleshooting, upgrade notes. Add its path and evidence to `docs/releases.json`.
7. **Final diff review** - read the whole release diff. Check for secrets, artifacts and accidental files.
8. **Tag and publish** - annotated tag, push it, create the GitHub release. Publishing packages or binaries
   happens only when a distribution mechanism has been approved. Record the tag and publication state
   in `docs/releases.json`, run `pnpm docs:sync`, and confirm the committed documentation matches.
9. **Post-release verification** - install from the documented instructions in a clean directory and run
   `journey doctor` plus one example. Confirm the GitHub release and docs links.
10. **Close out** - milestone closure, changelog `[Unreleased]` reset, announce where appropriate.

## Release gates at a glance

| Gate                    | Required for every release | Notes                                              |
| ----------------------- | -------------------------- | -------------------------------------------------- |
| `pnpm verify` green     | Yes                        | On the exact release commit                        |
| Recording qualification | Yes                        | `pnpm record:e2e`; re-run if the pipeline changed  |
| Media inspection        | Yes                        | `ffprobe` + watch the output                       |
| Docs current            | Yes                        | README, release notes, changelog, release record   |
| Site check              | When site claims change    | `pnpm check:site` (desktop, mobile, narrow widths) |
| Maintainer sign-off     | Yes                        | Explicit; no automatic release                     |
| Public distribution     | Only when approved         | License and packaging are founder decisions        |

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
- **Before every release** - the release procedure above.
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
- **Distribution** - source only. No npm package or binary is published. Publishing packages or
  binaries requires a separate, explicit approval of the distribution mechanism.
- **Publication authorization** - tagging a release, creating a GitHub Release, or deploying is a
  maintainer decision. A version on `main` is not a tagged release until the release procedure creates
  the tag; it is not published until the approved publication step is complete.
- **Release state** - recorded in [`docs/releases.json`](../releases.json) and shown in
  [repository status](status.md). Do not restate transient release state in policy documents.
- **GitHub settings** - branch protection, secret scanning, CodeQL, Pages and similar settings are
  owned by the maintainer and checked in repository settings when needed. This document does not
  record their current state.
