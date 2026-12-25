# Journey documentation

Start where you are:

## Using Journey

| I want to...                                 | Read                                                             |
| -------------------------------------------- | ---------------------------------------------------------------- |
| Install it and record my first demonstration | [Quick start](usage/quick-start.md)                              |
| Look up a command or option                  | [CLI reference](usage/cli-reference.md)                          |
| Understand the project file                  | [Project format](usage/project-format.md)                        |
| Use the graphical interface                  | [Studio guide](usage/studio.md)                                  |
| Present a demonstration live                 | [CLI reference - `present`](usage/cli-reference.md#present-file) |
| Drive Journey from another program           | [Public API](usage/api.md) · [MCP adapter](usage/mcp.md)         |
| Fix something that is not working            | [Troubleshooting](usage/troubleshooting.md)                      |
| Know what is supported where                 | [Compatibility and migration](product/compatibility.md)          |
| Know what Journey stores or sends            | [Privacy](product/privacy.md)                                    |
| See where the product is going               | [Roadmap](product/roadmap.md)                                    |

## Understanding Journey

| Topic                                              | Read                                              |
| -------------------------------------------------- | ------------------------------------------------- |
| How the engine is put together                     | [Architecture overview](architecture/overview.md) |
| Why the stack and capture method are what they are | [Decision records](decisions)                     |
| The original v0.1.0 product contract               | [MVP specification](product/mvp-spec.md)          |

## Contributing

| Topic                                             | Read                                       |
| ------------------------------------------------- | ------------------------------------------ |
| Set up and send a change                          | [CONTRIBUTING.md](../CONTRIBUTING.md)      |
| The engineering standard, workflow and procedures | [Engineering index](engineering/README.md) |
| How decisions are made                            | [GOVERNANCE.md](../GOVERNANCE.md)          |
| Report a vulnerability                            | [SECURITY.md](../SECURITY.md)              |

## Releases

| Topic                        | Read                                                                  |
| ---------------------------- | --------------------------------------------------------------------- |
| What changed                 | [Changelog](../CHANGELOG.md)                                          |
| The v0.2.0 release candidate | [v0.2.0-rc](release/v0.2.0-rc.md) · [v0.2.0 notes](release/v0.2.0.md) |
| The first release            | [v0.1.0](release/v0.1.0.md)                                           |
| The v0.2.0 campaign closeout | [v0.2.0 final report](release/v0.2.0-final-report.md)                 |
| Licensing status             | [Licensing recommendation](release/licensing-recommendation.md)       |

## Complete index

<!-- docs-catalog:begin -->

| Folder       | Document                                                                                                                            |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| architecture | [Architecture overview](architecture/overview.md)                                                                                   |
| decisions    | [0001 - Monorepo workspaces and the initial stack](decisions/0001-initial-stack.md)                                                 |
| decisions    | [0002 - Capture method for the MVP](decisions/0002-capture-method.md)                                                               |
| decisions    | [0003 - Presentation stage and run manifest semantics](decisions/0003-presentation-stage-and-manifest.md)                           |
| decisions    | [0004 - Motion keyframes as an additive, bounded protocol field](decisions/0004-motion-keyframes.md)                                |
| decisions    | [0005 - Semantic keyboard actions for common application workflows](decisions/0005-keyboard-actions.md)                             |
| decisions    | [0006 - Multi-clip presentation composition](decisions/0006-multi-clip-composition.md)                                              |
| decisions    | [0007 - Desktop agent OS automation](decisions/0007-desktop-agent-os-automation.md)                                                 |
| decisions    | [0008 - Second capture method for desktop perception](decisions/0008-desktop-capture-method.md)                                     |
| decisions    | [0009 - Desktop project schema version 2](decisions/0009-desktop-project-schema.md)                                                 |
| decisions    | [Decision records](decisions/README.md)                                                                                             |
| decisions    | [NNNN - Short decision title](decisions/template.md)                                                                                |
| engineering  | [Engineering](engineering/README.md)                                                                                                |
| engineering  | [Journey agent implementation roadmap](engineering/agent-implementation-roadmap.md)                                                 |
| engineering  | [Agent M0 spike implementation plan](engineering/agent-m0-spike-plan.md)                                                            |
| engineering  | [Agent M1 progress](engineering/agent-m1-progress.md)                                                                               |
| engineering  | [Agent protocol slice implementation plan (M1 part 1)](engineering/agent-m1-protocol-plan.md)                                       |
| engineering  | [Journey desktop agent master plan](engineering/agent-master-plan.md)                                                               |
| engineering  | [Local AI planning qualification (U03)](engineering/ai-qualification.md)                                                            |
| engineering  | [Independent application qualification - TodoMVC (U04)](engineering/application-qualification.md)                                   |
| engineering  | [Capture cadence benchmark](engineering/capture-benchmark.md)                                                                       |
| engineering  | [Desktop capture hardening matrix](engineering/capture-hardening.md)                                                                |
| engineering  | [Development workflow](engineering/development-workflow.md)                                                                         |
| engineering  | [Journey Engineering Standard](engineering/engineering-standard.md)                                                                 |
| engineering  | [Grounding qualification: can a local VLM click the right element?](engineering/grounding-qualification.md)                         |
| engineering  | [Planning-quality benchmark](engineering/intelligence-benchmark.md)                                                                 |
| engineering  | [J015 qualification - demonstration intelligence](engineering/j015-qualification.md)                                                |
| engineering  | [J016 qualification - cinematic motion and presentation](engineering/j016-qualification.md)                                         |
| engineering  | [J017 qualification - media integrity](engineering/j017-qualification.md)                                                           |
| engineering  | [Linux x64 CLI archive qualification (U07)](engineering/linux-cli-qualification.md)                                                 |
| engineering  | [Development procedures](engineering/procedures.md)                                                                                 |
| engineering  | [Quality and validation](engineering/quality-and-validation.md)                                                                     |
| engineering  | [Release and maintenance](engineering/release-and-maintenance.md)                                                                   |
| engineering  | [Development and verification resource profiles](engineering/resource-profiles.md)                                                  |
| engineering  | [Flagship demonstrations (v0.2.0)](engineering/showcases.md)                                                                        |
| engineering  | [Repository status](engineering/status.md)                                                                                          |
| engineering  | [Templates](engineering/templates/README.md)                                                                                        |
| engineering  | [<date> - <incident title>](engineering/templates/postmortem.md)                                                                    |
| engineering  | [<version> requirements-to-evidence register](engineering/templates/requirements-register.md)                                       |
| engineering  | [Tooling](engineering/tooling.md)                                                                                                   |
| engineering  | [v0.2.0 independent final review (R23)](engineering/v0.2.0-final-review.md)                                                         |
| engineering  | [v0.2.0 performance and reliability evidence (R17 / J023)](engineering/v0.2.0-performance.md)                                       |
| engineering  | [v0.2.0 platform qualification (R19 / J025)](engineering/v0.2.0-platform-qualification.md)                                          |
| engineering  | [v0.2.0 campaign progress](engineering/v0.2.0-progress.md)                                                                          |
| engineering  | [v0.2.0 independent closeout review (R25)](engineering/v0.2.0-r25-closeout.md)                                                      |
| engineering  | [v0.2.0 release-readiness register (R26-R32)](engineering/v0.2.0-release-readiness-register.md)                                     |
| engineering  | [v0.2.0 requirements-to-evidence register](engineering/v0.2.0-requirements-register.md)                                             |
| engineering  | [v0.2.0 security and supply-chain review (R18 / J024)](engineering/v0.2.0-security-review.md)                                       |
| engineering  | [v0.3.0 checkpoint 2 - local development record](engineering/v0.3.0-checkpoint-2.md)                                                |
| engineering  | [v0.3.0 checkpoint 3 - creative production and real-world qualification](engineering/v0.3.0-checkpoint-3.md)                        |
| engineering  | [v0.3.0 checkpoint 4 - product completion and release convergence](engineering/v0.3.0-checkpoint-4.md)                              |
| engineering  | [v0.3.0 checkpoint 5 - feature freeze, product qualification and release-candidate preparation](engineering/v0.3.0-checkpoint-5.md) |
| engineering  | [v0.3.0 encoder qualification (issue #48)](engineering/v0.3.0-encoder-qualification.md)                                             |
| engineering  | [v0.3.0 technical master plan](engineering/v0.3.0-master-plan.md)                                                                   |
| engineering  | [v0.3.0 model-free research notes](engineering/v0.3.0-model-free-research.md)                                                       |
| engineering  | [v0.3.0 Track C - qualification baseline](engineering/v0.3.0-track-c-baseline.md)                                                   |
| product      | [Compatibility and migration](product/compatibility.md)                                                                             |
| product      | [Journey — Definitive MVP specification](product/mvp-spec.md)                                                                       |
| product      | [Positioning](product/positioning.md)                                                                                               |
| product      | [Privacy and data handling](product/privacy.md)                                                                                     |
| product      | [Roadmap](product/roadmap.md)                                                                                                       |
| release      | [GitHub presentation campaign - final report](release/github-polish-report.md)                                                      |
| release      | [GitHub presentation manifest (v0.2.0)](release/github-presentation-manifest.md)                                                    |
| release      | [Launch materials (drafts)](release/launch-materials.md)                                                                            |
| release      | [License recommendation (draft for founder approval)](release/licensing-recommendation.md)                                          |
| release      | [Provenance and ownership audit](release/provenance-audit.md)                                                                       |
| release      | [Journey v0.1.0](release/v0.1.0.md)                                                                                                 |
| release      | [v0.2.0 founder approval register](release/v0.2.0-approval-register.md)                                                             |
| release      | [Journey v0.2.0 final approval package](release/v0.2.0-final-report.md)                                                             |
| release      | [v0.2.0 founder launch package](release/v0.2.0-launch-package.md)                                                                   |
| release      | [Journey v0.2.0-rc - release candidate notes](release/v0.2.0-rc.md)                                                                 |
| release      | [Journey v0.2.0 - Intelligent Demonstrations](release/v0.2.0.md)                                                                    |
| release      | [v0.3.0 release handoff](release/v0.3.0-handoff.md)                                                                                 |
| release      | [Journey v0.3.0 release candidate](release/v0.3.0-rc.md)                                                                            |
| release      | [Journey v0.3.0 - Instrumented demonstrations](release/v0.3.0.md)                                                                   |
| usage        | [Desktop agent (`journey agent`)](usage/agent.md)                                                                                   |
| usage        | [Public API and package entry points](usage/api.md)                                                                                 |
| usage        | [CLI reference](usage/cli-reference.md)                                                                                             |
| usage        | [MCP adapter](usage/mcp.md)                                                                                                         |
| usage        | [Project format](usage/project-format.md)                                                                                           |
| usage        | [Quick start](usage/quick-start.md)                                                                                                 |
| usage        | [Studio guide](usage/studio.md)                                                                                                     |
| usage        | [Troubleshooting](usage/troubleshooting.md)                                                                                         |

_83 documents, generated from the tree._
<!-- docs-catalog:end -->
