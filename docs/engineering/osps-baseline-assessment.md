# OSPS Baseline self-assessment

Honest self-assessment of [AdamEddahmouni/Journey](https://github.com/AdamEddahmouni/Journey)
against the [Open Source Project Security (OSPS) Baseline](https://baseline.openssf.org/)
**version [v2026.08.28](https://github.com/ossf/security-baseline/releases/tag/v2026.08.28)**,
**maturity level 1** (assessment-requirements whose `applicability` includes `maturity-1` in that
release tag). This is not a certification or an OpenSSF Best Practices Badge submission.

**Assessment date:** 2026-12-28  
**Assessed repository revision (exact):** `171dc9a51ad0f07de51a5aae06429f65825e53ff`  
**Verified outside the tree (2026-12-28):** private vulnerability reporting enabled; Discussions
enabled; classic branch protection on `main` with required checks Media qualification, verify
(22.13), verify (24), verify (26), site, windows-helper; ruleset protecting `v*` tags; release
immutability enabled; default `GITHUB_TOKEN` read-only in workflows; fork pull request workflows from
all external contributors require maintainer approval before first run; secret scanning, push
protection, and Dependabot security updates enabled.

## How to read this table

| Result      | Meaning                                                                  |
| ----------- | ------------------------------------------------------------------------ |
| **Met**     | Evidence in the repository or verified setting supports the requirement. |
| **Partial** | Some evidence; a documented gap remains.                                 |
| **Gap**     | Not met or not verifiable from the repository.                           |
| **N/A**     | Retired control or not applicable to this project.                       |

Control IDs and requirement IDs match the published YAML under
`baseline/` in tag `v2026.08.28` (for example `baseline/OSPS-AC.yaml`).

## Maturity level 1 requirements

| Requirement ID | Control    | Result  | Evidence / gap                                                                                                                                                                                                                                         |
| -------------- | ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OSPS-AC-01.01  | OSPS-AC-01 | Partial | **Text:** sensitive platform accounts should use MFA. **Evidence:** not provable from git; maintainers must use MFA on GitHub.                                                                                                                         |
| OSPS-AC-02.01  | OSPS-AC-02 | Partial | **Text:** outside collaborators must not receive more access than required. **Evidence:** public repo; write is manual; [MAINTAINERS.md](../../MAINTAINERS.md) lists the lead maintainer.                                                              |
| OSPS-AC-03.01  | OSPS-AC-03 | Partial | **Text:** only authorized users may commit to the primary branch. **Evidence:** classic protection requires green checks (verified); whether direct pushes to `main` are blocked is not visible from the repository.                                   |
| OSPS-AC-03.02  | OSPS-AC-03 | Partial | **Text:** primary-branch deletion must be restricted. **Evidence:** repository setting; not readable from git content.                                                                                                                                 |
| OSPS-BR-01.01  | OSPS-BR-01 | Met     | **Text:** CI/CD must run on trusted version-control events. **Evidence:** workflows use `pull_request` / `push` on trusted refs; no `pull_request_target` executing untrusted code (`.github/workflows/`).                                             |
| OSPS-BR-01.02  | OSPS-BR-01 | N/A     | Retired in [ossf/security-baseline#443](https://github.com/ossf/security-baseline/pull/443).                                                                                                                                                           |
| OSPS-BR-01.03  | OSPS-BR-01 | Met     | **Text:** CI must run against the proposed change (PR merge commit). **Evidence:** `actions/checkout` on PR events; fork workflow runs require maintainer approval (verified).                                                                         |
| OSPS-BR-03.01  | OSPS-BR-03 | Met     | **Text:** official channels must use integrity-protected transports. **Evidence:** HTTPS for GitHub and `https://registry.npmjs.org` in docs and [`docs/releases.json`](../releases.json).                                                             |
| OSPS-BR-03.02  | OSPS-BR-03 | Met     | **Text:** released assets only from official channels. **Evidence:** `journey-demo@0.3.0` in `docs/releases.json`; npm install in [quick-start](../usage/quick-start.md).                                                                              |
| OSPS-BR-07.01  | OSPS-BR-07 | Met     | **Text:** VCS must not contain secrets. **Evidence:** Gitleaks workflow; secret scanning + push protection (verified); `artifacts/` gitignored.                                                                                                        |
| OSPS-DO-01.01  | OSPS-DO-01 | Met     | **Text:** website describes how to obtain the software. **Evidence:** [quick-start](../usage/quick-start.md), [SUPPORT.md](../../SUPPORT.md), npm instructions.                                                                                        |
| OSPS-DO-02.01  | OSPS-DO-02 | Met     | **Text:** vulnerability reporting channel published. **Evidence:** [SECURITY.md](../../SECURITY.md); private vulnerability reporting enabled (verified).                                                                                               |
| OSPS-GV-02.01  | OSPS-GV-02 | Met     | Discussions enabled (verified); linked from [SUPPORT.md](../../SUPPORT.md) and issue `config.yml`.                                                                                                                                                     |
| OSPS-GV-03.01  | OSPS-GV-03 | Met     | [CONTRIBUTING.md](../../CONTRIBUTING.md), [GOVERNANCE.md](../../GOVERNANCE.md), [contributor progression](contributor-progression.md).                                                                                                                 |
| OSPS-LE-02.01  | OSPS-LE-02 | Met     | **Text:** source license OSI/FSF-approved. **Evidence:** [LICENSE](../../LICENSE) is Apache-2.0.                                                                                                                                                       |
| OSPS-LE-02.02  | OSPS-LE-02 | Met     | **Text:** released software license OSI/FSF-approved. **Evidence:** `journey-demo@0.3.0` tarball includes root `LICENSE` (Apache-2.0 full text) and `package.json` `license: Apache-2.0` (verified 2026-12-28 via `npm pack journey-demo@0.3.0`).      |
| OSPS-LE-03.01  | OSPS-LE-03 | Met     | **Text:** source license in LICENSE / LICENSES. **Evidence:** root `LICENSE`, [NOTICE](../../NOTICE).                                                                                                                                                  |
| OSPS-LE-03.02  | OSPS-LE-03 | Met     | **Text:** released asset license ships with the release. **Evidence:** published `journey-demo@0.3.0` tarball contains `LICENSE` and `NOTICE` at package root (same verification as LE-02.02).                                                         |
| OSPS-QA-01.01  | OSPS-QA-01 | Met     | Public GitHub repository.                                                                                                                                                                                                                              |
| OSPS-QA-01.02  | OSPS-QA-01 | Met     | Full git history on GitHub.                                                                                                                                                                                                                            |
| OSPS-QA-02.01  | OSPS-QA-02 | Met     | `pnpm-lock.yaml` at root; `packageManager` pinned in root `package.json`.                                                                                                                                                                              |
| OSPS-QA-04.01  | OSPS-QA-04 | N/A     | Single cohesive monorepo; no separate undocumented codebases.                                                                                                                                                                                          |
| OSPS-QA-05.01  | OSPS-QA-05 | Met     | **Text:** VCS must not contain generated executable artifacts. **Evidence:** no checked-in application binaries; demo media (PNG/GIF/MP4) are not executables (baseline recommendation excludes graphical assets).                                     |
| OSPS-QA-05.02  | OSPS-QA-05 | Met     | **Text:** VCS must not contain unreviewable binary artifacts. **Evidence:** baseline recommendation excludes graphical/audio assets; committed media is intentional demo content, not libraries; source remains reviewable TypeScript/Markdown in PRs. |
| OSPS-VM-02.01  | OSPS-VM-02 | Met     | [SECURITY.md](../../SECURITY.md); private vulnerability reporting enabled (verified).                                                                                                                                                                  |

No maturity-1 assessment-requirements in tag `v2026.08.28` are defined under `OSPS-SA` in the published YAML; higher levels add security-assessment controls.

## Other practices (not OSPS L1 controls)

| Topic            | Status  | Notes                                                                                                                                                       |
| ---------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coverage in CI   | Gap     | Tracked in [#168](https://github.com/AdamEddahmouni/Journey/issues/168).                                                                                    |
| Signed git tags  | Partial | Release policy describes annotated tags; annotations are not cryptographic signatures.                                                                      |
| npm provenance   | Partial | [publish-npm.yml](../../.github/workflows/publish-npm.yml) sets `id-token: write` but `npm publish` does not pass `--provenance`; attestations not claimed. |
| OpenSSF Badge    | Partial | Optional registration; use this assessment as input only.                                                                                                   |
| DCO              | N/A     | Documented project choice: Apache-2.0 §5, no DCO ([CONTRIBUTING.md](../../CONTRIBUTING.md)).                                                                |
| All Contributors | N/A     | Credit via [MAINTAINERS.md](../../MAINTAINERS.md) and release notes.                                                                                        |

## Maintenance

Re-run when `main` changes CI, release, or governance materially. Update the assessed commit SHA and
re-fetch tag `v2026.08.28` (or a newer baseline version) if controls change.
