# RFC and ADR process

Journey keeps decision-making lightweight: most work is a focused issue and pull request.
This page explains when to discuss first, when to write a short **request for comments (RFC)**,
and when to record an **architecture decision record (ADR)**.

Governance roles and merges are in [GOVERNANCE.md](../../GOVERNANCE.md). The ADR index lives in
[docs/decisions/README.md](../decisions/README.md).

## Choose the right venue

| Situation                                                                  | Venue                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bug, small fix, docs typo, test gap                                        | Issue (bug template) or direct PR if trivial                                                                                                                                                                                                 |
| Feature idea or UX change                                                  | Issue (feature template) or [Discussions](https://github.com/AdamEddahmouni/Journey/discussions) before large implementation                                                                                                                 |
| Design with trade-offs, multiple valid approaches, or cross-package impact | **RFC** in an issue (or Discussion) before substantial code                                                                                                                                                                                  |
| Accepted direction that should outlive the PR thread                       | **ADR** in `docs/decisions/`                                                                                                                                                                                                                 |
| Security-sensitive behavior                                                | Report vulnerabilities via private reporting in [SECURITY.md](../../SECURITY.md); use an **RFC** (issue or Discussion) for planned security or design changes before large implementation; ADR when the threat model or boundary is accepted |

Lazy consensus applies: if maintainers do not object after a reasonable discussion window and
someone will own the work, implementation can proceed (see [GOVERNANCE.md](../../GOVERNANCE.md)).

## RFC (request for comments)

An **RFC** here is not a separate document series. It is a **public design thread** that:

1. States the problem and constraints (including compatibility and security).
2. Lists realistic options and why some were rejected.
3. Proposes a default recommendation and asks for objections or alternatives.
4. Links follow-up implementation issues or PRs.

Use an issue title such as `RFC: …` or start a Discussion with the same prefix when the audience
is broader than implementers. Significant product or architecture direction needs lead maintainer
awareness before large PRs land.

**When an RFC is enough:** the decision is reversible, localized, or will be captured in code and
tests without needing a permanent record.

**When to escalate to an ADR:** the decision affects protocol versions, security boundaries,
licensing, storage formats, or long-lived platform choices.

## ADR (architecture decision record)

ADRs are the durable record of **accepted** (or explicitly rejected) direction.

1. Copy [docs/decisions/template.md](../decisions/template.md).
2. Assign the next four-digit number and a short file name: `NNNN-short-title.md`.
3. Set status to `proposed` while discussion is open; move to `accepted` when the lead maintainer
   agrees (significant changes always need lead maintainer approval).
4. Register the document in `docs/manifest.json`.
5. Run `pnpm docs:sync` so the decisions index in `docs/decisions/README.md` updates, then `pnpm check:docs`.

Accepted ADRs are **not rewritten**. If direction changes, add a new ADR that supersedes the old
one and mark the previous record `superseded` with a link.

## Compatibility and deprecation

User-visible contracts (project `schemaVersion`, CLI commands, closed action sets) must align with
[compatibility.md](../product/compatibility.md) and [deprecation-policy.md](deprecation-policy.md).
A breaking protocol change requires a new schema version and tests in `packages/protocol` first.

## Related reading

- [Development workflow](development-workflow.md) — task classification and evidence.
- [Development procedures](procedures.md) — build-versus-reuse and release-class work.
- [Deprecation policy](deprecation-policy.md).
