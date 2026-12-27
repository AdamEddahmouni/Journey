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
7. **Local packaging integrity** (when distribution candidates are prepared) - on the exact release
   commit with a clean working tree, run `pnpm package:local`. The script writes candidates under
   `artifacts/packaging/` (gitignored): CLI deployment archive, per-package tarballs, a
   `git archive` source tarball, CycloneDX SBOM (`sbom.cdx.json`), `provenance.json` (version and git
   commit), `SHA256SUMS`, and `inventory.json`. Confirm `pnpm package:verify` passes; optionally pass
   `--commit <sha>` to require a specific revision. Attach the checksum file, SBOM and provenance
   record to the release evidence alongside the binaries. The manual
   [Release candidate (local)](../../.github/workflows/release-candidate.yml) workflow builds the same
   tree on Windows after `pnpm verify`; it does not publish anything.
8. **Tag and publish** - create the annotated `v<version>` tag on the verified release commit and
   push it. Create the GitHub Release when the maintainer authorizes it. Publishing packages or
   binaries happens only when a distribution mechanism has been approved. Then record the tag and
   publication state in `docs/releases.json`, run `pnpm docs:sync`, confirm `pnpm check:docs` passes,
   and commit the post-release record on `main`.
9. **Post-release verification** - install from the documented instructions in a clean directory and
   run `journey doctor` plus one example. Confirm the GitHub Release and docs links.
10. **Close out** - milestone closure, confirm the empty `[Unreleased]` section is ready for new work,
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

## Release gates at a glance

| Gate                    | Required for every release | Notes                                                                 |
| ----------------------- | -------------------------- | --------------------------------------------------------------------- |
| `pnpm verify` green     | Yes                        | On the exact release commit                                           |
| Recording qualification | Yes                        | `pnpm record:e2e`; re-run if the pipeline changed                     |
| Media inspection        | Yes                        | `ffprobe` + watch the output                                          |
| Docs current            | Yes                        | README, release notes, changelog, release record                      |
| Site check              | When site claims change    | `pnpm check:site` (desktop, mobile, zoomed, narrow)                   |
| Maintainer sign-off     | Yes                        | Explicit; no automatic release                                        |
| Packaging integrity     | When candidates are built  | `pnpm package:local` then `pnpm package:verify` on the release commit |
| Public distribution     | Only when approved         | License and packaging are founder decisions                           |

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
