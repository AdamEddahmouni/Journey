# OSPS Baseline self-assessment

Honest self-assessment of [AdamEddahmouni/Journey](https://github.com/AdamEddahmouni/Journey)
against the [Open Source Project Security (OSPS) Baseline](https://baseline.openssf.org/)
**version [v2026.08.28](https://github.com/ossf/security-baseline/releases/tag/v2026.08.28)**,
**maturity level 1** (assessment-requirements whose `applicability` includes `maturity-1` in that
release tag). This is not a certification or an OpenSSF Best Practices Badge submission.

**Assessment date:** 2026-12-28  
**Assessed repository revision (exact):** `945dfb9141b4d38a01f1c8ad6bda2c9fc0485564` (`main` at assessment time)  
**Verified outside the tree (2026-12-28):** private vulnerability reporting enabled; Discussions
enabled; classic branch protection on `main` with required checks Media qualification, verify
(22.13), verify (24), verify (26), site, windows-helper; secret scanning, push protection, and
Dependabot security updates enabled.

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

| Requirement ID | Control    | Result  | Evidence / gap                                                                                                                                                                                  |
| -------------- | ---------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OSPS-AC-01.01  | OSPS-AC-01 | Partial | GitHub MFA for sensitive actions is an **account/org** control; not provable from the repo. Maintainers must use MFA on GitHub.                                                                 |
| OSPS-AC-02.01  | OSPS-AC-02 | Partial | Public repo: outside collaborators default to read; write access is manual. Only the lead maintainer is listed in [MAINTAINERS.md](../../MAINTAINERS.md).                                       |
| OSPS-AC-03.01  | OSPS-AC-03 | Partial | Classic branch protection on `main` with required CI (verified). Whether **direct commits** to `main` are blocked is not visible to this assessment; merges are expected via PR + green checks. |
| OSPS-AC-03.02  | OSPS-AC-03 | Partial | Primary-branch deletion protection is a **repository setting**; not readable from git content.                                                                                                  |
| OSPS-BR-01.01  | OSPS-BR-01 | Met     | Workflows use `pull_request` / `push` on trusted refs; no `pull_request_target` executing untrusted code (`.github/workflows/`).                                                                |
| OSPS-BR-01.02  | OSPS-BR-01 | N/A     | Retired in [ossf/security-baseline#443](https://github.com/ossf/security-baseline/pull/443).                                                                                                    |
| OSPS-BR-01.03  | OSPS-BR-01 | Met     | CI checks out the PR merge commit / branch tip via `actions/checkout`; standard GitHub Actions model for fork PRs.                                                                              |
| OSPS-BR-03.01  | OSPS-BR-03 | Met     | Official channels use HTTPS (GitHub, npm registry URLs in docs and `docs/releases.json`).                                                                                                       |
| OSPS-BR-03.02  | OSPS-BR-03 | Met     | Published npm package `journey-demo@0.3.0` documented in [`docs/releases.json`](../releases.json); install via `https://registry.npmjs.org`.                                                    |
| OSPS-BR-07.01  | OSPS-BR-07 | Met     | Gitleaks workflow (`.github/workflows/gitleaks.yml`); secret scanning + push protection enabled (verified). `artifacts/` gitignored.                                                            |
| OSPS-DO-01.01  | OSPS-DO-01 | Met     | Release `0.3.0` npm publication + [docs/usage/quick-start.md](../usage/quick-start.md), [SUPPORT.md](../../SUPPORT.md).                                                                         |
| OSPS-DO-02.01  | OSPS-DO-02 | Met     | Issue templates; [SECURITY.md](../../SECURITY.md) for vulnerabilities.                                                                                                                          |
| OSPS-GV-02.01  | OSPS-GV-02 | Met     | Discussions enabled (verified); linked from [SUPPORT.md](../../SUPPORT.md) and issue `config.yml`.                                                                                              |
| OSPS-GV-03.01  | OSPS-GV-03 | Met     | [CONTRIBUTING.md](../../CONTRIBUTING.md), [GOVERNANCE.md](../../GOVERNANCE.md), [contributor progression](contributor-progression.md).                                                          |
| OSPS-LE-02.01  | OSPS-LE-02 | Met     | [LICENSE](../../LICENSE) is Apache-2.0 (OSI-approved).                                                                                                                                          |
| OSPS-LE-02.02  | OSPS-LE-02 | Met     | npm `journey-demo` ships under the same license per packaging docs; no separate non-OSS license on release assets documented.                                                                   |
| OSPS-LE-03.01  | OSPS-LE-03 | Met     | `LICENSE` at repository root; [NOTICE](../../NOTICE).                                                                                                                                           |
| OSPS-LE-03.02  | OSPS-LE-03 | Met     | SPDX/REUSE packaging in [#186](https://github.com/AdamEddahmouni/Journey/pull/186); npm package includes license metadata from staging scripts.                                                 |
| OSPS-QA-01.01  | OSPS-QA-01 | Met     | Public GitHub repository.                                                                                                                                                                       |
| OSPS-QA-01.02  | OSPS-QA-01 | Met     | Full git history on GitHub.                                                                                                                                                                     |
| OSPS-QA-02.01  | OSPS-QA-02 | Met     | `pnpm-lock.yaml` at root; `packageManager` pinned in root `package.json`.                                                                                                                       |
| OSPS-QA-04.01  | OSPS-QA-04 | N/A     | Single cohesive monorepo; no separate undocumented codebases.                                                                                                                                   |
| OSPS-QA-05.01  | OSPS-QA-05 | Partial | No generated binaries committed; **binary media** (PNG/GIF/MP4 under `site/`, `.github/assets/`, `examples/videos/`) are intentional demo assets, not build executables.                        |
| OSPS-QA-05.02  | OSPS-QA-05 | Met     | Source is TypeScript/Markdown; changes go through PR review.                                                                                                                                    |
| OSPS-VM-02.01  | OSPS-VM-02 | Met     | [SECURITY.md](../../SECURITY.md); private vulnerability reporting enabled (verified).                                                                                                           |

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
| Funding metadata | Met     | [.github/FUNDING.yml](../../.github/FUNDING.yml) on `main`.                                                                                                 |

## Maintenance

Re-run when `main` changes CI, release, or governance materially. Update the assessed commit SHA and
re-fetch tag `v2026.08.28` (or a newer baseline version) if controls change.
