# OSPS Baseline self-assessment

This is an **honest, point-in-time self-assessment** of the public
[AdamEddahmouni/Journey](https://github.com/AdamEddahmouni/Journey) repository against the
[Open Source Project Security (OSPS) Baseline](https://baseline.openssf.org/) **current version**
([v2026.08.28](https://baseline.openssf.org/) at the time of writing). It is **not** a formal
certification, an OpenSSF Best Practices Badge submission, or a claim that every MUST control in the
baseline is satisfied.

**Assessment date:** 2026-12-28  
**Repository revision assessed:** `main` at or after commit introducing Scorecard and Gitleaks workflows.  
**Maturity lens:** single lead maintainer, pre-1.0 product, founder-led governance.

## How to read this document

| Label       | Meaning                                                                               |
| ----------- | ------------------------------------------------------------------------------------- |
| **Met**     | Evidence exists in the repository or documented maintainer practice.                  |
| **Partial** | Some expectations are met; known gaps are listed.                                     |
| **Gap**     | Not met today; see follow-ups (issue or owner setting).                               |
| **N/A**     | Not applicable to Journey's scope or an explicit project choice documented elsewhere. |

Controls are grouped by theme (aligned with baseline categories). For the authoritative control list,
use the published [checklist](https://baseline.openssf.org/) for v2026.08.28.

## Access and contribution

| Theme                       | Status  | Evidence / notes                                                                     |
| --------------------------- | ------- | ------------------------------------------------------------------------------------ |
| Public source repository    | Met     | GitHub public repo; `LICENSE`, `NOTICE`.                                             |
| Contribution guide          | Met     | [CONTRIBUTING.md](../../CONTRIBUTING.md), [GOVERNANCE.md](../../GOVERNANCE.md).      |
| Code of conduct             | Met     | [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md) (Contributor Covenant).               |
| Maintainer roster           | Met     | [MAINTAINERS.md](../../MAINTAINERS.md).                                              |
| Protected default branch    | Partial | Documented expectation in governance; **rulesets** are a repository setting (owner). |
| Automated merge gates       | Met     | CI verify, site, Windows helper, media qualification; CodeQL; OSV scanner.           |
| Least-privilege workflows   | Met     | `.github/workflows/ci.yml` uses `contents: read`; actions pinned by SHA.             |
| `pull_request_target` abuse | Met     | No `pull_request_target` workflows in `.github/workflows/`.                          |

## Security reporting and response

| Theme                           | Status  | Evidence / notes                                                                |
| ------------------------------- | ------- | ------------------------------------------------------------------------------- |
| Security policy                 | Met     | [SECURITY.md](../../SECURITY.md).                                               |
| Private vulnerability reporting | Partial | Documented; GitHub **private vulnerability reporting** must be enabled (owner). |
| No public vuln filing           | Met     | SECURITY.md and issue `config.yml` direct reporters to private channels.        |
| Coordinated disclosure intent   | Met     | SECURITY.md describes acknowledgement and coordinated disclosure.               |

## Dependency and supply chain

| Theme                  | Status  | Evidence / notes                                                                       |
| ---------------------- | ------- | -------------------------------------------------------------------------------------- |
| Dependency updates     | Met     | [.github/dependabot.yml](../../.github/dependabot.yml) (npm + GitHub Actions).         |
| Vulnerability scanning | Met     | OSV scanner workflow; CodeQL; Gitleaks workflow on `main`.                             |
| Scorecard              | Met     | [.github/workflows/scorecard.yml](../../.github/workflows/scorecard.yml).              |
| SBOM in CI             | Partial | CycloneDX SBOM described for release/packaging audits; not a per-PR CI artifact today. |
| Provenance / SLSA L3   | Gap     | No signed build attestations on routine CI; release publishing is maintainer-gated.    |
| Third-party notices    | Met     | [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).                                |

## Build, test and release

| Theme                 | Status  | Evidence / notes                                                                                |
| --------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| Reproducible verify   | Met     | `pnpm verify` documented; CI runs same gate.                                                    |
| Pre-1.0 SemVer policy | Met     | [release-and-maintenance.md](release-and-maintenance.md), [CHANGELOG.md](../../CHANGELOG.md).   |
| Signed releases       | Partial | Annotated tags described; GitHub/npm release publication requires explicit maintainer approval. |
| No silent publish     | Met     | AGENTS.md + release policy: no automatic public release without authorization.                  |

## Documentation and quality

| Theme              | Status | Evidence / notes                                                         |
| ------------------ | ------ | ------------------------------------------------------------------------ |
| User documentation | Met    | `docs/usage/`, site, [SUPPORT.md](../../SUPPORT.md).                     |
| Architecture docs  | Met    | [docs/architecture/overview.md](../architecture/overview.md), ADRs.      |
| Compatibility      | Met    | [docs/product/compatibility.md](../product/compatibility.md).            |
| Deprecation        | Met    | [deprecation-policy.md](deprecation-policy.md).                          |
| AI contributions   | Met    | [ai-contribution-policy.md](ai-contribution-policy.md).                  |
| Link checking      | Met    | `pnpm check:docs` / `pnpm check:links` in verify.                        |
| Test coverage CI   | Gap    | Tracked as [#168](https://github.com/AdamEddahmouni/Journey/issues/168). |
| Protocol fuzzing   | Gap    | Tracked as [#168](https://github.com/AdamEddahmouni/Journey/issues/168). |

## Legal and licensing

| Theme            | Status  | Evidence / notes                                                                                       |
| ---------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| SPDX license     | Met     | `LICENSE` (Apache-2.0); `NOTICE`.                                                                      |
| REUSE metadata   | Partial | REUSE.toml proposed separately; SPDX not yet machine-read project-wide.                                |
| DCO              | N/A     | Explicit choice: contributions under Apache-2.0 §5; no DCO ([CONTRIBUTING.md](../../CONTRIBUTING.md)). |
| Export / patents | Met     | Apache-2.0 patent grant in `LICENSE`.                                                                  |

## Governance and community

| Theme                | Status  | Evidence / notes                                                                                                     |
| -------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| Governance model     | Met     | [GOVERNANCE.md](../../GOVERNANCE.md), contributor progression doc.                                                   |
| Decision records     | Met     | ADRs in `docs/decisions/`; RFC/ADR process doc.                                                                      |
| Roadmap transparency | Met     | [docs/product/roadmap.md](../product/roadmap.md); issue tracker.                                                     |
| Discussions          | Partial | Linked from SUPPORT.md; **enable Discussions** tracked [#166](https://github.com/AdamEddahmouni/Journey/issues/166). |
| Funding metadata     | Partial | FUNDING.yml tracked [#166](https://github.com/AdamEddahmouni/Journey/issues/166) / PR #172.                          |
| All Contributors bot | N/A     | Not used; maintainer-listed credit in MAINTAINERS and release notes.                                                 |

## Follow-ups (repository vs owner)

**In repository (issues already filed):**

- [#168](https://github.com/AdamEddahmouni/Journey/issues/168) — coverage reporting and protocol schema fuzz tests.
- [#166](https://github.com/AdamEddahmouni/Journey/issues/166) — Discussions, FUNDING.yml, pinned roadmap issue.

**Owner / GitHub settings (not changed by agents):**

- Branch protection or rulesets on `main` with required CI checks.
- Confirm private vulnerability reporting is enabled.
- OpenSSF Best Practices Badge registration (if desired), after gaps above are addressed.

## Maintenance

Re-run this assessment after major changes to CI, release mechanics, or governance. Update the
assessment date and revision note; do not inflate scores without new evidence.
