# GitHub presentation manifest (v0.2.0)

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Every proposed change to the remote repository, in one place. The founder authorized the
non-public items on 2026-12-15, so **a subset has been executed** (below); the rest stays pending.
The local documentation and assets in this branch are prepared; any remaining remote mutation
requires founder approval (see the [approval register](v0.2.0-approval-register.md)).

Applied on 2026-12-15: M1 (description), M2 (topics), M5 (labels), M6 (milestone rename), M7 (four
issues closed), M8 (four scope comments), #26 (rescoped to native Linux), #31 (license comment), and
the free security toggles (Dependabot alerts and security updates). M4 (social preview) and M9
(Discussions categories) are UI-only; M11 (branch protection) remains blocked while the repository
is private; M12 (release) was not executed. The repository is still private.

Remote state was inspected read-only with `gh` on 2026-12-12. Commands are written for
`gh` where GitHub supports them; UI-only actions say so.

Repository: `AdamEddahmouni/Journey` · default branch `main` · **private** · Apache-2.0 (selected 2026-12-15).

## 0. Summary of proposed changes

| #   | Area              | Change                                                           | Approval                 |
| --- | ----------------- | ---------------------------------------------------------------- | ------------------------ |
| M1  | Description       | Replace the current description                                  | Yes                      |
| M2  | Topics            | Remove `ai-agents`; add `video-rendering`, `presentation`, `mcp` | Yes                      |
| M3  | Website           | Keep the GitHub Pages URL                                        | No (confirm it resolves) |
| M4  | Social preview    | Upload `.github/assets/social-preview.png`                       | Yes                      |
| M5  | Labels            | Add `needs-triage`, `blocked`, `needs-reproduction`              | Yes                      |
| M6  | Milestones        | Rename `v0.2` to `v0.2.0`; no new speculative milestones         | Yes                      |
| M7  | Issues            | Close 4 resolved issues; 2 more need a founder decision          | Yes                      |
| M8  | Issues            | Update the scope of 4 partially addressed issues                 | Yes                      |
| M9  | Discussions       | Keep enabled; add named categories                               | Yes                      |
| M10 | Security          | Enable what the free plan offers; record the rest as plan-gated  | Yes                      |
| M11 | Branch protection | Not available on this plan; record as blocked                    | No (blocked)             |
| M12 | Release           | Draft the v0.2.0 release only after F-01..F-06                   | Yes                      |

## 1. Repository metadata

### M1 - Description

- **Current:** "An intelligent, local-first presentation engine that transforms real websites and web applications into cinematic, automated, and repeatable product demonstrations."
- **Proposed:** "An intelligent, local-first presentation engine that turns real websites and web applications into cinematic, repeatable product demonstrations."
- **Why:** Drops "automated", which misrepresents a directed engine, and aligns with the README.
- **Command (proposed):**

```sh
gh repo edit AdamEddahmouni/Journey --description "An intelligent, local-first presentation engine that turns real websites and web applications into cinematic, repeatable product demonstrations."
```

### M2 - Topics

- **Current (9):** `ai-agents`, `browser-automation`, `developer-tools`, `local-first`, `playwright`, `product-demo`, `screen-recording`, `typescript`, `video-generation`
- **Proposed (11):** remove `ai-agents`; keep the rest; add `video-rendering`, `presentation`, `mcp`.
- **Why:** `ai-agents` implies Journey is an agent framework; AI planning is optional and bounded. The three additions are capabilities that actually exist. No keyword stuffing.
- **Command (proposed):**

```sh
gh repo edit AdamEddahmouni/Journey \
  --add-topic video-rendering,presentation,mcp \
  --remove-topic ai-agents
```

### M3 - Website

- **Current:** `https://adameddahmouni.github.io/Journey/`
- **Proposed:** keep. Verify the URL loads after the site change is deployed from `main`.
- Pages is configured; the `Pages` workflow deploys `site/` on `main` only.

### M4 - Social preview

- **Current:** unknown / likely default.
- **Proposed:** upload `.github/assets/social-preview.png` (1280x640, GitHub's documented size).
- **Why:** link previews currently show no product identity. The artwork uses the Ink/Signal palette, the lockup, the positioning line and a real recorded frame.
- **Action:** GitHub has no `gh` command for this. Settings → General → Social preview → upload. Founder approval required before upload.

## 2. Labels

The existing taxonomy is already good: type (`bug`, `enhancement`, `documentation`, `duplicate`, `invalid`, `question`, `wontfix`), area (`area:core`, `area:capture`, `area:cli`, `area:protocol`, `area:studio`, `area:docs`, `area:security`, `area:brand`), contribution (`good first issue`, `help wanted`) and `roadmap`, `accessibility`.

### M5 - Proposed additions

```sh
gh label create "needs-triage" --repo AdamEddahmouni/Journey --color FBCA04 --description "Not yet reviewed by a maintainer"
gh label create "blocked" --repo AdamEddahmouni/Journey --color B60205 --description "Waiting on an external decision or dependency"
gh label create "needs-reproduction" --repo AdamEddahmouni/Journey --color D876E3 --description "Cannot confirm until the report is reproduced"
```

No label is removed. `roadmap` and the area labels carry the milestone work; adding a status layer of three labels is enough.

## 3. Milestones

- **Current:** `v0.2` … `v1.0`, all open, mapped to the post-v0.1.0 roadmap.
- **Proposed:**

```sh
# Resolve the milestone by title first - do not assume its numeric id.
$milestone = gh api repos/AdamEddahmouni/Journey/milestones --jq '.[] | select(.title=="v0.2") | .number'
gh api "repos/AdamEddahmouni/Journey/milestones/$milestone" -X PATCH -f title=v0.2.0
```

- **Why:** the milestone line is the v0.2.0 release line; the exact name matches the release.
- **No `v0.1.0` milestone is created:** it would hold zero issues and duplicate the release and tag history. Completed history belongs to releases and tags, not an empty milestone.
- **No new "release acceptance" milestone is created:** acceptance is tracked by the approval register, not by a fake milestone.
- Future milestones `v0.3` … `v1.0` stay as they are; they represent direction, not commitments.

## 4. Issue dispositions

40 open issues were inspected. Each disposition below is a _proposal_: the code evidence was checked locally for the "resolved" ones, and nothing is closed remotely during this campaign.

### M7 - Proposed close (resolved by the v0.2.0 candidate)

| Issue | Title                                                            | Evidence                                                                                                                                                                                       |
| ----- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1    | support authenticated sessions through an opt-in browser profile | v0.2.0 ships `journey session save/clear` and `--storage-state` (a local storage-state file rather than a persistent browser profile). Same intent; note the mechanism in the closing comment. |
| #8    | undo, redo and step duplication in Studio                        | Implemented in `apps/studio/src/App.tsx` (undo/redo stacks, keyboard shortcuts) and `StepList.tsx` (duplicate).                                                                                |
| #16   | GIF and WebM export                                              | Implemented: `journey export --format`, engine media tests, Studio export. GIF bounded to 1280x720 at 20 fps.                                                                                  |
| #18   | live presentation mode                                           | Implemented: `journey present <file>` runs the validated project step by step under viewer control.                                                                                            |

Proposed comment for each: a short statement of what shipped, the command or file proving it, and
"reopen if this does not cover your case". Commands (proposed, one per issue):

```sh
gh issue close <n> --repo AdamEddahmouni/Journey --comment "<evidence summary>"
```

### Conditional founder decisions

| Issue | Title                                               | Situation                                                                                                                                     | Proposed action                                                                                                                                                                                                                           |
| ----- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #26   | qualify: Linux capture and export                   | WSL2 Ubuntu is qualified (build, tests, media with FFmpeg). Native Linux was not separately qualified. **Keep open.**                         | Rescope to native Linux: retitle `qualify: native Linux capture and export`, note the WSL2 qualification, and define acceptance as `pnpm verify` plus `record:e2e` on a native Linux install with FFmpeg, recorded in `compatibility.md`. |
| #31   | dependency license audit before public distribution | The audit exists (`docs/release/provenance-audit.md`, license inventory, `THIRD_PARTY_NOTICES.md`), but public distribution still needs F-02. | Keep open until the license is selected and distribution is approved, then close with the audit as evidence.                                                                                                                              |

Proposed comment for #26: "WSL2 Ubuntu is qualified for capture and export with FFmpeg. Native Linux has not been separately established, so this stays open and is rescoped to native Linux qualification: `pnpm verify` and `record:e2e` on a native Linux install, documented in docs/product/compatibility.md."

### M8 - Proposed scope update (partially addressed, keep open)

| Issue | Title                                                        | What exists                                                            | What remains                               |
| ----- | ------------------------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------ |
| #2    | richer discovery for forms, tabs, dialogs and page hierarchy | Views, sections, transitions, prerequisites and optional state probing | Deeper form/dialog semantics and hierarchy |
| #3    | multi-page demonstration planning across discovered pages    | The planner follows one related page                                   | True multi-page plans                      |
| #7    | per-step motion editor for easing, zoom and cursor speed     | Studio has per-step motion fields and a camera-zoom override           | Easing and cursor-speed controls           |
| #10   | MCP server exposing plan and record tools                    | `journey mcp`: inspect, validate, plan, export                         | No record tool                             |

### Keep open, no change

#4, #5, #6, #9, #11, #12, #13, #14, #15, #17, #19-#25, #27-#30, #32-#40. These are genuine future
work or founder decisions (for example #24 Firefox/WebKit, #25 macOS, #34 telemetry). #5 and #6 were
reviewed and remain open as written.

## 5. Discussions

- **Current:** enabled, no categories created, no discussions.
- **Proposed categories:** `Announcements`, `Q&A`, `Ideas`, `Show and tell`, `Development`.
- **Why:** a clear place for questions, showcases and design discussion without opening an issue for each.
- **Do not:** seed fake conversations or invite participation before publication.
- **Action:** Settings → Features → Discussions → set up categories (UI).

## 6. Security configuration

### M10 - Recommended, subject to plan availability

| Setting                         | Recommendation                                | Availability on this plan                                 |
| ------------------------------- | --------------------------------------------- | --------------------------------------------------------- |
| Dependabot alerts               | Enable                                        | Free - available                                          |
| Dependabot security updates     | Enable                                        | Free - available                                          |
| Dependency graph                | Enable                                        | Free - available                                          |
| Private vulnerability reporting | Enable                                        | Check; enable if offered                                  |
| Secret scanning                 | Do not enable paid protection                 | Requires GitHub Secret Protection (paid) on private repos |
| Code scanning / CodeQL          | Do not enable paid protection                 | Requires GitHub Code Security (paid) on private repos     |
| Dependabot version updates      | Already configured (`.github/dependabot.yml`) | Free                                                      |

The API response did not include a `security_and_analysis` block, which is not evidence either way about what is enabled. Verify each toggle in Settings → Security before enabling anything. Do not enable anything that bills the account; check each toggle's plan note in the UI first.

### M11 - Branch protection

Not available. The API returns:

> `Upgrade to GitHub Pro or make this repository public to enable this feature.` (HTTP 403)

Recommendation: record the gap, and re-enable protection (require a PR, one approval, linear
history, no force-push) when the repository becomes public or the account upgrades. Until then the
maintainer discipline in [GOVERNANCE.md](../../GOVERNANCE.md) applies.

## 7. Integration sequence (after approval)

Order matters; each step assumes the previous one succeeded.

1. **Approve the local branch.** Review this branch's diff and the founder package.
2. **Resolve F-01..F-04** (Actions access, license, visual acceptance, platform claims) - see the [approval register](v0.2.0-approval-register.md).
3. **Disarm Pages before any merge to `main`.** The `Pages` workflow runs on every push to `main` that touches `site/**`, and this branch edits `site/index.html`; merging without a guard would deploy the site. Either disable the workflow (Settings → Actions → Workflows → Pages → Disable) or require approval on the `github-pages` environment. Verify with `gh api repos/AdamEddahmouni/Journey/actions/workflows` before pushing. Website deployment is a separate founder decision: re-enable or dispatch only after it is approved.
4. **Push the release chain** and merge the release branch to `main` (F-05).
5. **Re-run validation at the merged commit:** `pnpm verify`, then the opt-in recording suite.
6. **Regenerate packaging** (`node scripts/package-local.mjs`) from the merged commit; verify `SHA256SUMS`.
7. **Apply M1-M6** (metadata, labels, milestone rename).
8. **Apply M7-M8** (issue comments, closes and scope updates), one batch at a time.
9. **Set up M9** (discussion categories).
10. **Apply M10** where available; record M11 as blocked.
11. **Upload M4** (social preview).
12. **Draft and publish the release** (M12) - only with F-06.
13. **Deploy the website** only if separately approved, then re-enable or dispatch Pages.

## 8. Release preparation

- **Version stays `0.2.0-rc.1` until promotion is authorized.** Every workspace package reports `0.2.0-rc.1` and the changelog section is `Unreleased`. Do not bump versions in this campaign. Before tagging, the founder chooses either:
  - promote to `0.2.0`: bump all package versions, finalize the changelog with a dated `0.2.0` entry, update the README badge, regenerate packaging with `0.2.0` names; or
  - tag `v0.2.0-rc.1` as a GitHub pre-release.
    Never tag `v0.2.0` while the artifacts report `0.2.0-rc.1`.
- **Tag:** annotated, on the release commit, named for the version decision above.
- **Title:** `Journey v0.2.0 - Intelligent Demonstrations`.
- **Body:** [v0.2.0.md](v0.2.0.md) with the internal preparation block removed, after founder review. Its links are absolute GitHub URLs because relative links do not resolve from a release page; re-check every link on the draft release before publishing.
- **Assets:** regenerate and attach from the release commit:

| Asset                  | Source                                                                         |
| ---------------------- | ------------------------------------------------------------------------------ |
| Source archive         | `artifacts/packaging/journey-0.2.0-rc.1-source.tar.gz` (regenerate at release) |
| CLI deployment archive | `artifacts/packaging/journey-cli-0.2.0-rc.1.zip` (regenerate at release)       |
| Checksums              | `artifacts/packaging/SHA256SUMS`                                               |
| SBOM                   | `artifacts/packaging/sbom.cdx.json`                                            |
| Third-party notices    | `THIRD_PARTY_NOTICES.md`                                                       |

- **Draft first:** `gh release create <tag> --draft --title ... --notes-file <prepared body>`.
- **Publication is a separate, explicit decision (F-06).** A draft release is not a release.

## 9. Explicitly not proposed

- Repository visibility change (founder only).
- License selection (founder only, F-02).
- Force-pushing, history rewriting, or deleting branches.
- Enabling any paid GitHub feature.
- Creating discussions, announcements or seeded activity.
- Changing collaborators or permissions.
- Pushing, tagging or publishing anything during this campaign.
