# Release runbook

How a Journey release is rehearsed, authorized, performed and recovered. This runbook complements the
[release and maintenance policy](../engineering/release-and-maintenance.md) and the release procedure in it.
Nothing here runs automatically: a named maintainer authorizes the exact commit, and a second reviewer
rehearses the checks before publication.

## Roles and authority

| Role                   | Responsibility                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| Lead maintainer        | Owns the release decision, repository settings and publication authorization (see GOVERNANCE.md)      |
| Release maintainer     | Prepares the candidate, runs the gates, creates the annotated tag and dispatches the publish workflow |
| Second reviewer        | Independently rehearses the checklist on the candidate commit and records the result                  |
| Contributor / reporter | Supplies the change, tests and evidence that the release notes cite                                   |

- One named lead maintainer decision is required for the exact commit before a tag is pushed or the npm
  workflow is dispatched. Record the commit id, version, approver and date in the release PR or issue.
- The second reviewer may be a maintainer or a contributor who has shadowed a rehearsal and is explicitly
  named for that release. Second-reviewer status is granted gradually under `GOVERNANCE.md`; it does not
  grant authority to tag, publish or change repository settings.
- No routine merge, green CI result or Release Please PR authorizes a tag or publication.

## Rehearsal with a second reviewer (S6)

Run this rehearsal on the exact candidate commit, from a clean checkout with the frozen lockfile. The
release maintainer runs the commands; the second reviewer observes, checks the outputs against the expected
column and records the result.

| #   | Step                                   | Command or check                                                                                                                | Expected evidence                                                                                 |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1   | Clean candidate commit                 | `git status --porcelain`; `git rev-parse HEAD`                                                                                  | empty output; recorded 40-character commit id                                                     |
| 2   | Version lockstep                       | `pnpm release:check`                                                                                                            | every manifest, `.release-please-manifest.json`, `CORE_VERSION` and README badge agree            |
| 3   | Generated docs fresh and consistent    | `pnpm check:docs`                                                                                                               | 0 problems; stale generated docs or unclassified files fail                                       |
| 4   | Tests and build                        | `pnpm verify`                                                                                                                   | all stages pass on the exact commit                                                               |
| 5   | Recording qualification                | `pnpm record:e2e` and `ffprobe` inspection (or cite the latest recorded qualification if media paths did not change)            | playable 1080p H.264 MP4, manifest complete                                                       |
| 6   | Local packaging integrity              | `pnpm package:local`; `pnpm package:verify --commit <sha>`                                                                      | checksums, provenance, SBOM and source archive agree with the commit                              |
| 7   | Distribution manifest policy           | `node scripts/verify-distribution.mjs artifacts/npm-release/package` (after `node scripts/stage-npm.mjs` and `pnpm build`)      | no private manifest, private workspace dependency, local range or unrewritten `@journey/*` import |
| 8   | Release validation policy              | `node scripts/validate-release.mjs --tag v<version> --commit <sha>`                                                             | all checks pass (the annotated tag must already exist for the final run)                          |
| 9   | Installed package on a clean directory | install the candidate tarball outside the repo; run `journey --version`, `--help`, `doctor`, `studio --no-open`, a short export | values match the candidate; output path recorded                                                  |
| 10  | Reviewer sign-off                      | record reviewer name, commit, candidate SHA-256, date and any exceptions                                                        | written record linked from the release PR or issue                                                |

If a step fails, stop. Fix the cause on the branch, rerun the affected checks and repeat the rehearsal on the
new exact commit. A failed gate moves the release date; it is never waived implicitly.

### Read-only rehearsal evidence recorded on 2026-12-29

These checks were executed in this repository during the A1/A5/A6 audit:

| Command                                                                 | Actual result                                                                                                                  |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `npm view journey-demo version dist-tags --json`                        | `version: 0.3.0`, `dist-tags.latest: 0.3.0`; the previous pinned public release is still installable                           |
| `npm view journey-demo@0.3.0 dist --json`                               | integrity `sha512-IHZqi0Xw...`, shasum `cfe9648b...`, 176 files, 1,589,138 bytes unpacked                                      |
| `node scripts/verify-npm-registry.mjs <downloaded 0.3.0 tarball> 0.3.0` | `Verified public journey-demo@0.3.0 (latest)`                                                                                  |
| `node scripts/validate-release.mjs`                                     | exit 1: 10/11 checks pass; blocker `annotated tag exists: tag v0.3.0 not found` (see [0.3.0 integrity](0.3.0-integrity.md))    |
| Installed 0.3.0 tarball outside workspace                               | version `0.3.0`, help, doctor 4 PASS, Studio health `ok: true`, 0.6 s H.264 export (see [0.3.0 integrity](0.3.0-integrity.md)) |

The tag ancestry, publish dispatch and candidate tarball checks below have not been executed against a new
release yet; they are the steps for the next authorized release.

## Authorized release sequence

1. **Prepare and review** the release commit using the procedure in
   [release and maintenance](../engineering/release-and-maintenance.md). Update release notes, ledger entry
   (`tag: null`, `githubRelease: false`), changelog and generated docs.
2. **Run the rehearsal** above with the second reviewer. Record the result.
3. **Create the annotated tag on the verified commit** (never on an earlier or later commit):

   ```sh
   git tag -a v<version> -m "Journey <version>"
   git push origin v<version>
   ```

4. **Run publish validation on the tag checkout** before dispatch:

   ```sh
   node scripts/validate-release.mjs --publish --tag v<version> --commit <sha> --main-ref origin/main
   ```

   The command writes nothing. It checks the protected `npm` environment, the explicit `confirm=publish`
   input, the tag gate, OIDC scope, version lockstep, dated changelog, release notes and evidence, tag type,
   commit identity, ancestry on `main` and a clean tree. Exit 0 permits dispatch; exit 1 lists blockers.

5. **Dispatch the manual npm workflow** on the tag and type `publish`:

   ```sh
   gh workflow run publish-npm.yml --repo AdamEddahmouni/Journey --ref v<version> -f confirm=publish
   ```

   The workflow runs `pack` (build once, `verify-distribution`, `npm pack`, `npm-candidate record` with
   SHA-256 and source commit), `qualify` (same tarball on Linux, Windows and macOS after verifying its
   digest), `publish` (re-verifies digest, version and commit against the tag, then publishes with OIDC) and
   `verify-registry` (confirms the public registry lists the tested integrity).

6. **Post-release record** - after `verify-registry` passes, set `tag: v<version>`, `githubRelease` state
   and `npmRelease` (`name`, `date`, `sourceCommit`) in `docs/releases.json`, run `pnpm docs:sync`, commit
   the record and confirm `pnpm check:docs` and CI on `main`.

7. **Post-release verification** - install from the documented instructions in a clean directory, run
   `journey doctor` and a short export, confirm the GitHub Release and docs links.

## Recovery procedures (A6)

All recovery actions are maintainer decisions; record what happened, which version is affected and the
replacement in the incident or release record. Published npm versions are immutable.

### Bad dist-tag

Symptom: `latest` or `next` points at the wrong version, or the staging placeholder.

```sh
npm view journey-demo dist-tags --json
npm view journey-demo versions --json
```

- If `latest` still points at the staging placeholder or an older version while the intended stable version
  is public, fix the tag: `npm dist-tag add journey-demo@<version> latest`.
- If `latest` points at a newer stable version, do not retag an older release over it; publish a new patch
  version or ask the registry support path.
- Prereleases use `next`; never point `latest` at a prerelease.
- Verify afterwards with `npm view journey-demo dist-tags --json` and
  `node scripts/verify-npm-registry.mjs <tarball> <version>`.

### Failed upload

Symptom: `publish` or `verify-registry` fails; upload may have partially completed, or npm staged the version.

1. Check the public registry and staged packages: `npm view journey-demo@<version> version` and the npm
   account's Staged Packages tab. Allow for registry propagation.
2. If the version is staged, approve the intended version with 2FA and let `verify-registry` pass.
3. If the version is not public and not staged, fix the cause (the workflow, credentials or candidate),
   rerun the workflow on the same verified tag and confirm the candidate digest still matches. Do not
   publish an unverified local build by hand.
4. If the version is public with the wrong bytes or broken content, treat it as a shipped regression and
   publish a new patch version; never overwrite or unpublish as a shortcut.
5. Never reuse a version tag for different bytes.

### Shipped regression

1. **Contain** - revert the regression on `main` first (`git revert <merge-sha>`), open an incident record
   and pause further release dispatches.
2. **Assess and communicate** - identify affected versions and a workaround; do not speculate about cause.
3. **Address the published version** - where appropriate mark the affected version deprecated:
   `npm deprecate journey-demo@<version> "Use <fixed-version>: <reason>"`. Published versions cannot be
   deleted from the registry; immutable publishes are addressed by a fixed patch version.
4. **Recover** - prepare, rehearse and publish a fixed patch version through this runbook.
5. **Learn** - add the regression test, write a postmortem from
   [the template](../engineering/templates/postmortem.md) and link it from the release record.

### Verify the previous pinned install still works

```sh
npm view journey-demo@<previous-version> version
npm install --prefix /tmp/journey-previous journey-demo@<previous-version> --no-audit --no-fund
/tmp/journey-previous/node_modules/.bin/journey --version
```

On 2026-12-29, `journey-demo@0.3.0` was publicly listed and its tarball installed and ran as recorded in
[0.3.0 integrity](0.3.0-integrity.md). Repeat this check after every recovery action.

## What not to do

- Do not create a tag for an already-published version to fill a historical gap without an explicit
  maintainer decision and a note in the release record.
- Do not dispatch `publish-npm.yml` with `confirm=publish` without a version tag and a passing
  `validate-release.mjs --publish` run.
- Do not grant the `npm` environment or trusted-publisher authority to ordinary pull request checks.
- Do not edit generated docs, ledgers or the curated changelog by hand after publication; update
  `docs/releases.json`, run `pnpm docs:sync` and commit the post-release record.
