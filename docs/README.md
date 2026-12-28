# Journey documentation

Start where you are:

## Using Journey

| I want to...                                  | Read                                                             |
| --------------------------------------------- | ---------------------------------------------------------------- |
| Install it and record my first demonstration  | [Quick start](usage/quick-start.md)                              |
| Look up a command or option                   | [CLI reference](usage/cli-reference.md)                          |
| Understand browser v1 and desktop v2 projects | [Project format](usage/project-format.md)                        |
| Use the experimental desktop agent            | [Desktop agent](usage/agent.md) · [Studio](usage/studio.md)      |
| Use the graphical interface                   | [Studio guide](usage/studio.md)                                  |
| Present a demonstration live                  | [CLI reference - `present`](usage/cli-reference.md#present-file) |
| Drive Journey from another program            | [Public API](usage/api.md) · [MCP adapter](usage/mcp.md)         |
| Fix something that is not working             | [Troubleshooting](usage/troubleshooting.md)                      |
| Know what is supported where                  | [Compatibility and migration](product/compatibility.md)          |
| Know what Journey stores or sends             | [Privacy](product/privacy.md)                                    |
| See where the product is going                | [Roadmap](product/roadmap.md)                                    |

## Understanding Journey

| Topic                                                | Read                                              |
| ---------------------------------------------------- | ------------------------------------------------- |
| How the engine is put together                       | [Architecture overview](architecture/overview.md) |
| Why the stack and capture method are what they are   | [Decision records](decisions)                     |
| The original v0.1.0 product contract                 | [MVP specification](product/mvp-spec.md)          |
| What is current, proposed, historical, or a template | [Document status rules](#document-status)         |

## Contributing

| Topic                                             | Read                                       |
| ------------------------------------------------- | ------------------------------------------ |
| Set up and send a change                          | [CONTRIBUTING.md](../CONTRIBUTING.md)      |
| The engineering standard, workflow and procedures | [Engineering index](engineering/README.md) |
| How decisions are made                            | [GOVERNANCE.md](../GOVERNANCE.md)          |
| Report a vulnerability                            | [SECURITY.md](../SECURITY.md)              |

## Releases

[Release and maintenance policy](engineering/release-and-maintenance.md) defines when a version
becomes a tagged release. [Repository status](engineering/status.md) shows the current state.
Changes since the last release are in [CHANGELOG.md](../CHANGELOG.md).

<!-- release-index:begin -->

| Version | Date       | State                                           | Notes                              | Evidence                                        |
| ------- | ---------- | ----------------------------------------------- | ---------------------------------- | ----------------------------------------------- |
| `0.3.0` | 2026-12-18 | Qualified milestone; untagged; unpublished      | [Release notes](release/v0.3.0.md) | [Evidence](engineering/v0.3.0-checkpoint-5.md)  |
| `0.2.0` | 2026-12-15 | Qualified milestone; untagged; unpublished      | [Release notes](release/v0.2.0.md) | [Evidence](release/v0.2.0-approval-register.md) |
| `0.1.0` | 2026-12-09 | Qualified release; tagged `v0.1.0`; unpublished | [Release notes](release/v0.1.0.md) | -                                               |

<!-- release-index:end -->

## Document status

Every Markdown document is classified in [manifest.json](manifest.json). The generated index uses
five status values:

- **current**: describes the repository or product now.
- **proposed**: a decision record that is not accepted and does not describe current behavior.
- **snapshot**: dated release notes for a specific release cut, not current status.
- **historical**: a dated record or past plan, not current status or policy.
- **template**: a reusable form, not a filled-in record.

Historical and snapshot documents start with a banner that says so. Current guides, release status
and support limits live in [engineering/status.md](engineering/status.md),
[product/roadmap.md](product/roadmap.md), [product/compatibility.md](product/compatibility.md) and
the usage guides.

## Complete index

<!-- docs-catalog:begin -->

### Start here

#### Repository entry points

| Document                                                      | Status  |
| ------------------------------------------------------------- | ------- |
| [AGENTS.md](../AGENTS.md)                                     | current |
| [Architecture](../ARCHITECTURE.md)                            | current |
| [Changelog](../CHANGELOG.md)                                  | current |
| [CLAUDE.md](../CLAUDE.md)                                     | current |
| [Contributor Covenant Code of Conduct](../CODE_OF_CONDUCT.md) | current |
| [Contributing to Journey](../CONTRIBUTING.md)                 | current |
| [Governance](../GOVERNANCE.md)                                | current |
| [Journey](../README.md)                                       | current |
| [Security](../SECURITY.md)                                    | current |
| [Support](../SUPPORT.md)                                      | current |
| [Third-party notices](../THIRD_PARTY_NOTICES.md)              | current |

### Use Journey

#### Using Journey

| Document                                                                       | Status  |
| ------------------------------------------------------------------------------ | ------- |
| [Desktop agent (`journey agent`)](usage/agent.md)                              | current |
| [Public API and package entry points](usage/api.md)                            | current |
| [Browser engines: Chromium and Blood (experimental)](usage/browser-engines.md) | current |
| [CLI reference](usage/cli-reference.md)                                        | current |
| [MCP adapter](usage/mcp.md)                                                    | current |
| [Project format](usage/project-format.md)                                      | current |
| [Quick start](usage/quick-start.md)                                            | current |
| [Studio guide](usage/studio.md)                                                | current |
| [Troubleshooting](usage/troubleshooting.md)                                    | current |

#### Product and support

| Document                                                      | Status     |
| ------------------------------------------------------------- | ---------- |
| [Compatibility and migration](product/compatibility.md)       | current    |
| [Journey — Definitive MVP specification](product/mvp-spec.md) | historical |
| [Positioning](product/positioning.md)                         | current    |
| [Privacy and data handling](product/privacy.md)               | current    |
| [Roadmap](product/roadmap.md)                                 | current    |

### Understand

#### Architecture

| Document                                          | Status  |
| ------------------------------------------------- | ------- |
| [Architecture overview](architecture/overview.md) | current |

#### Decision records (ADRs)

| Document                                                                                                                                   | Status   |
| ------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| [0001 - Monorepo workspaces and the initial stack](decisions/0001-initial-stack.md)                                                        | current  |
| [0002 - Capture method for the MVP](decisions/0002-capture-method.md)                                                                      | current  |
| [0003 - Presentation stage and run manifest semantics](decisions/0003-presentation-stage-and-manifest.md)                                  | current  |
| [0004 - Motion keyframes as an additive, bounded protocol field](decisions/0004-motion-keyframes.md)                                       | current  |
| [0005 - Semantic keyboard actions for common application workflows](decisions/0005-keyboard-actions.md)                                    | proposed |
| [0006 - Multi-clip presentation composition](decisions/0006-multi-clip-composition.md)                                                     | proposed |
| [0007 - Desktop agent OS automation](decisions/0007-desktop-agent-os-automation.md)                                                        | current  |
| [0008 - Second capture method for desktop perception](decisions/0008-desktop-capture-method.md)                                            | current  |
| [0009 - Desktop project schema version 2](decisions/0009-desktop-project-schema.md)                                                        | current  |
| [0010 - Electron desktop shell](decisions/0010-electron-desktop-shell.md)                                                                  | current  |
| [0011 - Blood browser engine (experimental, discovery and preview)](decisions/0011-blood-next-engine.md)                                   | current  |
| [0012 - Composition caching, frame reuse and bounded workers](decisions/0012-composition-performance.md)                                   | current  |
| [0013 - Discovery cache integrity, preview isolation and bounded batch exports](decisions/0013-discovery-batch-and-preview-integrity.md)   | current  |
| [0014 - Objective profiles, presentation variants and presentation diagnostics](decisions/0014-objective-profiles-variants-diagnostics.md) | current  |
| [Decision records](decisions/README.md)                                                                                                    | current  |
| [NNNN - Short decision title](decisions/template.md)                                                                                       | template |

### Engineering

#### Engineering policy

| Document                                                                                                | Status  |
| ------------------------------------------------------------------------------------------------------- | ------- |
| [Blood Next Engine - benchmarks and findings (Phases 2-4)](engineering/blood-next-engine-benchmarks.md) | current |
| [Blood Next Engine - qualification report](engineering/blood-next-engine.md)                            | current |
| [Capture cadence benchmark](engineering/capture-benchmark.md)                                           | current |
| [Development workflow](engineering/development-workflow.md)                                             | current |
| [Journey Engineering Standard](engineering/engineering-standard.md)                                     | current |
| [Development procedures](engineering/procedures.md)                                                     | current |
| [Project Velocity - composition benchmarks and findings](engineering/project-velocity-benchmarks.md)    | current |
| [Qualification status model](engineering/qualification-status.md)                                       | current |
| [Quality and validation](engineering/quality-and-validation.md)                                         | current |
| [Engineering](engineering/README.md)                                                                    | current |
| [Release and maintenance](engineering/release-and-maintenance.md)                                       | current |
| [Development and verification resource profiles](engineering/resource-profiles.md)                      | current |
| [Repository status](engineering/status.md)                                                              | current |
| [Tooling](engineering/tooling.md)                                                                       | current |

#### Active engineering work

| Document                                                                                       | Status  |
| ---------------------------------------------------------------------------------------------- | ------- |
| [Journey agent implementation roadmap](engineering/agent-implementation-roadmap.md)            | current |
| [Agent M1 progress](engineering/agent-m1-progress.md)                                          | current |
| [Journey desktop agent master plan](engineering/agent-master-plan.md)                          | current |
| [Blood Next Engine - delivery plan (Phases 2-6)](engineering/blood-next-engine-plan.md)        | current |
| [Objective profiles, presentation variants and diagnostics](engineering/objective-profiles.md) | current |
| [Journey Project Velocity - sprint plan and ledger](engineering/project-velocity-plan.md)      | current |

#### Engineering records

| Document                                                                                                                            | Status     |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| [Agent M0 spike implementation plan](engineering/agent-m0-spike-plan.md)                                                            | historical |
| [Agent M0 spike report - retrospective](engineering/agent-m0-spike-report.md)                                                       | historical |
| [Agent M0 spike results](engineering/agent-m0-spike-results.md)                                                                     | historical |
| [Agent protocol slice implementation plan (M1 part 1)](engineering/agent-m1-protocol-plan.md)                                       | historical |
| [Local AI planning qualification (U03)](engineering/ai-qualification.md)                                                            | historical |
| [Independent application qualification - TodoMVC (U04)](engineering/application-qualification.md)                                   | historical |
| [Desktop capture hardening matrix](engineering/capture-hardening.md)                                                                | historical |
| [Grounding qualification: can a local VLM click the right element?](engineering/grounding-qualification.md)                         | historical |
| [Planning-quality benchmark](engineering/intelligence-benchmark.md)                                                                 | historical |
| [J015 qualification - demonstration intelligence](engineering/j015-qualification.md)                                                | historical |
| [J016 qualification - cinematic motion and presentation](engineering/j016-qualification.md)                                         | historical |
| [J017 qualification - media integrity](engineering/j017-qualification.md)                                                           | historical |
| [Linux x64 CLI archive qualification (U07)](engineering/linux-cli-qualification.md)                                                 | historical |
| [Marketing claims manifest](engineering/marketing-claims.md)                                                                        | current    |
| [Before/after run comparison prototype](engineering/run-comparison-prototype.md)                                                    | historical |
| [Flagship demonstrations (v0.2.0)](engineering/showcases.md)                                                                        | historical |
| [v0.2.0 independent final review (R23)](engineering/v0.2.0-final-review.md)                                                         | historical |
| [v0.2.0 performance and reliability evidence (R17 / J023)](engineering/v0.2.0-performance.md)                                       | historical |
| [v0.2.0 platform qualification (R19 / J025)](engineering/v0.2.0-platform-qualification.md)                                          | historical |
| [v0.2.0 campaign progress](engineering/v0.2.0-progress.md)                                                                          | historical |
| [v0.2.0 independent closeout review (R25)](engineering/v0.2.0-r25-closeout.md)                                                      | historical |
| [v0.2.0 release-readiness register (R26-R32)](engineering/v0.2.0-release-readiness-register.md)                                     | historical |
| [v0.2.0 requirements-to-evidence register](engineering/v0.2.0-requirements-register.md)                                             | historical |
| [v0.2.0 security and supply-chain review (R18 / J024)](engineering/v0.2.0-security-review.md)                                       | historical |
| [v0.3.0 checkpoint 2 - local development record](engineering/v0.3.0-checkpoint-2.md)                                                | historical |
| [v0.3.0 checkpoint 3 - creative production and real-world qualification](engineering/v0.3.0-checkpoint-3.md)                        | historical |
| [v0.3.0 checkpoint 4 - product completion and release convergence](engineering/v0.3.0-checkpoint-4.md)                              | historical |
| [v0.3.0 checkpoint 5 - feature freeze, product qualification and release-candidate preparation](engineering/v0.3.0-checkpoint-5.md) | historical |
| [v0.3.0 encoder qualification (issue #48)](engineering/v0.3.0-encoder-qualification.md)                                             | historical |
| [v0.3.0 technical master plan](engineering/v0.3.0-master-plan.md)                                                                   | historical |
| [v0.3.0 model-free research notes](engineering/v0.3.0-model-free-research.md)                                                       | historical |
| [v0.3.0 Track C - qualification baseline](engineering/v0.3.0-track-c-baseline.md)                                                   | historical |

#### Engineering templates

| Document                                                                                      | Status   |
| --------------------------------------------------------------------------------------------- | -------- |
| [<date> - <incident title>](engineering/templates/postmortem.md)                              | template |
| [Templates](engineering/templates/README.md)                                                  | current  |
| [<version> requirements-to-evidence register](engineering/templates/requirements-register.md) | template |

### Releases

#### Release records

| Document                                                          | Status   |
| ----------------------------------------------------------------- | -------- |
| [Journey v0.3.0 - Instrumented demonstrations](release/v0.3.0.md) | snapshot |

#### Release history

| Document                                                                                   | Status     |
| ------------------------------------------------------------------------------------------ | ---------- |
| [GitHub presentation campaign - final report](release/github-polish-report.md)             | historical |
| [GitHub presentation manifest (v0.2.0)](release/github-presentation-manifest.md)           | historical |
| [Launch materials (drafts)](release/launch-materials.md)                                   | historical |
| [License recommendation (draft for founder approval)](release/licensing-recommendation.md) | historical |
| [Provenance and ownership audit](release/provenance-audit.md)                              | historical |
| [Journey v0.1.0](release/v0.1.0.md)                                                        | snapshot   |
| [v0.2.0 founder approval register](release/v0.2.0-approval-register.md)                    | historical |
| [Journey v0.2.0 final approval package](release/v0.2.0-final-report.md)                    | historical |
| [v0.2.0 founder launch package](release/v0.2.0-launch-package.md)                          | historical |
| [Journey v0.2.0-rc - release candidate notes](release/v0.2.0-rc.md)                        | historical |
| [Journey v0.2.0 - Intelligent Demonstrations](release/v0.2.0.md)                           | snapshot   |
| [v0.3.0 release handoff](release/v0.3.0-handoff.md)                                        | historical |
| [Journey v0.3.0 release candidate](release/v0.3.0-rc.md)                                   | historical |

### Project surfaces

#### Specialized documents

| Document                                                                           | Status     |
| ---------------------------------------------------------------------------------- | ---------- |
| [Journey Desktop](../apps/desktop/README.md)                                       | current    |
| [Journey brand](../brand/brand.md)                                                 | current    |
| [Journey motion identity](../brand/motion-identity.md)                             | current    |
| [Brand review package (v0.2.0)](../brand/review.md)                                | historical |
| [Journey examples](../examples/README.md)                                          | current    |
| [Independent showcase: Grafana Analytics](../examples/showcases/grafana/README.md) | current    |
| [Example demonstration videos](../examples/videos/README.md)                       | current    |
| [Tests](../tests/README.md)                                                        | current    |

_119 documents listed, generated from [manifest.json](manifest.json). See that file for the 6 explicit exemptions._
<!-- docs-catalog:end -->
