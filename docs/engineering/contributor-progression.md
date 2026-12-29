# Contributor progression

Journey is founder-led with transparent decisions. There is no membership roster for casual
contributors; this page describes how participation can grow from a first issue comment to
maintainership. Roles and decision rules are in [GOVERNANCE.md](../../GOVERNANCE.md); the named
people in each role are in [MAINTAINERS.md](../../MAINTAINERS.md).

## Stages

| Stage                     | What it means                                                                   | How you get there                                                                    |
| ------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Community participant** | Asks questions, shares results, helps others in Discussions or issue threads.   | Show up; follow the [code of conduct](../../CODE_OF_CONDUCT.md).                     |
| **Contributor**           | Lands reviewed work: docs, tests, fixes, fixtures, or substantive reviews.      | Open PRs or high-quality issues; no invitation required.                             |
| **Regular contributor**   | Repeated, reliable contributions in one or more areas.                          | Maintainers notice consistent quality, scope discipline and helpful review comments. |
| **Reviewer**              | Reviews PRs in an area with constructive, evidence-based feedback.              | Asked by maintainers or noticed through consistent reviews; no separate roster.      |
| **Module / area steward** | Helps triage, document and scope work for one area (protocol, core, Studio, …). | Lead maintainer or maintainer invites; works with `area:*` labels and ADRs.          |
| **Maintainer**            | Reviews and merges, triages issues, stewards releases with the lead.            | Proposed by a maintainer; confirmed by the lead maintainer (see below).              |
| **Emeritus maintainer**   | Former maintainer who stepped down with thanks.                                 | Listed in [MAINTAINERS.md](../../MAINTAINERS.md) when applicable.                    |

Issue hygiene is shared work; label and milestone changes on consequential items stay with
maintainers.

## First contributions

- Look for [`good first issue`](https://github.com/AdamEddahmouni/Journey/labels/good%20first%20issue)
  and [`help wanted`](https://github.com/AdamEddahmouni/Journey/labels/help%20wanted) in the issue
  tracker. Those labels mean scoped and documented, not merely easy-looking.
- Read [CONTRIBUTING.md](../../CONTRIBUTING.md) for setup and `pnpm verify`.
- For anything beyond a small fix, **open or find an issue first** and say you are working on it.

## Expectations at each stage

**Contributors** are responsible for their submissions (including AI-assisted work). See
[AI contribution policy](ai-contribution-policy.md).

**Regular contributors** are trusted to:

- keep PRs focused and evidence-backed;
- update docs and protocol tests when behavior or contracts change;
- review others’ PRs constructively when asked.

**Reviewers** focus on correctness, scope, tests and evidence in their area. They do not merge
unless they are also maintainers.

**Module / area stewards** keep issues and docs aligned with ADRs and compatibility promises for
their area; they escalate product direction to the lead maintainer.

**Maintainers** additionally:

- enforce [AGENTS.md](../../AGENTS.md), the engineering standard and security boundaries;
- merge when CI is green and review is adequate;
- coordinate release preparation with the lead maintainer;
- decline work that is out of scope or unsafe, with a clear reason.

While only the lead maintainer is listed, **their approval is required for routine merges**.

## Becoming a maintainer

There is no application form. A current maintainer proposes someone when they have shown:

- sustained, high-quality contributions and reviews;
- good judgment about scope and compatibility;
- willingness to help others and steward the project's tone.

The **lead maintainer** confirms or declines the proposal. New maintainers are added to
[MAINTAINERS.md](../../MAINTAINERS.md). Maintainers may step down at any time; emeritus listing is
optional and honest.

## What this is not

- A quota of PRs or a calendar timeline for promotion.
- A path to ownership of the trademark, roadmap or licensing (those stay with the lead maintainer).
- A guarantee of merge for any particular contribution.
