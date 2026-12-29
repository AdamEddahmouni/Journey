# Governance

Journey is an independent open-source project. This is a deliberately lightweight description of who
decides what - enough to be predictable, not a corporate charter.

## Roles

The current people in each role are listed in [MAINTAINERS.md](MAINTAINERS.md).

- **Founder / lead maintainer** - owns the project direction, the roadmap, releases, repository settings and
  the final decision on licensing. Currently Adam Eddahmouni.
- **Maintainers** - review and merge changes, triage issues, steward releases. Added when someone has shown
  sustained, high-quality contribution and wants the responsibility.
- **Contributors** - anyone who files a useful issue, improves docs, sends a reviewed PR, or helps others.
  No formal membership is required.
- **Reviewers** - contributors the maintainers trust to review pull requests in an area (`area:*`
  labels). Review does not imply merge rights.
- **Module / area stewards** - regular contributors who help triage issues and docs in a bounded
  area (for example `packages/protocol` or Studio). Stewards coordinate with maintainers; they do not
  merge without maintainer approval.

## How decisions are made

1. **Small technical choices** - the person doing the work decides, explains in the PR, and revises on
   review feedback.
2. **Product or architecture direction** - discussed in an issue; the lead maintainer decides after the
   alternatives are on the table. Significant decisions get an ADR in `docs/decisions/`.
3. **Routine merges** - maintainer review and green CI. The lead maintainer's approval is required while
   there is only one maintainer.
4. **Consequential changes** - security boundaries, protocol compatibility, licenses, repository
   visibility, releases: lead maintainer approval, always.

Lazy consensus applies: if a proposal gets no objection in a reasonable discussion window and a maintainer
is willing to own it, it proceeds.

## Becoming a maintainer

There is no application form. Consistent, thoughtful contributions and reviews over time, good judgment
about scope, and willingness to help others are the criteria. A current maintainer proposes it; the lead
maintainer confirms it. Maintainers can step down at any time. A fuller description of stages and
expectations is in [contributor progression](docs/engineering/contributor-progression.md).

## Design and architecture decisions

Use [RFC and ADR process](docs/engineering/rfc-and-adr-process.md) for when to discuss in issues, when
to write an ADR, and how records are indexed.

## Roadmap

The active roadmap is [docs/product/roadmap.md](docs/product/roadmap.md), with detailed sequencing
in the GitHub issue tracker. The [MVP specification](docs/product/mvp-spec.md) is the v0.1.0
product contract and historical baseline, not the current roadmap. The current roadmap covers the
v0.3 line and the desktop-agent program. It changes by maintainer decision, not by unilateral PR.

## Licensing

Journey is licensed under the Apache License 2.0 - see [LICENSE](LICENSE) and [NOTICE](NOTICE). No CLA
or DCO is required for contributions; see [CONTRIBUTING.md](CONTRIBUTING.md#licensing).

## Changing this document

Open a PR with the proposed change and the reason. Governance changes are significant changes and need lead
maintainer approval.
