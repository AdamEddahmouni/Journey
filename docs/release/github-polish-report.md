# GitHub presentation campaign - final report

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

**Status: LOCALLY COMPLETE - REMOTE INTEGRATION NOT AUTHORIZED.**

This report closes the GitHub excellence and repository presentation campaign. The product
implementation was not modified. Every change in this branch is documentation, artwork, templates or
GitHub-facing presentation. Nothing was pushed, merged, tagged, published, deployed or announced, and
no remote issue or setting was changed.

- Repository: `AdamEddahmouni/Journey` (private, default branch `main`)
- Local baseline: `release/v0.2.0-acceptance-corrections` at `565d6e1`
- Work branch: `docs/github-polish` (based on the baseline above)
- Founder package: `Journey-GitHub-Polish-Acceptance.zip` (+ `.sha256`)

## 1. Initial and final state

| Area                 | Initial                                                           | Final                                                                                                                                                     |
| -------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| README               | Good technical README, old tagline, "Studio Lite", stale demo GIF | Product-led README: hero, flagship demo, what/why, quick start, Studio, CLI, architecture, examples, docs, compatibility, contributing, security, license |
| Hero artwork         | Old tagline "From working app to product demonstration."          | "Product demos that look directed."                                                                                                                       |
| Social preview       | Old tagline, "v0.2.0"                                             | New positioning, "v0.2.0-rc"                                                                                                                              |
| Demo GIF             | Previous recording (v0.1.0 era), 355 KB                           | Latest qualified Journey website recording, 880 px/10 fps, 955 KB                                                                                         |
| Docs index           | None at `docs/` root                                              | `docs/README.md` navigable by audience                                                                                                                    |
| v0.2.0 release notes | Technical RC note only                                            | Polished notes draft `docs/release/v0.2.0.md`, clearly NOT RELEASED                                                                                       |
| Roadmap              | Issue tracker only                                                | `docs/product/roadmap.md` (no dates, no promises)                                                                                                         |
| Issue forms          | Bug + feature                                                     | Plus documentation and application-compatibility forms, and a chooser config                                                                              |
| PR template          | Functional                                                        | Summary / motivation / changes / testing / compatibility / media / security / notes                                                                       |
| Studio naming        | Mixed "Studio Lite"                                               | Current-facing docs say "Studio"; historical records unchanged                                                                                            |
| Remote changes       | -                                                                 | Fully specified in [github-presentation-manifest.md](github-presentation-manifest.md), not executed                                                       |

## 2. Findings register

Resolved in this branch:

1. README hero and site metadata used the previous tagline instead of the product positioning.
2. The README demo GIF did not represent the v0.2.0 candidate.
3. `docs/` had no top-level navigation index.
4. There was no user-facing v0.2.0 release-notes draft distinct from the technical RC note.
5. `CONTRIBUTING.md` claimed Linux media export was unqualified; `compatibility.md` says it is qualified with FFmpeg. Reconciled to the compatibility page.
6. "Studio Lite" was inconsistent across current-facing pages (README, site, Studio guide, quick start, CLI reference, architecture, AGENTS.md). Reconciled to "Studio", keeping the old name in historical records (v0.1.0 notes, MVP spec, changelog, ADR 0001).
7. Missing issue forms for documentation and application compatibility.
8. PR template lacked compatibility and security prompts.
9. No public roadmap document.
10. The website still advertised the old tagline and "Studio Lite".

Documented but not resolved locally (remote or founder decisions):

11. Remote description still contains "automated"; topics include `ai-agents`; social preview may be unset - manifest M1/M2/M4.
12. Six open issues are already resolved by the v0.2.0 candidate - manifest M7.
13. Branch protection is unavailable on the current GitHub plan - manifest M11.
14. GitHub Actions fails with an account-level `startup_failure` that the available token cannot diagnose - founder gate F-01.
15. No license has been selected - founder gate F-02. No license badge was added.
16. Human visual acceptance of the showcase recordings is pending - founder gate F-03.
17. PR #41 and the release chain are not merged to `main` - founder gate F-05.

## 3. Research references

Research was done during this session against current material:

- GitHub README best-practice writeups (2026): lead with a specific value proposition, show the product
  immediately, a quick start of five commands or fewer, only meaningful badges, docs links, and a
  contribution path.
- GitHub maintainer community discussion #153817 (issue labels and templates, milestones, Discussions,
  automation).
- Open-source maintainer playbooks (2025-2026) on issue intake, contributor experience and repository
  special files.
- GitHub's own rendering was used for the final check: the README was rendered through the GitHub
  Markdown API, not assumed to be correct.

Patterns adopted: product first, visual proof early, honest badges, a small navigable README with deep
material in `docs/`, forms as input validation, and a labelled/triaged issue tracker. Patterns
deliberately not copied: star badges, huge feature tables, emoji-heavy headers, and fake community
activity.

## 4. Repository organization and hygiene

- Root layout audited: conventional (`apps/`, `packages/`, `tests/`, `docs/`, `brand/`, `site/`,
  `scripts/`, standard project files). No reorganization was made - the structure is already
  intentional.
- 238 tracked files, about 5.6 MB of tracked content. No Git LFS needed.
- `.gitignore` already excludes `artifacts/`, `recordings/`, `exports/`, `node_modules/`, build output
  and `.env*`. Authorized sessions default to `artifacts/sessions/`, which is ignored - a session file
  cannot be committed by accident through the documented path.
- Secret scan: no credential-like pattern in tracked files or across all reachable history diffs.
- No generated media is tracked; the few committed demo videos predate this campaign and are small.
- Package inclusion rules were not changed; no packaging-related content moved.

## 5. Issues, labels and milestones

The remote tracker was inspected read-only: 40 open issues, PR #41, nine milestones (`v0.2` to
`v1.0`), and 22 labels.

- Four issues are verified resolved by the candidate and are proposed for closure: #1 (sessions), #8
  (Studio undo/redo/duplicate), #16 (WebM/GIF), #18 (live presentation).
- Two conditional founder decisions: #26 stays **open** and is proposed to be rescoped to native Linux
  qualification (WSL2 is qualified; native Linux has not been separately established); #31 closes after
  the license is selected, since distribution is still unauthorized.
- Four are partially addressed and should keep their milestone with an updated scope: #2, #3, #7, #10.
- Three status labels are proposed (`needs-triage`, `blocked`, `needs-reproduction`); nothing is removed.
- `v0.2` is proposed to be renamed `v0.2.0`. No speculative milestone is created; release acceptance is
  tracked by the approval register, not a fake milestone.

Exact commands and the full disposition table: [github-presentation-manifest.md](github-presentation-manifest.md).

## 6. Contributor experience

- `CONTRIBUTING.md` stays accurate about the no-contribution-before-license policy; its platform line was corrected.
- `CODE_OF_CONDUCT.md` and `GOVERNANCE.md` were reviewed and left unchanged - they are proportionate and current.
- New issue forms: documentation problem and application compatibility report. The compatibility form
  asks for application, environment, planning mode, reproduction, expected/actual and sanitized logs,
  and requires confirmation that no credentials or session files are included.
- The PR template is concise and now covers compatibility and security implications.
- Discussions stay enabled but unseeded; proposed categories are in the manifest.

## 7. CI and security

- Workflows were reviewed: CI (`verify` + opt-in recording on `main`), Pages (main only) and the
  private release-candidate packaging (manual, never publishes).
- Actions are pinned by commit SHA, permissions are least-privilege (`contents: read`), and
  `persist-credentials: false` is set on checkouts.
- No workflow change was required. Read-only run history shows successful CI runs earlier on 2026-12-09 (1m34s on a PR, 1m45s on `main`), then three runs from 22:22 that fail with `startup_failure` in 0-1 s. That pattern is consistent with an account-level problem (for example billing or a spending limit), not a workflow syntax error. It cannot be diagnosed with the available token (F-01). No check was bypassed and no billing was touched.
- Secret/credential handling in the product is documented in `SECURITY.md`; no new surface was added.
- Security settings recommendations: Dependabot alerts and updates, dependency graph and private
  vulnerability reporting where available. Secret scanning and code scanning require paid GitHub
  Security products on a private repository and are explicitly not enabled.
- Branch protection is not available on the current plan (API: HTTP 403, "Upgrade to GitHub Pro or make
  this repository public"). Recorded as blocked; re-enable when the repo is public or the plan changes.

## 8. Release presentation

- `docs/release/v0.2.0.md`: Journey v0.2.0 "Intelligent Demonstrations" notes - overview, highlights,
  flagship showcases, compatibility, installation, environments, limitations, distribution assets and
  contributors. Marked NOT RELEASED.
- Changelog: top section stays `0.2.0-rc.1 - Unreleased` and now links both the technical RC note and the
  release notes.
- Distribution inventory verified under `artifacts/packaging/`: source archive, CLI deployment zip,
  `SHA256SUMS`, SBOM, inventory, content manifest. These must be regenerated at the final release commit.
- Publication remains founder-gated (F-01..F-06).

## 9. Verification

`pnpm verify` (build, lint, format check, link check, typecheck, full test suite) was run in this
session on Windows 11, Node 22, pnpm 11:

```
31 test files passed | 6 skipped (37)
262 tests passed | 10 skipped (272)
Duration 95.2 s
```

That matches the qualified v0.2.0 baseline (262 passing, 10 opt-in skips). Additional checks:

- `node scripts/render-brand.mjs` regenerated all brand PNGs successfully.
- The README was rendered through GitHub's own Markdown API and inspected in dark, light and
  narrow-screen layouts (`artifacts/preview/`).
- Secret scan of tracked files and all reachable history diffs: no matches.
- The refreshed demo GIF was decoded and sampled visually.

`pnpm record:e2e` was **not** run: this branch changes no capture, motion, compositor or encoding code.
Nothing here claims it passed.

## 10. Independent review

An independent review pass was run as a fresh-context subagent over the README, docs index, release
notes, manifest, roadmap and templates, under five reviewer perspectives (maintainer, designer,
technical writer, DX engineer, security).

Findings and resolution (no blockers were raised):

| #   | Perspective         | Finding                                                                             | Resolution                                                                                                                                  |
| --- | ------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Security            | README privacy/containment claims were absolute while the linked docs are qualified | Accepted: local-first text now names AI-assisted uploads and links Privacy; containment now says top-level navigation and links SECURITY.md |
| 2   | Maintainer / writer | Release notes mixed internal approval state into the release body                   | Accepted: internal status and packaging moved to a clearly marked block; the manifest says to strip it                                      |
| 3   | Maintainer          | A `v0.2.0` tag would ship `0.2.0-rc.1` packages and an Unreleased changelog         | Accepted: the manifest now requires an explicit version decision before tagging                                                             |
| 4   | Maintainer          | Milestone rename hardcoded milestone ID 1                                           | Accepted: resolve the milestone by title first                                                                                              |
| 5   | Maintainer          | Manifest said three scope updates but listed four; #7 was left as an open question  | Accepted: count corrected; #7's remaining work is stated                                                                                    |
| 6   | Security            | Absence of `security_and_analysis` was read as "nothing enabled"                    | Accepted: reworded as inconclusive                                                                                                          |
| 7   | Maintainer          | #26 was a conditional close and #31 is blocked by the license decision              | Accepted: both moved to a founder-decision section                                                                                          |
| 8   | Design              | The "Why Journey" table read as an unfinished comparison                            | Accepted: converted to labelled bullets                                                                                                     |
| 9   | Product             | Preset list omitted the 720p 16:9 stage                                             | Accepted in the README and the release notes                                                                                                |
| 10  | Writer              | Docs index carried a drafting note and a vague `present` link                       | Accepted: note removed, anchor targeted                                                                                                     |
| 11  | Product             | Roadmap said "qualified" and carried an unrelated commercial reference              | Accepted: "platform-qualified"; the unrelated reference was removed                                                                         |
| 12  | Writer              | Release-note intro was generic marketing                                            | Accepted: replaced with a concrete capability sentence                                                                                      |
| 13  | DX                  | Showcase videos are unavailable to a reader because `artifacts/` is not committed   | Accepted: release notes say so and point to the committed Grafana project                                                                   |
| 14  | Maintainer / DX     | PR template lacked a tests prompt; compatibility form was pre-labelled `bug`        | Accepted: tests checkbox added; the form starts at `needs-triage`                                                                           |

Limitations: the reviewer shares the same model family and repository context; it is a second
pass, not an external human review. Human visual acceptance of the showcase media remains pending
(F-03).

## 11. Outstanding limitations

- Remote metadata, labels, issues and settings are not changed (manifest only).
- The repository is private; external links in the README point at a private URL until publication.
- No license is selected, so the license badge and contribution invitation are deliberately absent.
- macOS remains unqualified.
- GitHub Actions cannot run remotely until F-01 is resolved.
- The site is only deployed from `main`; the edited `site/index.html` is local until merged.

## 12. Exact remote actions awaiting approval

See [github-presentation-manifest.md](github-presentation-manifest.md), sections M1-M12. Summary:
description, topics, social preview, three labels, milestone rename, four proposed issue closures, two
conditional founder decisions (#26 stays open and is rescoped to native Linux; #31 waits on the
license), four issue scope updates, discussion categories, security toggles, and the release.

## 13. Local artifacts

- Branch: `docs/github-polish`
- Founder package: `Journey-GitHub-Polish-Acceptance.zip` and `.sha256`
- Rendered previews: `artifacts/preview/` (dark, light, narrow README renders; site screenshot)
- Brand renders: `.github/assets/` from `node scripts/render-brand.mjs`
