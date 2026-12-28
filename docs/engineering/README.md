# Engineering

How Journey is engineered: the standard, the workflow, the procedures, quality, tooling and releases.
These documents are the authoritative source for maintainers and contributors. Product and user
documentation lives in sibling folders (`docs/product`, `docs/usage`, `docs/architecture`, `docs/release`).

Current status is generated in [status.md](status.md) from the workspace manifests,
[`docs/releases.json`](../releases.json) and `CHANGELOG.md`. Release policy is in
[release-and-maintenance.md](release-and-maintenance.md).

Start with [CONTRIBUTING.md](../../CONTRIBUTING.md) for setup. Agents start with
[AGENTS.md](../../AGENTS.md), which points back here for detail.

<!-- engineering-index:begin -->

## Engineering policy

| Document                                                                                    | Status  |
| ------------------------------------------------------------------------------------------- | ------- |
| [Blood Next Engine - benchmarks and findings (Phases 2-4)](blood-next-engine-benchmarks.md) | current |
| [Blood Next Engine - qualification report](blood-next-engine.md)                            | current |
| [Capture cadence benchmark](capture-benchmark.md)                                           | current |
| [Development workflow](development-workflow.md)                                             | current |
| [Journey Engineering Standard](engineering-standard.md)                                     | current |
| [Development procedures](procedures.md)                                                     | current |
| [Project Velocity - composition benchmarks and findings](project-velocity-benchmarks.md)    | current |
| [Qualification status model](qualification-status.md)                                       | current |
| [Quality and validation](quality-and-validation.md)                                         | current |
| [Release and maintenance](release-and-maintenance.md)                                       | current |
| [Development and verification resource profiles](resource-profiles.md)                      | current |
| [Repository status](status.md)                                                              | current |
| [Tooling](tooling.md)                                                                       | current |

## Active engineering work

| Document                                                                           | Status  |
| ---------------------------------------------------------------------------------- | ------- |
| [Journey agent implementation roadmap](agent-implementation-roadmap.md)            | current |
| [Agent M1 progress](agent-m1-progress.md)                                          | current |
| [Journey desktop agent master plan](agent-master-plan.md)                          | current |
| [Blood Next Engine - delivery plan (Phases 2-6)](blood-next-engine-plan.md)        | current |
| [Objective profiles, presentation variants and diagnostics](objective-profiles.md) | current |
| [Journey Project Velocity - sprint plan and ledger](project-velocity-plan.md)      | current |

## Engineering records

| Document                                                                                                                | Status     |
| ----------------------------------------------------------------------------------------------------------------------- | ---------- |
| [Agent M0 spike implementation plan](agent-m0-spike-plan.md)                                                            | historical |
| [Agent M0 spike report - retrospective](agent-m0-spike-report.md)                                                       | historical |
| [Agent M0 spike results](agent-m0-spike-results.md)                                                                     | historical |
| [Agent protocol slice implementation plan (M1 part 1)](agent-m1-protocol-plan.md)                                       | historical |
| [Local AI planning qualification (U03)](ai-qualification.md)                                                            | historical |
| [Independent application qualification - TodoMVC (U04)](application-qualification.md)                                   | historical |
| [Desktop capture hardening matrix](capture-hardening.md)                                                                | historical |
| [Grounding qualification: can a local VLM click the right element?](grounding-qualification.md)                         | historical |
| [Planning-quality benchmark](intelligence-benchmark.md)                                                                 | historical |
| [J015 qualification - demonstration intelligence](j015-qualification.md)                                                | historical |
| [J016 qualification - cinematic motion and presentation](j016-qualification.md)                                         | historical |
| [J017 qualification - media integrity](j017-qualification.md)                                                           | historical |
| [Linux x64 CLI archive qualification (U07)](linux-cli-qualification.md)                                                 | historical |
| [Marketing claims manifest](marketing-claims.md)                                                                        | current    |
| [Before/after run comparison prototype](run-comparison-prototype.md)                                                    | historical |
| [Flagship demonstrations (v0.2.0)](showcases.md)                                                                        | historical |
| [v0.2.0 independent final review (R23)](v0.2.0-final-review.md)                                                         | historical |
| [v0.2.0 performance and reliability evidence (R17 / J023)](v0.2.0-performance.md)                                       | historical |
| [v0.2.0 platform qualification (R19 / J025)](v0.2.0-platform-qualification.md)                                          | historical |
| [v0.2.0 campaign progress](v0.2.0-progress.md)                                                                          | historical |
| [v0.2.0 independent closeout review (R25)](v0.2.0-r25-closeout.md)                                                      | historical |
| [v0.2.0 release-readiness register (R26-R32)](v0.2.0-release-readiness-register.md)                                     | historical |
| [v0.2.0 requirements-to-evidence register](v0.2.0-requirements-register.md)                                             | historical |
| [v0.2.0 security and supply-chain review (R18 / J024)](v0.2.0-security-review.md)                                       | historical |
| [v0.3.0 checkpoint 2 - local development record](v0.3.0-checkpoint-2.md)                                                | historical |
| [v0.3.0 checkpoint 3 - creative production and real-world qualification](v0.3.0-checkpoint-3.md)                        | historical |
| [v0.3.0 checkpoint 4 - product completion and release convergence](v0.3.0-checkpoint-4.md)                              | historical |
| [v0.3.0 checkpoint 5 - feature freeze, product qualification and release-candidate preparation](v0.3.0-checkpoint-5.md) | historical |
| [v0.3.0 encoder qualification (issue #48)](v0.3.0-encoder-qualification.md)                                             | historical |
| [v0.3.0 technical master plan](v0.3.0-master-plan.md)                                                                   | historical |
| [v0.3.0 model-free research notes](v0.3.0-model-free-research.md)                                                       | historical |
| [v0.3.0 Track C - qualification baseline](v0.3.0-track-c-baseline.md)                                                   | historical |

## Engineering templates

| Document                                                                          | Status   |
| --------------------------------------------------------------------------------- | -------- |
| [<date> - <incident title>](templates/postmortem.md)                              | template |
| [Templates](templates/README.md)                                                  | current  |
| [<version> requirements-to-evidence register](templates/requirements-register.md) | template |

<!-- engineering-index:end -->

Rules of the road: one authoritative location per instruction, commands are tested, and documents are
formatted with Prettier like everything else. Historical records and dated snapshots are marked with a
banner and are not current policy or status.
