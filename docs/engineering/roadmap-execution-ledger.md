# Roadmap execution ledger

> Status: **current** · Started 2026-12-28 · Updated 2026-12-29 · Branch `freebuff/08e5091a46c40991d72698c4`

This ledger maps every item in the 28 December 2026 Journey product and open-source roadmap (120
items across 20 workstreams) to dependencies, an owner role, its baseline state and the evidence
for work in this pass. It is the resumable handoff for the next session.

## Baseline (before this pass)

| Fact                                                            | Value                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public main                                                     | `549e46632752bc7efb5e6551fb2d507e56a7456c` (28 Dec 2026)                                                                                                                                                                                                                                                                                                                                                                        |
| Working branch                                                  | `freebuff/08e5091a46c40991d72698c4`                                                                                                                                                                                                                                                                                                                                                                                             |
| First integration                                               | `42debf9` merges PR #188 (Release Please + Conventional Commits workflow)                                                                                                                                                                                                                                                                                                                                                       |
| `pnpm build`, `lint`, `format:check`, `check:docs`, `typecheck` | pass on baseline                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pnpm test` (baseline)                                          | 1078 passed, 74 failed, 61 skipped in a container without Chromium system libraries. After local Chromium libraries were extracted, browser integration tests pass. `packages/core/src/capture/compositor.test.ts` still fails one font-sensitive assertion (`chapter: expected 128 to be greater than 200`) in this container. This is an environment failure, not a regression from this pass.                                |
| Environment                                                     | Linux x64 Ubuntu 24.04 container, Node 24.22.1, pnpm 11.9.0, FFmpeg 6.1.1, Playwright Chromium 1260, no sudo, no display, no macOS/Windows/ARM64 hardware, no screen reader.                                                                                                                                                                                                                                                    |
| External access                                                 | Public git remote reachable (`git ls-remote`, PR refs fetched). Private repositories, GitHub issue/PR metadata, repository settings, CI runs and release APIs are not reachable from this workspace. No publication, tagging or merging to `main` is performed without authorization and the required gates.                                                                                                                    |
| PR reconciliation                                               | PR #188 and PR #186 (REUSE licensing metadata and workflow) were merged into the working branch; their checks pass locally. PR #187 is a duplicate title validator to retire after parity. PR #189 adds a third-party property-test dependency; its deterministic corpus categories are reused without the dependency. PR #182 is a 0.3.1 release candidate and needs release authorization. The branch deliverable is PR #193. |

## Status vocabulary

- `done` - implemented and verified in this pass or already satisfied on `main`.
- `partial` - meaningful work exists; an acceptance condition remains.
- `open` - not started.
- `blocked` - needs authority, external access, hardware or another unavailable capability.
- `deferred` - workstream T; stays deferred until named user demand exists.

## Workstreams

### A · Release integrity

| ID  | Item                                                                                | Depends on      | Owner              | Baseline | This pass                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------- | --------------- | ------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Reconcile registry integrity, ledger, changelog, GitHub Releases and tags for 0.3.0 | registry access | release maintainer | open     | partial - npm registry, changelog and ledger reconciled with live npm evidence in docs/release/0.3.0-integrity.md; GitHub Releases and tags not reachable |
| A2  | One candidate tarball; promote the same bytes with digest and source revision       | A1              | release engineer   | partial  | done - one candidate tarball via scripts/npm-candidate.mjs digest record/verify and promote workflow; tests pass                                          |
| A3  | Installed CLI version, help, doctor, Studio boot, short export outside workspace    | A2              | release engineer   | partial  | done - installed-tarball rehearsal outside the workspace documented in docs/release/0.3.0-integrity.md                                                    |
| A4  | Reject stale generated docs, version mismatches, private workspace dependencies     | none            | release engineer   | partial  | done - stale generated-docs check in pnpm check:docs; version/workspace checks in scripts/validate-release.mjs with tests                                 |
| A5  | Exercise approved tag and manual publish path in validation mode; named decision    | A1, A2          | release maintainer | partial  | partial - scripts/validate-release.mjs validation mode and release runbook added; approved tag/publish not run (no release authority)                     |
| A6  | Rehearse bad dist-tag, failed upload and shipped-regression recovery                | A2              | release maintainer | open     | partial - recovery procedures documented in docs/release/release-runbook.md; rehearsal not executed (no publish authority)                                |

### B · Automation and review

| ID  | Item                                                                            | Depends on  | Owner               | Baseline                | This pass                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------- | ----------- | ------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | Exercise conventional titles: scopes, breaking, reverts, bots, edits, forks     | none        | automation engineer | partial (#188)          | done - Conventional Commits PR title workflow and commitlint config with parity tests for scopes, breaking changes, reverts, bots and edits (PR #188 integrated) |
| B2  | Same rules for squash subjects; preserve co-author trailers                     | B1          | automation engineer | partial (#188)          | done - squash subject and co-author trailer parity tests in scripts/commitlint-pr.test.mjs                                                                       |
| B3  | Release Please on synthetic feat, fix, docs-only and breaking histories (0.x)   | #188 merged | release engineer    | done config, open tests | partial - manual Release Please workflow/config and provenance tests added; live Release Please run needs GitHub access                                          |
| B4  | Snapshot manifest, badge, release registry and changelog edits; keep Unreleased | B3          | release engineer    | partial                 | done - prepare-release-please snapshot updates manifest, badge, registry and changelog while keeping Unreleased; tests pass                                      |
| B5  | Prevent concurrent release PRs/tag jobs; rerun is idempotent                    | B3          | release engineer    | partial                 | done - manual serialized Release Please workflow with concurrency group; workflow-policy test passes                                                             |
| B6  | Publishing credentials outside PR checks; fork checks need no secrets           | none        | security engineer   | partial                 | done - pinned workflow actions, read-only PR checks and no secrets; workflow-policy and validate-release tests pass                                              |

### C · First recording

| ID  | Item                                                                                         | Depends on | Owner         | Baseline                | This pass                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------- | ---------- | ------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Compact synthetic Signal fixture with a size budget or pinned example pack                   | none       | CLI engineer  | partial (`site/signal`) | done - apps/cli/demo/signal fixture is 6,239 bytes with a 20 KiB budget and site parity test                                                |
| C2  | `journey demo`: temporary server, collision-free port, cleanup, printed output path          | C1         | CLI engineer  | open                    | done - journey demo uses a temporary loopback server, collision-free port, cleanup and printed paths; tests and one real run produced MP4   |
| C3  | Split `doctor` results by capability; optional provider never hides local recorder           | none       | CLI engineer  | partial                 | done - doctor groups checks by capability; optional AI provider is shown as skipped; tests pass                                             |
| C4  | `doctor --fix` previewable, opt-in repair; manual recovery; no silent elevation              | C3         | CLI engineer  | open                    | done - doctor --fix preview and opt-in --fix --apply with tests; no sudo elevation                                                          |
| C5  | Detect browser/tool version mismatch, unwritable output and low disk before capture          | none       | core engineer | partial                 | done - preflight checks Chromium, FFmpeg, writable output and disk space; wired into replay and doctor with tests                           |
| C6  | Test npx, global and source installs; Unicode paths, missing binaries, interrupted downloads | A2         | QA engineer   | partial                 | partial - tarball install rehearsal is in the integrity report; npx/global matrix, Unicode paths and interrupted downloads not fully tested |

### D · Contributor entry

| ID  | Item                                                                                | Depends on    | Owner          | Baseline | This pass                                                                                                                         |
| --- | ----------------------------------------------------------------------------------- | ------------- | -------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Refresh #166; verify live links, issue pinning and support routing signed out       | GitHub access | community lead | partial  | blocked - live issue #166 refresh and signed-out link/pinning check need GitHub access; in-repo links are checked by docs tooling |
| D2  | One-screen Now/Next/Later/Deferred roadmap with one canonical issue per deliverable | none          | maintainer     | open     | partial - one-screen Now/Next/Later/Deferred table in contributor-onboarding.md; canonical issues not created (no GitHub access)  |
| D3  | Starter tasks with input, target file, smallest test, expected output and reviewer  | D2            | community lead | open     | done - starter task table with input, files, smallest check, expected output and reviewer in contributor-onboarding.md            |
| D4  | Claim and release inactive tasks; no age-based auto-close of compatibility reports  | none          | community lead | open     | done - claim and release process with a 14+7 day rule and no age-based auto-close in contributor-onboarding.md                    |
| D5  | Docs-only and browser-fixture paths with measured setup times                       | none          | community lead | open     | done - docs-only and browser-fixture paths with measured setup times in contributor-onboarding.md                                 |
| D6  | Two-minute PR walkthrough from failing fixture to passing check and review request  | D5            | community lead | open     | done - two-minute pull request walkthrough in contributor-onboarding.md                                                           |

### E · Public integration

| ID  | Item                                                                                | Depends on    | Owner                | Baseline | This pass                                                                                        |
| --- | ----------------------------------------------------------------------------------- | ------------- | -------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| E1  | Private-to-public patch-equivalence mapping for cloud #26/27/31/34/36               | private repos | integration reviewer | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass |
| E2  | Check cloud #40/#41/#33 against public #151/#153/#183; confirm ancestry             | private repos | integration reviewer | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass |
| E3  | Compare cloud #37-39 with governance, publishing and scanning on main               | private repos | integration reviewer | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass |
| E4  | Review cloud #24/25/28/29/30/32/35 for unique changes                               | private repos | integration reviewer | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass |
| E5  | Isolated combined test branch for the proposed stack; child and cumulative diffs    | E1-E4         | integration reviewer | open     | open - depends on E1-E4; private cloud history is inaccessible from this workspace               |
| E6  | Record parent, head, fixture revision and evidence digest; invalidate old approvals | E5            | integration reviewer | open     | open - depends on E1-E4; private cloud history is inaccessible from this workspace               |

### F · Outcome-aware planning

| ID  | Item                                                                               | Depends on | Owner           | Baseline | This pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ---------------------------------------------------------------------------------- | ---------- | --------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Extract pure interaction scoring from the Director entrypoint after plan snapshots | none       | core engineer   | open     | done - PR #204 merged as `7f0f29f`: pure scoring module extracted with scoring and snapshot tests                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| F2  | Score visibility, novelty, content value and risk with stable tie breaks           | F1         | core engineer   | partial  | done - PR #204 merged as `7f0f29f`: four named dimensions, novelty context and stable tie breaks (clause, score, top, name, input order)                                                                                                                                                                                                                                                                                                                                                                                                 |
| F3  | Explain why the chosen interaction won, alternatives and success condition         | F2         | core engineer   | partial  | done - PR #205 open (head `bb004bd`, 21 checks: 16 success, 5 skipped): `NarrativeDiagnostics.interactions` records chosen score and reasons, alternatives and success condition with tests and docs                                                                                                                                                                                                                                                                                                                                     |
| F4  | Move ApplicationMap into the pre-plan flow; persist pages and exclusions           | none       | Studio engineer | partial  | done - PR #208 open (head `45ca1c8`): map rendered beside source controls before planning, URL-keyed exclusions sent with plan, mapped pages and exclusions persisted in browser-local storage with one shared Zod map snapshot schema; supersedes PR #207                                                                                                                                                                                                                                                                               |
| F5  | Track prerequisite chains; separate satisfied goals from newly executed changes    | F1         | core engineer   | partial  | done - PR #213 open (head `8874c53`): `NarrativeDiagnostics.goals` splits matched goal controls into satisfied-before, executed, excluded and not-planned with step ids and prerequisite step ids; `prerequisiteChains` records ordered activated chains; satisfied goals complete the objective without extra page visits; active view controls are recognized even without `aria-selected`; extracted into `packages/core/src/director/goal-progress.ts` with 7 tests including cross-page chain and pruning regressions; docs updated |
| F6  | Evaluate model-free and optional model plans on identical held-out tasks           | F1, F2     | QA engineer     | partial  | done - PR #216 open (final head `42b2ceb`, initial `94ba161`): held-out comparison runs optional model on same discovery/objective/step limit as model-free with side-by-side report; real Qwen2.5 0.5B Q4_K_M CPU run recorded in `docs/engineering/held-out-planner-comparison.md` (model-free 8/8, model 1/8, 7 plan failures; negative result kept); local setup, contract and result recording documented; audit fixes included                                                                                                     |

### G · Discovery and replay

| ID  | Item                                                                                        | Depends on | Owner         | Baseline | This pass                                                                                                                                                                                                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------- | ---------- | ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G1  | Separate traversal, identity, menu observation and budgets from the Explorer entrypoint     | none       | core engineer | open     | done - PR #212 open (head `f3862cc`): thin browser-setup entrypoint; traversal, page identity, view/menu observation, budgets and public types moved to focused modules with budget tests, docs and no behavior change                                                                                                                           |
| G2  | Re-resolve changed DOM nodes by role, name, region and context; pause on ambiguity          | G1         | core engineer | partial  | done - PR #214 open (head `c0998e0`): `actor/target-context.ts` reads landmark region and heading context; duplicate role/name matches and renamed equivalents re-resolve by previous context; `AmbiguousTargetError` pauses with candidate list; `region-context` recovery reason added to run manifest; unit and browser tests plus docs added |
| G3  | Cover virtual lists, slow hydration, portals, toggles, dialogs, shadow roots and frames     | none       | QA engineer   | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                     |
| G4  | Invalidate stale targets after navigation/state changes; bounded retries; keep failing step | none       | core engineer | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                     |
| G5  | Named tab handles and popup ownership; reject unexpected origins; close owned tabs          | none       | core engineer | open     | open - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                        |
| G6  | Expose scan truncation with the exact limit and a user-controlled retry                     | G1         | core engineer | partial  | done - PR #199 merged into `main` as `70df632` adds `diagnostics.limits`, `stopReason`, CLI/plan retry hints and tests; follow-up PR #202 adds depth truncation, legacy-diagnostics guard and a single message helper                                                                                                                            |

### H · Demo drift

| ID  | Item                                                                                    | Depends on | Owner         | Baseline | This pass                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------- | ---------- | ------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | Baseline manifest: project digest, app revision, viewport, fonts, engine, timing, seed  | none       | core engineer | open     | done - drift baseline manifest pins project digest, app revision, viewport, fonts, engine, timing and seed; tests pass                       |
| H2  | Align frames by semantic step and settled state; report missing steps separately        | H1         | core engineer | open     | done - semantic step and settled-state alignment with missing and added steps reported separately; tests pass                                |
| H3  | Classify target loss, wrong outcome, cosmetic difference and environmental mismatch     | H2         | core engineer | open     | done - classifies drift.pass, drift.cosmetic-difference, drift.target-loss, drift.wrong-outcome and drift.environmental-mismatch; tests pass |
| H4  | Reviewed masks for time and volatile values; show regions; cap masked area              | H1         | core engineer | open     | done - reviewed masks with reason, 20 percent masked-area cap and mask regions shown in the report; tests pass                               |
| H5  | Local HTML report with before, after, overlay, failure reason and rerun command         | H2, H3     | core engineer | open     | done - local HTML report with before, after, overlay, reason and rerun command; CLI tests pass                                               |
| H6  | Explicit baseline acceptance with reviewer-visible diff; keep old baseline for rollback | H5         | core engineer | open     | done - accept requires a reviewer, records review.json and keeps backup/previous for rollback; CLI tests pass                                |

### I · Selective regeneration

| ID  | Item                                                                                    | Depends on | Owner         | Baseline | This pass                                                                                                                                                                                                                                           |
| --- | --------------------------------------------------------------------------------------- | ---------- | ------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | Model dependencies on prior state, viewport, session, theme and narration               | H1         | core engineer | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                        |
| I2  | Dry run showing reused, recaptured and rebuilt ranges with estimated cost               | I1         | core engineer | open     | open - not started in this pass; baseline state unchanged                                                                                                                                                                                           |
| I3  | Assign boundary navigation and transition frames exactly once                           | I1         | core engineer | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                        |
| I4  | Cap parallel workers by memory and disk; serial fallback when independence is uncertain | I1         | core engineer | partial  | partial - PR #197 bounds independent project recordings (1-16 workers, default 1); regeneration memory/disk model and serial fallback remain                                                                                                        |
| I5  | Atomic staged replacements; test cancellation, interruption, corrupt cache and resume   | I2         | core engineer | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                        |
| I6  | Debounced watch mode with exclusions, coalescing and one pending rerun                  | I2         | CLI engineer  | partial  | done - PR #198 adds `journey batch --watch` with config/project watchers (only config and referenced project files trigger), debounce, coalescing, one pending rerun and a serialized initial run; `013b405` shares `executeBatch` with direct mode |

### J · Studio workflow

| ID  | Item                                                                                    | Depends on             | Owner                  | Baseline | This pass                                                                                                                                                                                                                                                                                                                                       |
| --- | --------------------------------------------------------------------------------------- | ---------------------- | ---------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| J1  | Start screen: open project, try Signal, record URL, resume run with capability warnings | none                   | Studio engineer        | open     | done - PR #215 open (final head `32ca706`, initial `4aa0a74`): StartScreen replaces the editor while no project is open with open/import, packaged Signal sample, plan-then-record URL, running job and recoverable capture resume; health exposes recording/export capability warnings; server and browser tests pass; docs and ledger updated |
| J2  | Preserve unsaved changes across disconnects; distinguish port, server exit and stale UI | none                   | Studio engineer        | open     | open - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                       |
| J3  | Failed steps: screenshot, expected/actual state and repair action with undo             | none                   | Studio engineer        | open     | open - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                       |
| J4  | Cursor travel time and live preview beside easing and zoom; match legacy defaults       | none                   | Studio engineer        | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                    |
| J5  | Consistent cancel, retry and progress across planning, preview, recording and export    | none                   | Studio engineer        | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                    |
| J6  | Manual NVDA and VoiceOver passes; record focus order, announcements and blockers        | screen reader hardware | accessibility reviewer | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass                                                                                                                                                                                                                                                |

### K · CI and developer workflows

| ID  | Item                                                                               | Depends on | Owner                 | Baseline | This pass                                                                                                                                                                      |
| --- | ---------------------------------------------------------------------------------- | ---------- | --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| K1  | Version-pinned composite action wrapping `--ci` with readiness checks and timeouts | none       | integrations engineer | open     | partial - pinned composite action .github/actions/journey-record with doctor readiness added and policy-tested; not run on GitHub; timeout is job-level in the sample workflow |
| K2  | Minimal workflow for a local preview server; upload a redacted report on failure   | K1         | integrations engineer | open     | partial - manual record-demo workflow starts the fixture server and uploads the run; redacted-report upload on failure not implemented                                         |
| K3  | Test action with fork PR, missing binary, failed app boot and cancellation         | K1, K2     | integrations engineer | open     | open - not started: action scenario tests with fork PR, missing binary, failed app boot and cancellation need a live Actions runner                                            |
| K4  | Reproducible container recipe with pinned fonts, non-root, matching tools          | none       | integrations engineer | open     | partial - docker/Dockerfile and docker/README.md added; not built or run (no Docker daemon in this workspace)                                                                  |
| K5  | SDK around validate, plan, record and export with typed errors and cancellation    | none       | core engineer         | partial  | done - createJourneyClient with validateProject, plan, record and exportRun, typed results and tests; exported from @journey/core                                              |
| K6  | One external TypeScript consumer; compatibility with the last supported package    | K5         | integrations engineer | open     | partial - examples/sdk-consumer typechecks against the built workspace entry point; compatibility against the last published package not run                                   |

### L · Sessions and privacy

| ID  | Item                                                                                  | Depends on | Owner             | Baseline | This pass                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------- | ---------- | ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Pause capture for manual login and 2FA; restore the exact step safely                 | none       | core engineer     | open     | open - not started in this pass; baseline state unchanged                                                                                             |
| L2  | Detect expiry mid-run, stop safely and offer reauthentication without recording login | L1         | core engineer     | open     | open - not started in this pass; baseline state unchanged                                                                                             |
| L3  | Session data outside portable projects; expiry, cleanup and metadata list             | none       | core engineer     | partial  | done - session metadata sidecar with origin, expiry and counts plus list, prune and cleanup with tests; saved sessions write the sidecar              |
| L4  | Seed fake credentials in URLs, DOM, logs, captions and screenshots; scan artifacts    | none       | security engineer | open     | partial - synthetic canary and fake secrets plus scanArtifacts, scanText and scanHtml report redacted findings; screenshot pixels are not OCR-scanned |
| L5  | Redaction preview and coverage report; fail closed when unverifiable                  | L4         | security engineer | open     | done - previewRedaction and verifyRedaction coverage report fail closed when a required surface is unverifiable; tests pass                           |
| L6  | Decide #10 by ADR; keep four MCP tools as baseline; review gates before record        | none       | security engineer | open     | done - ADR 0011 accepted; MCP docs keep four tools as baseline and list gates before any record tool                                                  |

### M · Platform evidence

| ID  | Item                                                                                  | Depends on       | Owner         | Baseline | This pass                                                                                        |
| --- | ------------------------------------------------------------------------------------- | ---------------- | ------------- | -------- | ------------------------------------------------------------------------------------------------ |
| M1  | Native Linux headed Studio, record, playback and export proof                         | Linux display    | QA engineer   | partial  | partial - not started in this pass; baseline state unchanged                                     |
| M2  | macOS checklist on Apple Silicon and Intel; record display scaling                    | macOS hardware   | QA volunteer  | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass |
| M3  | ARM64 template: native versus emulated runtime, architecture, browser and media tools | ARM64 hardware   | QA volunteer  | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass |
| M4  | Windows mixed-DPI, scaling, focus loss and paths with spaces; verify focus fixes      | Windows hardware | QA engineer   | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass |
| M5  | Capability matrix generated from dated results, separate capabilities                 | M1-M4            | QA engineer   | partial  | partial - not started in this pass; baseline state unchanged                                     |
| M6  | Spike Firefox and WebKit with capture probes; keep unsupported paths explicit         | none             | core engineer | open     | open - not started in this pass; baseline state unchanged                                        |

### N · Motion and formats

| ID  | Item                                                                                    | Depends on     | Owner           | Baseline | This pass                                                                                                                                                                                                                                                     |
| --- | --------------------------------------------------------------------------------------- | -------------- | --------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | Separate device emulation, responsive viewport, pixel ratio and output crop             | none           | core engineer   | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                  |
| N2  | Test 16:9, 9:16, 1:1 and 4:5 with sticky headers, drawers, dialogs and long labels      | N1             | QA engineer     | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                  |
| N3  | Keep active dialogs in frame; suppress camera jumps; compare fixed-camera control       | none           | motion engineer | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                  |
| N4  | Reduced-motion pacing, minimum reading holds and safe-area preview                      | none           | motion engineer | open     | partial - PR #206 open (head `b055202`): 5 s-capped minimum reading holds in protocol/Actor/director with monotonic extra holds, Studio 90%/80% safe-area guides and tests; no new reduced-motion pacing beyond existing `motion: none` camera/cursor disable |
| N5  | Decode finished output; verify dimensions, cadence, duration, first/last frame and gaps | none           | media engineer  | partial  | done - PR #200 (open, head `b7fb513`) adds `verifyMediaOutput` and `journey verify` for MP4/H.264, WebM/VP9 and GIF with frame-gap detection; audit fixes reject stills and tighten duration checks                                                           |
| N6  | Human review of clips at normal speed on desktop and phone; timestamped notes           | human reviewer | media reviewer  | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass                                                                                                                                                              |

### O · Composition and access

| ID  | Item                                                                                    | Depends on                     | Owner           | Baseline | This pass                                                                                                                                                                                       |
| --- | --------------------------------------------------------------------------------------- | ------------------------------ | --------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | Resolve ADR 0006; separate composition documents from desktop projects                  | architecture decision          | maintainer      | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                    |
| O2  | Studio timeline over cuts, fades, cards and trims; provenance and undo                  | O1                             | Studio engineer | open     | open - not started in this pass; baseline state unchanged                                                                                                                                       |
| O3  | SRT and WebVTT from final edited timing, including trims and speed changes              | none (sidecar); O2 (Studio UI) | media engineer  | open     | partial - PR #194 adds `journey captions` for runs and compositions (trims, transitions, offsets, end-anchored final length, SRT/WebVTT); Studio timeline editing (O2) and speed changes remain |
| O4  | Caption editing, wrapping, contrast controls and sidecar versus burn-in                 | O2                             | Studio engineer | open     | open - not started in this pass; baseline state unchanged                                                                                                                                       |
| O5  | User-provided narration, then optional synthesis with consent and per-scene replacement | O2                             | media engineer  | open     | open - not started in this pass; baseline state unchanged                                                                                                                                       |
| O6  | Rights-cleared audio mixing with gain, ducking, fades and clipping warnings             | O5                             | media engineer  | open     | open - not started in this pass; baseline state unchanged                                                                                                                                       |

### P · Reusable publishing

| ID  | Item                                                                                            | Depends on | Owner            | Baseline | This pass                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ----------------------------------------------------------------------------------------------- | ---------- | ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P1  | Three editable templates (release note, feature tour, onboarding) with examples                 | none       | product engineer | partial  | done - PR #201 merged into `main` as `edc49df` adds the three templates; follow-up PR #203 clamps block timing for short compositions, adds 9 s/20 s layout tests and a Studio timing example                                                                                                                                                                                                                                                    |
| P2  | Local brand profile for logos, colors and fonts; validate assets, rights, contrast              | none       | Studio engineer  | partial  | done - PR #211 open (head `70049cb`) adds a browser-local brand profile for name, accent, font, text logo and embedded PNG/JPEG/WebP logo image with rights declaration, text and complete-image validation, 3:1 contrast warnings, save/apply/remove controls, reload persistence, compositor image rendering and browser tests; `70049cb` constrains the logo file input at 200% text scaling so the browser layout test passes; merge pending |
| P3  | Externalize Studio and CLI strings with fallback, pseudo-localization and formatting tests      | none       | Studio engineer  | open     | open - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                                                                                                                        |
| P4  | Separate app locale from caption locale; compare two localized recordings                       | P3         | QA engineer      | open     | open - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                                                                                                                        |
| P5  | Static walkthrough with keyboard navigation, transcripts, alt text, poster and fallback         | none       | product engineer | open     | open - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                                                                                                                        |
| P6  | Self-hosted example under a subpath with responsive embed, offline assets and portable manifest | P5         | product engineer | open     | open - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                                                                                                                                                                        |

### Q · Compatibility and testing

| ID  | Item                                                                                    | Depends on        | Owner             | Baseline       | This pass                                                                                                                       |
| --- | --------------------------------------------------------------------------------------- | ----------------- | ----------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Rewrite #35 around browser v1, desktop v2 and composition; type discrimination first    | none              | protocol engineer | open           | done - document classification in packages/protocol/src/documents.ts, compatibility promise and project-format docs; tests pass |
| Q2  | Fixtures for every supported project and format; open, save, reopen and re-export       | Q1                | protocol engineer | partial        | done - browser-v1, desktop-v2 and composition-v2 fixtures with open, save and reopen tests                                      |
| Q3  | Deterministic migration with backup, dry run, clear errors and source preservation      | Q1                | protocol engineer | open           | done - migrateProjectDocument with dry run, backup, clear errors and source preservation; tests pass                            |
| Q4  | Extend #189 with malformed timing, huge bounds, conflicting IDs, non-finite and Unicode | none              | protocol engineer | partial (#189) | done - 51-case deterministic edge corpus without the fast-check dependency; edge tests pass                                     |
| Q5  | Changed-line and branch coverage by component; prioritize safety and serialization      | coverage provider | QA engineer       | blocked        | blocked - coverage provider package @vitest/coverage-v8 is not available in this environment                                    |
| Q6  | Define the v1 compatibility promise for CLI, schema, SDK and MCP; migration rehearsal   | Q1                | protocol engineer | open           | done - docs/product/compatibility-promise.md covers CLI, schema, SDK and MCP; migration rehearsal covered by tests              |

### R · Performance and Blood

| ID  | Item                                                                                          | Depends on        | Owner                | Baseline | This pass                                                                                                                                                                                                                                                                                                 |
| --- | --------------------------------------------------------------------------------------------- | ----------------- | -------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Benchmark same app revision and seed across Chromium and experimental capabilities            | Blood engine      | performance engineer | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass                                                                                                                                                                                                          |
| R2  | Separate cold launch, discovery, planning, capture, render, encode, cache and rebuild timings | none              | performance engineer | partial  | done - PR #209 merged as `f630109` with local plan/run/export timings; follow-up PR #210 open (head `497c065`) separates canvas render from encoder time, adds Studio plan timings and shared schema, adds timing regression tests and records Studio step-edit rebuild time in `run.json`; merge pending |
| R3  | Record CPU, peak memory, disk, frame pacing and output size on a laptop and CI runner         | measurement hosts | performance engineer | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                              |
| R4  | Randomized repeated runs; publish sample size, median, spread and p95 only when supported     | R2, R3            | performance engineer | partial  | partial - not started in this pass; baseline state unchanged                                                                                                                                                                                                                                              |
| R5  | Parity fixtures for DOM identity, navigation, origin, screenshots and cancellation            | R1                | performance engineer | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass                                                                                                                                                                                                          |
| R6  | Keep Blood experimental behind explicit selection; promote only after parity and rollback     | R1, R5            | maintainer           | blocked  | blocked - blocked on external access, hardware or unavailable capability; unchanged in this pass                                                                                                                                                                                                          |

### S · Open-source sustainability

| ID  | Item                                                                                        | Depends on              | Owner          | Baseline | This pass                                                                                                           |
| --- | ------------------------------------------------------------------------------------------- | ----------------------- | -------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| S1  | Public showcase recipe with project, app version, seed, output, reproduction and permission | none                    | community lead | open     | done - examples/showcases/signal/README.md recipe with project, app, seed, output, reproduction and permission      |
| S2  | Measured comparison of Journey, manual recorder and browser test script on one update       | none                    | community lead | open     | open - not started: needs a human measurement study comparing three tools on one update                             |
| S3  | Cookbook for local apps, authenticated staging, CI drift, captions and broken selectors     | none                    | community lead | partial  | done - docs/usage/cookbook.md covers local apps, authenticated staging, CI drift, captions and broken selectors     |
| S4  | Weekly triage with first response in two working days and review in five; publish delays    | maintainer availability | maintainer     | open     | partial - triage targets and delayed-response rule documented; weekly operation needs maintainer availability       |
| S5  | Recognize all contribution kinds; preserve promotion authorship; shadow reviews             | none                    | maintainer     | partial  | partial - recognition policy and shadow reviews documented; ongoing practice is not observable here                 |
| S6  | Release runbook rehearsed with a second reviewer; grant authority gradually                 | second reviewer         | maintainer     | partial  | partial - docs/release/release-runbook.md added; rehearsal with a second reviewer is not possible in this workspace |

### T · Expansion experiments (deferred)

| ID  | Item                                                                                             | Depends on   | Owner        | Baseline | This pass                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------ | ------------ | ------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Route suggestions from local manifests and changelog-to-scene mapping                            | named demand | product lead | deferred | deferred - named user demand absent; deferred by roadmap                                                                                      |
| T2  | Editor diagnostics through JSON schema and one CLI task before an IDE extension                  | named demand | product lead | deferred | deferred - named user demand absent; PR #196 adds `journey schema` and `projectJsonSchema()` as an editor foundation without an IDE extension |
| T3  | Validate demand for one constrained export hook before a plugin ABI                              | named demand | product lead | deferred | deferred - named user demand absent; deferred by roadmap                                                                                      |
| T4  | Compare desktop shell with browser Studio; require unmet need, signing and update recovery       | named demand | product lead | deferred | deferred - named user demand absent; deferred by roadmap                                                                                      |
| T5  | Pilot static hosting first; demand, isolation, quotas, deletion and cost before hosted rendering | named demand | product lead | deferred | deferred - named user demand absent; deferred by roadmap                                                                                      |
| T6  | Use volunteered local diagnostics; telemetry only after data dictionary, consent and deletion    | named demand | product lead | deferred | deferred - named user demand absent; deferred by roadmap                                                                                      |

## Wave 2 - 29 December 2026

Public GitHub metadata and check runs are readable through the unauthenticated REST API; no GitHub
token or merge credential exists in this workspace, so no PR was merged, tagged or published. PR
#193 is open, mergeable and clean; 23 checks on `fa34004` (19 success, 4 skipped, none failed,
including REUSE, CodeQL and gitleaks after `0d7f329`, `1569edb` and `f4e6aba`). Independent
main-based PRs opened on 29 December, with review findings fixed in follow-up commits:

| PR   | Branch                     | Head      | Status observed at update                                                                                       |
| ---- | -------------------------- | --------- | --------------------------------------------------------------------------------------------------------------- |
| #194 | `feat/caption-sidecars`    | `ba00805` | open, ready; 21 checks (17 success, 4 skipped, none failed); CodeQL regex finding fixed in `ba00805`            |
| #195 | `feat/shell-completions`   | `c07da61` | open, ready; 21 checks (17 success, 4 skipped, none failed); duplicate fish root completion removed             |
| #196 | `feat/project-json-schema` | `b1bfa9f` | open, ready; 21 checks (17 success, 4 skipped, none failed); unknown fields accepted by schema                  |
| #197 | `feat/batch-recording`     | `db5015e` | open, ready; 21 checks (17 success, 4 skipped, none failed); defaulted id duplicates rejected                   |
| #198 | `feat/batch-watch`         | `4e2c9fc` | open, stacked on `feat/batch-recording`; 18 checks (15 success, 3 skipped, none failed); initial run serialized |

Work landed on the #193 branch after the first pass: gitleaks and CodeQL fixes (`0d7f329`), bundled
Liberation Sans Regular/Bold under OFL-1.1 with REUSE notices (`1569edb`), and a single-line
REUSE.toml copyright fix (`f4e6aba`; local `reuse lint` 6.2.0 passes 686/686 files). The font fix
resolves the font-sensitive compositor failure at its cause. Review fixes landed on the new PR
branches: single WebVTT cue identifiers, shared run clock and core caption-format parsing (#194);
removed duplicate fish root completion rules (#195); relaxed JSON Schema unknown-field handling
(#196); validation of effective defaulted batch ids (#197); and a serialized watch initial run
that queues edits during the first recording (#198). Local targeted checks passed for each new PR
branch (typecheck, lint, format, docs check and the new tests); the full local `pnpm test` was not
rerun after the Wave 2 fixes, while hosted CI passed all checks on each head above.

## Wave 3 - 29 December 2026

While the review fixes below were in progress, #199 and #201 were merged into `main` from outside
this workspace (squash commits `70df632` for #199 and `edc49df` for #201). Those merges contain
the first-pass heads, before the audit fixes. The audit fixes for both were rebased onto the new
`main` and opened as follow-up PRs #202 and #203; both were merged as `498e3ad` and `ba36759`
(`main` head `ba36759`). No merge, tag or publish was done from this workspace. The
unauthenticated REST rate limit was exhausted at update time, so hosted check counts were read
from the public PR check pages.

| PR   | Branch                              | Head      | Status observed at update                                                                                                   |
| ---- | ----------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------- |
| #193 | `freebuff/08e5091a46c40991d72698c4` | `02d0161` | open; 23 checks on `02d0161` (19 success, 4 skipped, none failed)                                                           |
| #194 | `feat/caption-sidecars`             | `ba00805` | open; 21 checks (17 success, 4 skipped, none failed)                                                                        |
| #195 | `feat/shell-completions`            | `c07da61` | open; 21 checks (17 success, 4 skipped, none failed)                                                                        |
| #196 | `feat/project-json-schema`          | `b1bfa9f` | open; 21 checks (17 success, 4 skipped, none failed)                                                                        |
| #197 | `feat/batch-recording`              | `db5015e` | open; 21 checks (17 success, 4 skipped, none failed)                                                                        |
| #198 | `feat/batch-watch`                  | `013b405` | open, stacked on `feat/batch-recording`; 18 checks (15 success, 3 skipped, none failed); shared `executeBatch` in `013b405` |
| #199 | `feat/discovery-truncation`         | `8c2d9e3` | merged as `70df632`; 21 checks on the merged head (17 success, 4 skipped, none failed)                                      |
| #200 | `feat/output-verify`                | `b7fb513` | open; 21 checks on `b7fb513` (17 success, 4 skipped, none failed); first head failed 3 verify jobs, fixed in `a58cfdc`      |
| #201 | `feat/editable-templates`           | `c830ad1` | merged as `edc49df`; 21 checks on the merged head (16 success, 5 skipped, none failed)                                      |
| #202 | `fix/discovery-truncation-followup` | `09f883e` | merged as `498e3ad`; 21 checks on the merged head (17 success, 4 skipped, none failed)                                      |
| #203 | `fix/templates-layout-followup`     | `97dbeda` | merged as `ba36759`; 21 checks on the merged head (16 success, 5 skipped, none failed)                                      |

Wave 3 deliverables and audit fixes:

- G6 (#199): `DiscoveryDiagnostics.limits`, `stopReason`, a truncation helper, CLI `discover` hint,
  plan notes for page limit and timeout, docs and real-browser tests. The audit found that depth
  truncation was hidden and that older diagnostics without `limits` could throw; follow-up #202
  adds the `depth-limit` stop reason, guards legacy diagnostics, returns one message string and
  covers depth truncation, all stop reasons and the legacy shape.
- N5 (#200): `verifyMediaOutput` in core and `journey verify` in the CLI decode MP4, WebM and GIF
  output and report dimensions, cadence, duration, frames, first/last timestamps and gaps. The
  first head `5a6e60e` failed hosted verify jobs because FFmpeg is absent in CI and fixtures were
  spawned at collection time; `a58cfdc` moved fixtures into `beforeAll`. The audit fixes in
  `b7fb513` reject non-video files, fail missing or out-of-tolerance durations (one frame interval
  plus 10 ms; GIF 100 ms), skip the decode when no video stream exists, drop unused `nb_frames`
  and add still-image, duration, real-gap and `--ci` CLI tests. The no-FFmpeg skip path was also
  checked locally.
- P1 (#201): release note, feature tour and onboarding templates with protocol and Studio
  component tests and a Studio guide paragraph. The audit found overlapping blocks at 9 s; follow-up
  #203 clamps the two middle blocks between the title and end card, adds 9 s/20 s layout tests for
  all templates and an Onboarding 9 s example in the Studio guide.
- I6 (#198): watch mode exercises the same batch path as direct runs through shared
  `executeBatch` (`013b405`); the audit found no behavior regression. Only the config file and
  referenced project files trigger a rerun, which satisfies the exclusions scope.

Wave 3 local checks: `pnpm --filter @journey/protocol build`, `pnpm --filter @journey/core build`,
`pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `pnpm check:docs` passed on the updated
branches. Focused `vitest` results: #200 core and CLI verify 16 passed with FFmpeg on `PATH`;
#199/#202 diagnostics, director and Chromium discovery integration 48 passed; #201/#203 protocol
and Studio presentation 13 passed. The full local `pnpm test` was not rerun in Wave 3.

## Wave 4 - 29 December 2026

PR #204 (F1+F2) was merged into `main` from outside this workspace as `7f0f29f`; the scoring
branch was deleted, so PR #205 was opened from the new `main` by cherry-picking the F3 commit
(earlier stacked-branch attempt `feat/director-explanations` has no PR and is stale). PR #206
was opened separately from `7f0f29f`. No merge, tag or publish was done from this workspace.

| PR   | Branch                                   | Head      | Status observed at update                                                                                                       |
| ---- | ---------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| #204 | `feat/director-scoring`                  | `134c3eb` | merged as `7f0f29f`; F1 and F2 done (hosted check count not recorded before merge)                                              |
| #205 | `feat/director-interaction-explanations` | `bb004bd` | open; 21 checks on `bb004bd` (14 jobs + 2 checks succeeded, 5 jobs skipped, none failed)                                        |
| #206 | `feat/reading-holds-safe-area`           | `b055202` | open; 21 checks on `b055202` (15 jobs + 2 checks succeeded, 4 jobs skipped, none failed). Head `129015d` was fixed by `b055202` |

Wave 4 deliverables and audit results:

- F1/F2 (#204): `packages/core/src/director/scoring.ts` now owns pure candidate scoring with
  `visibility`, `novelty`, `contentValue` and `risk`, a novelty context for already-shown
  controls, and `rankCandidates` with stable tie breaks (clause, score, top, name, input order).
  `director/index.ts` re-exports the API and uses ranked choices for views, fields, toggles and
  blocked targets. Scoring tests and the plan snapshot pin the order.
- F3 (#205): `NarrativeDiagnostics.interactions` explains each planned interaction: the chosen
  target, score and reasons, runner-up alternatives and a success condition. Tests cover view
  switches, dialogs, fields, prerequisite chains, toggles and page links; `cli-reference.md`
  documents the diagnostics.
- N4 partial (#206): `minimumReadingHoldMs` and `effectiveHoldMs` add a reading floor of 250 ms
  plus 250 ms per word of target/typed/asserted text, capped at the protocol's 5 s maximum hold
  (`MAX_MOTION_DURATION_MS`). The estimate, Actor and director use the shared helper; explicit
  `motion.durationMs` still overrides it. The Studio video panel draws dashed 90% action-safe and
  80% title-safe guides with a legend for MP4, WebM and GIF. The audit found a 6 s/5 s cap
  mismatch and a long-label regression when `targetDurationMs` clamped extra holds down to 5 s;
  `b055202` uses one cap and only adds non-negative hold deltas, shares the protocol word count
  with the director, and adds a long-label regression test. Reduced-motion pacing is not
  extended beyond the existing `motion: none` camera/cursor disable, so N4 stays `partial`.

Wave 4 local checks: #205 passed protocol/core builds, 49 focused director/scoring/explanation/
snapshot tests, typecheck, lint, format and docs checks. #206 passed protocol/core builds,
`duration.test.ts`, `director/index.test.ts`, `plan-snapshot.test.ts` and `VideoPanel.test.ts`
(47 tests), typecheck, lint, changed-file Prettier check and `pnpm check:docs` (90 documents
checked). The Studio safe-area guides were verified by server-rendered markup only, not in a
browser. The full local `pnpm test` was not rerun in Wave 4.

## Wave 5 - 29 December 2026

While Wave 4 PRs #205 and #206 were still open, F4 was implemented from `main` (`7f0f29f`) on
`feat/preplan-map-persistence` and opened as PR #207. Hosted Gitleaks failed on the first commit
because the `generic-api-key` rule flagged the constant name `PLANNING_STORAGE_KEY` as a secret
(a false positive). Renaming it to `PLANNING_CACHE_NAME` fixed the scan, but the old commit
remained in the PR history, so the clean one-commit branch `feat/preplan-map-persistence-v2`
was pushed and opened as PR #208. PR #207 has no merge and its branch remains stale; PR #208 is
the review candidate and passed hosted CI on `84fb67c`. No merge, tag or publish was done from this workspace.

| PR   | Branch                            | Head      | Status observed at update                                                                  |
| ---- | --------------------------------- | --------- | ------------------------------------------------------------------------------------------ |
| #207 | `feat/preplan-map-persistence`    | `672dc82` | superseded; Gitleaks failed on `64ae052` (`PLANNING_STORAGE_KEY` false positive); no merge |
| #208 | `feat/preplan-map-persistence-v2` | `45ca1c8` | open; 21 checks on `45ca1c8` (17 jobs succeeded, 4 jobs skipped, none failed)              |

Wave 5 deliverables and audit results:

- F4 (#208): `ApplicationMap` now renders beside the source controls before any project exists,
  follows the source URL, and shows `+ step` actions only when a project is open. Loading a
  browser project syncs the source URL so its map and exclusions return. Exclusions are keyed by
  URL and sent with **Discover & plan** for the current source URL.
- `apps/studio/src/lib/planning-store.ts` stores mapped pages, views, controls and exclusions per
  normalized URL in browser local storage (up to eight recent URLs, newest keep tie priority).
  Restore validates and rebuilds the snapshot; damaged elements fail closed (`sensitive: true`,
  `targetable: false`); malformed entries and quota/privacy failures are ignored safely.
- The audit found a stale-set save in `toggleExcluded` that broke exclusion persistence after a
  late refactor, stale planning notes on URL change, and same-millisecond pruning order. `84fb67c`
  saves the toggled set, clears notes per URL, keeps the newest URL on ties, and moves the map
  next to the source panel. The browser test checks exclusion check/uncheck across reloads and
  that the exclusion reaches the planned project.

Wave 5 local checks: protocol/core/Studio builds, `pnpm typecheck`, `pnpm lint`,
`pnpm check:docs` (90 documents), Prettier on changed files, and 13 focused unit tests passed.
On the final branch the new real-browser pre-plan persistence test passed; the existing
map/insert and source-plan browser tests passed on the same functional diff before the constant
rename. `apps/studio/server/app.test.ts` passed 45 tests with local Chromium libraries and
FFmpeg. Gitleaks 8.30.1 local scan on `84fb67c` found no leaks. The full local `pnpm test` was
not rerun in Wave 5.

Parser follow-up on #208, as requested: `a371f1a` replaced the duplicated discovery parser with a
compact `MapSnapshot` in `apps/studio/src/lib/app-map.ts` built by `snapshotFromDiscovery`; only
the fields the Studio map renders are stored. `45ca1c8` then moved that shape to one Zod schema
in `app-map.ts`, derived the map types from it, and reused it to validate stored planning entries
(42 insertions, 143 deletions across two files). Damaged entries still fail closed. Studio
typecheck, lint, build, Prettier, 13 focused unit tests (planning store, app map, ApplicationMap)
and the real-browser pre-plan persistence test passed on `45ca1c8`; local Gitleaks found no leaks.

## Wave 6 - 29 December 2026

After the #208 parser follow-up, R2 was implemented from `main` (`7f0f29f`) on
`feat/phase-timings` and opened as PR #209 (`68a3b55`). The PR was merged as `f630109` while the
audit fixes were in progress. The audit found that `renderMs` still hid encoder backpressure,
that `exportMs` and `run.json` timing documentation overstated coverage, and that Studio dropped
plan timings. Follow-up PR #210 (`fix/phase-timings-split`) fixes these and adds timing
tests. Audit follow-ups `9315c17` (timing tests plus Studio rebuild timing) and `497c065`
(encoder timing assertions and narrowed rebuild description) were pushed. No merge, tag or
publish was done from this workspace.

| PR   | Branch                    | Head      | Status observed at update                                                                                                                                  |
| ---- | ------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #209 | `feat/phase-timings`      | `68a3b55` | merged as `f630109`; 21 checks on `68a3b55` (15 jobs succeeded, 4 jobs skipped, 2 checks passed)                                                           |
| #210 | `fix/phase-timings-split` | `497c065` | open; 21 checks on `59975ce` (17 jobs succeeded, 4 jobs skipped, none failed); 21 checks on `497c065` (15 jobs succeeded, 4 jobs skipped, 2 checks passed) |

Wave 6 deliverables:

- `PlanResult.timings` carries required `PlanTimings` (`discoveryMs`, `planningMs`, `planTotalMs`);
  CLI `plan --json`, `generate`, CI output and Studio `/api/plan` job results include them.
- `composeVideo` returns `ComposeTimings`: `rebuildMs` (validation, frame order, layout and motion
  plans), `renderMs` (canvas image decode, drawing and pixel read) and `encodeMs` (raw frame writes
  to FFmpeg including backpressure, then flush and close). #210 separates these so encoder time is
  not hidden inside `renderMs`; two-pass GIF sums both passes.
- Run manifests, `RecordResult` and CLI `record`/`export` output include local timings: `launchMs`,
  `captureMs`, `rebuildMs`, `renderMs`, `encodeMs`, `cacheMs`, `cacheHit` and `exportMs`. Cache
  hits report zero rebuild/render/encode; cache metadata stores only media properties. A later
  export keeps capture timings and updates export phases only when the output stays inside the
  run directory.
- Timing types are split into `PlanTimings`, `ExportTimings` and `RunTimings`, with one shared
  Zod schema (`runTimingsSchema`) for manifest reads. All timings are local wall-clock whole
  milliseconds and never leave the machine.
- `9315c17` adds timing regression tests: real-browser `plan()` asserts discovery/planning/
  total timings; Studio `/api/plan` job results assert `timings`; Studio recording reads `run.json`
  timings (`launchMs`, `captureMs > 0`, `rebuildMs`, `renderMs`, `encodeMs`, `exportMs`); replay
  rejects negative manifest timings; fresh export asserts `renderMs > 0` and `rebuildMs >= 0`.
- `applyDesktopProjectToRun` now times the Studio step-edit rebuild and writes `timings.rebuildMs`
  into `run.json`, preserving earlier timing fields through `atomicWriteAll`. `497c065` asserts
  `encodeMs > 0` for a fresh MP4 and for both single-pass and two-pass GIF exports, with
  `exportMs` covering render and encode work, and narrows the rebuild description to the phase
  before artifacts are written.
- R2 is `done` on PR #210 (merge pending): cold launch, discovery, planning, capture, rebuild,
  render, encode, cache and export timings are separated, documented and covered by focused tests.
  Full local `pnpm test` was not rerun in Wave 6.

Wave 6 local checks: core build, `pnpm typecheck`, `pnpm lint`, `pnpm check:docs` (90 documents
checked, 114 Markdown files classified), Prettier, local Gitleaks and focused tests (plan timings,
run manifest timings, CLI plan JSON timings, real-browser discovery/planning timings, Studio plan
job timings, real recording manifest timings, replay timing schema rejection, fresh/cache media
timings, GIF single-pass/two-pass timings, Studio step-edit rebuild manifest timings).

## Wave 7 - 29 December 2026

After the timing tests, P2 was implemented from `main` (`f630109`) on
`feat/brand-profile-validation` and opened as PR #211 (`2691d8d`). Audit follow-up `64c4959`
guarded `localStorage` against `SecurityError`, rejected whitespace-only logo text, extracted
`BrandProfileControls`, restored rights fields from a saved profile, and extended the browser
test to reload persistence and removal. Image logo support followed on the same branch: `df7ff77`
added the protocol image asset validator, compositor image rendering, Studio upload/preview and
profile storage, with tests and docs; `2d96138` tightened validation after the audit so PNG, JPEG
and WebP files must contain real image data, not only headers, and fixed upload MIME sniffing,
the pixel-limit label, concurrent edits and logo schema reuse. `591ca0d` adds a real-browser test
that saves a Studio project with an uploaded logo image, checks the stored file, reopens it from
the saved list after reload and verifies the preview and exported JSON keep the exact data URL.
No merge, tag or publish was done from this workspace.

| PR   | Branch                          | Head      | Status observed at update                                                 |
| ---- | ------------------------------- | --------- | ------------------------------------------------------------------------- |
| #211 | `feat/brand-profile-validation` | `591ca0d` | open; CI queued at update (1 job skipped, 10 queued; 0 failures observed) |

Wave 7 deliverables:

- `apps/studio/src/lib/brand-profile.ts` defines the local `BrandProfile` schema (schema version 1),
  `brandProfileFromInput`, `brandFromProfile`, strict load/save/clear storage helpers and a guarded
  `browserBrandStorage`. Validation checks the six-digit hex accent, brand name, text logo length
  and control characters (blank logo rejected), rights holder and rights confirmation.
- Contrast is checked against dark (`#0f141b`) and light (`#ffffff`) stage backdrops at 3:1;
  low contrast is a warning and does not block saving.
- `PresentationElements` renders `BrandProfileControls`: rights holder field, rights confirmation,
  live contrast warnings, and **Save brand profile**, **Apply saved brand** and **Remove saved
  brand** buttons. Saved profiles survive reload and restore the rights fields. Profiles stay in
  browser-local storage; nothing is uploaded.
- Image logo support (`df7ff77`, `2d96138`): `presentation.brand.logo` takes `text`, an embedded
  base64 `image` data URL (PNG, JPEG or WebP), or both, plus optional position; an empty logo is
  rejected. `packages/protocol/src/brand-image.ts` validates the media type and base64 shape,
  enforces 512 KiB decoded bytes, 2048 px per side and 2,000,000 pixels, and checks file
  signatures plus complete container structure: PNG chunks require IHDR, non-empty IDAT and IEND
  at the end; JPEG requires SOF, SOS, scan data and EOI (trailing bytes after EOI are accepted);
  WebP requires a real VP8/VP8L image chunk. Remote URLs, SVG and header-only files are rejected.
- The compositor loads the validated bytes once, draws the image in the chosen corner (with
  optional logo text beside it, or `brand.name` fallback for text-only marks), and throws when a
  caller passes an image logo without prepared image data. `brand-profile.ts` reuses the protocol
  logo schema; Studio picks the upload format from the bytes, shows the pixel limit, keeps the
  latest brand state after async reads, previews/removes the image, and stores it in the local
  profile.
- P2 is `done` on PR #211 (merge pending): text and image logo assets, rights declaration and
  contrast validation are implemented and covered by protocol, compositor, FFmpeg export, Studio
  unit/SSR and real-browser tests.
- `docs/usage/studio.md` and `docs/usage/project-format.md` document the image data URL format,
  limits, validation, rendering and profile behavior.

Wave 7 local checks after the image work: protocol build, core build, Studio build, root
`pnpm typecheck`, `pnpm lint`, `pnpm check:docs` (90 documents checked, 114 Markdown files
classified), Prettier, 39 protocol/Studio unit and SSR tests, 1 compositor image-logo test, 1 real
FFmpeg export test that reads back the logo pixels, real-browser Studio tests (SVG and truncated
PNG refusal, valid upload with a generic file MIME type, profile save/apply/reload/remove, and
project save with uploaded logo, disk check, reload/reopen and exported JSON check), and local
Gitleaks on each commit. The known
font-sensitive compositor test (`chapter: expected 128 to be greater than 200`) still fails on
this main-based branch because bundled fonts are not on `main`; the new image-logo test passes
without text fonts. Full local `pnpm test` was not rerun in Wave 7.

## Wave 8 - 29 December 2026

G1 was implemented from `main` (`f630109`) on `feat/explorer-separation` and opened as PR #212
(`f3862cc`). The Explorer entrypoint now only sets up the browser and guarded context and
re-exports the public API; traversal, element identity, view/menu observation and budgets live in
focused modules. The branch includes the `main` discovery truncation changes (depth-limit stop
reason, recorded limits and `discoveryTruncationMessage`) in the new modules. The audit found no
required code rework; internal exports were narrowed and budget deadline fields were made private.

| PR   | Branch                          | Head      | Status observed at update                                                                             |
| ---- | ------------------------------- | --------- | ----------------------------------------------------------------------------------------------------- |
| #211 | `feat/brand-profile-validation` | `70049cb` | open; passed 21 checks (17 success, 4 skipped, none failed); logo file input constrained at 200% text |
| #212 | `feat/explorer-separation`      | `f3862cc` | open; passed 21 checks (16 success, 5 skipped, none failed)                                           |

Wave 8 deliverables:

- `packages/core/src/explorer/index.ts` (71 lines) owns browser setup and wiring only; it
  re-exports `./types.js` and `elementKey` so existing callers keep the same public API.
- `types.ts` holds public interfaces, options and `discoveryTruncationMessage`; `budgets.ts` owns
  the shared deadline, navigation/settle/probe limits and `discoveryStopReason`; `traversal.ts`
  owns the same-origin queue, crawl loop, link filters, depth-limit detection, counters and
  recorded limits; `page-identity.ts` owns page settling, DOM extraction and accessibility
  identity resolution; `observation.ts` owns view/menu modeling, prerequisite chains, bounded
  probing and fingerprints.
- `budgets.test.ts` covers deadline arithmetic, reserve behavior and every stop-reason precedence
  (including `depth-limit`). `scripts/docs.mjs` reads `DEFAULT_EXPLORER_OPTIONS` from `types.ts`,
  and `docs/architecture/overview.md` records the module split.

Wave 8 local checks: core build, root `pnpm typecheck`, `pnpm lint`, Prettier, `pnpm check:docs`
(90 documents checked, 114 Markdown files classified), 12 focused test files with 100 tests passed
(explorer budget, accessible-name and diagnostics units; real-browser discovery, stateful probing,
containment and truncation limits; accessible names, hidden controls, side-effect guard, plan
state changes, CLI commands and docs tests), and local Gitleaks on the commit. The first branch
commit was rebased onto `f630109` so the newer truncation changes were carried into the split;
full local `pnpm test` was not rerun in Wave 8.

## Wave 9 - 29 December 2026

The PR #211 browser-test failure at `apps/studio/server/ui-interactions.test.ts:734` was reproduced
locally on `591ca0d`: at 200% text scaling the document overflow assertion failed (`expected 95 to
be less than or equal to 0`). The only element widening the page was the logo image file input
inside the brand grid. `70049cb` adds `min-w-0` to the file input label and
`w-full min-w-0 max-w-full` to the input in
`apps/studio/src/components/PresentationElements.tsx`; after the fix the document `scrollWidth`
equals the 1280 px viewport. The timeline span stays clipped by its own `overflow-x-auto` parent
and does not widen the document. Local checks on #211: Studio build, `pnpm lint`, Prettier,
`tsc -p tsconfig.test.json --noEmit`, the targeted browser test, `PresentationElements.test.ts`
(6 tests) and local Gitleaks. Hosted CI on `70049cb` passed 21 checks (17 success, 4 skipped, none
failed).

The next Now/Next item, F5, was implemented from `main` (`f630109`) on
`feat/director-goal-progress` and opened as PR #213 (`f08ebfb`). The audit found that active
view switches without `aria-selected=true` were still clicked and reported as executed;
follow-up `1bd1dda` treats active views and pressed controls as satisfied, stops view/toggle
clicks on satisfied controls, scopes prerequisite chain lookup to the same page, and keeps
pruned diagnostics consistent.

| PR   | Branch                          | Head      | Status observed at update                                                                 |
| ---- | ------------------------------- | --------- | ----------------------------------------------------------------------------------------- |
| #211 | `feat/brand-profile-validation` | `70049cb` | open; passed 21 checks (17 success, 4 skipped, none failed)                               |
| #212 | `feat/explorer-separation`      | `f3862cc` | open; passed 21 checks (16 success, 5 skipped, none failed)                               |
| #213 | `feat/director-goal-progress`   | `1bd1dda` | open; CI in progress at update (new run started: 5 jobs queued or in progress, 1 skipped) |

Wave 9 deliverables:

- PR #211 fix: the logo upload label and input now shrink inside the brand grid at 200% text
  scaling, so the responsive browser interaction test passes without a timeout or weaker
  assertion. The logo file input was the only document-widening element; the timeline's clipped
  span is contained by its own scroll area.
- F5 diagnostics: `NarrativeDiagnostics.goals` (optional) lists each objective control with
  `key`, `role`, `name`, `pageUrl`, `status`, `stepIds` and optional ordered `prerequisites`
  with `stepId`. Status is `satisfied-before`, `executed`, `excluded` or `not-planned`.
  `NarrativeDiagnostics.prerequisiteChains` (optional) lists each activated chain with
  `pageUrl`, target role/name and ordered prerequisite controls with step ids. Fields stay
  absent for plans without goals or chains, so existing snapshots are unchanged.
- F5 behavior: planned control actions are recorded with page and element context when steps are
  pushed. `goalComplete` now counts a goal control already in its final discovered state
  (checked checkbox/radio/switch, selected view switch, expanded or pressed toggle, active view
  control) as done, so the tour stops instead of moving to extra pages for an already-satisfied
  goal. Active views are detected through the discovered view even when `aria-selected` is
  absent; already-satisfied view switches and pressed toggles are not clicked. Prerequisite
  lookups stay on the action's page, and narrative diagnostics drop or downgrade references when
  validation removes invalid steps.
- F5 tests and docs: `packages/core/src/director/goal-progress.test.ts` (5 tests) covers
  already-satisfied goals (no click, no extra page), a two-level prerequisite chain with
  separated goal and prerequisite step ids, an excluded goal, an active tab without
  `aria-selected`, and pressed or expanded goal controls. `docs/usage/cli-reference.md`
  documents the new diagnostics fields.

Wave 9 local checks: core build; root `pnpm typecheck` (including `tsconfig.test.json`);
`pnpm lint`; Prettier check; `pnpm check:docs` (90 documents checked, 114 Markdown files
classified on the F5 branch); focused Vitest on `goal-progress.test.ts`, `index.test.ts` and
`plan-snapshot.test.ts` (3 files, 42 tests passed on `1bd1dda`; 40 passed before the audit
follow-up); local Gitleaks on the F5 diffs. For #211 the focused browser test and
`PresentationElements.test.ts` passed after the fix. Full local `pnpm test` was not rerun in
Wave 9.

## Wave 10 - 29 December 2026

The F5 goal and prerequisite diagnostics were extracted from the Director entrypoint into
`packages/core/src/director/goal-progress.ts` on PR #213 (initial head `18b5495`, final head
`8874c53`). The module owns the public
`GoalStatus`, `GoalProgress` and `PrerequisiteChain` types, goal satisfaction rules,
prerequisite-chain and goal-progress derivation, and diagnostic pruning. The Director entrypoint
re-exports the public types and calls the module with recorded actions. `goal-progress.test.ts`
now has 7 tests, adding direct regressions for cross-page chain attribution and pruned
`executed` goals, surviving prerequisites and incomplete chains.

G2 was implemented from `main` (`f630109`) on `feat/actor-region-context` and opened as PR #214
(initial head `6aca9c4`, final head `c0998e0`). G1 (PR #212) is a behavior-preserving Explorer
split that is not merged yet; G2
owns only Actor recovery, new tests and documentation, so it is independent of that split.

| PR   | Branch                          | Head      | Status observed at update                                                                  |
| ---- | ------------------------------- | --------- | ------------------------------------------------------------------------------------------ |
| #211 | `feat/brand-profile-validation` | `70049cb` | open; passed 21 checks (17 success, 4 skipped, none failed)                                |
| #212 | `feat/explorer-separation`      | `f3862cc` | open; passed 21 checks (16 success, 5 skipped, none failed)                                |
| #213 | `feat/director-goal-progress`   | `8874c53` | open; CI in progress at update (17 of 20 check runs completed, 3 in progress, none failed) |
| #214 | `feat/actor-region-context`     | `c0998e0` | open; CI in progress at update (3 completed, 7 in progress, 2 queued, none failed so far)  |

Wave 10 deliverables:

- F5 extraction (`8874c53`): `packages/core/src/director/goal-progress.ts` holds the goal and
  prerequisite diagnostics as pure functions over discovered pages and recorded actions.
  `goal-progress.test.ts` adds direct tests for cross-page chain attribution (an earlier
  prerequisite on another page must not satisfy a later page's chain) and pruning (an executed
  goal with no surviving step becomes `not-planned`, removed prerequisite step ids are dropped,
  and incomplete chains are removed). Pruning returns explicit `goals` and `prerequisiteChains`
  fields, so spreading the result over narrative diagnostics clears a stale chain; the test
  covers that merge.
- G2 context module: `packages/core/src/actor/target-context.ts` reads each candidate's nearest
  named landmark (`form: Billing`, `dialog: Invite`, `main`, and similar) and nearest preceding
  heading in that landmark. `selectCandidateIndexByContext` chooses only a unique match, giving a
  region match more weight than a heading-only match and returning null for ties or no match.
- G2 Actor recovery: the Actor remembers the last resolved target's region and heading on the
  current page and clears it on navigation and when a click changes the visible view (dialogs,
  active tabs/disclosures or hidden regions), so an old region cannot pick a duplicate in a new
  view. Resolved duplicates (`region-context`) and changed name equivalents use that context. When ambiguity remains, `AmbiguousTargetError` stops the
  step with a `Paused on ambiguous target` message that lists candidates; live presentation
  reports it through `onStepError` and the interactive CLI prompts at that boundary. `run.json`
  and `RunManifest.recoveries` accept the additive `region-context` reason. No protocol or
  project-schema change is included.
- G2 tests and docs: `target-context.test.ts` (4 tests), `actor/index.test.ts` (3) and
  `replay/index.test.ts` (8) cover selection, identity helpers and manifest parsing. Browser
  `replay-recovery.test.ts` (9 tests) covers delayed targets, unique equivalents, ambiguity
  refusal, a re-rendered duplicate Save resolved by region/heading, renamed equivalents resolved
  by region context, the new ambiguous-region error, and clearing context after a dialog opens.
  Browser `live-presentation.test.ts` (4 tests) covers advance/pause/stop, failed steps and
  pausing on ambiguity. Updated
  `docs/usage/cli-reference.md`, `docs/usage/api.md`, `docs/usage/troubleshooting.md` and
  `docs/architecture/overview.md`.

Wave 10 local checks: core build; root `pnpm typecheck` (including `tsconfig.test.json`);
`pnpm lint`; Prettier check; `pnpm check:docs` (90 documents checked, 114 Markdown files
classified on both branches); F5 focused Vitest on `goal-progress.test.ts`, `index.test.ts` and
`plan-snapshot.test.ts` (3 files, 44 tests passed on final head `8874c53`); G2 unit tests 15
passed across `target-context.test.ts`, `actor/index.test.ts` and `replay/index.test.ts`; G2
browser tests 13 passed across `replay-recovery.test.ts` and `live-presentation.test.ts` on final
head `c0998e0`; local Gitleaks on both final diffs. Full local `pnpm test` was not rerun in Wave 10. The first G2 typecheck failed on the new `live-presentation.test.ts` callback narrowing; the
test was corrected and typecheck plus the targeted test passed before the full 12-test browser
run.

A single Wave 10 audit checked F5, G2 and this ledger. It found two worthwhile fixes, both
applied: stale `prerequisiteChains` survived the prune merge in F5 (`8874c53`, with a merge
regression test), and remembered region context could choose an old-region duplicate after a
non-URL view change (`c0998e0`, with a dialog regression test and documented reset). Remaining
audit notes, not correctness blockers, are duplicated candidate-recovery code in Actor and the
approximate accessible-name reader in `target-context.ts`; both are left as follow-ups.

## Wave 11 - 29 December 2026

J1 was implemented from current `main` (`f630109`) on `feat/studio-start-screen` and opened as
PR #215 (initial head `4aa0a74`, final head `32ca706`). The Signal sample is packaged inside
Studio at `apps/studio/assets/signal` and kept in sync with `site/signal` by a test.

| PR   | Branch                     | Head      | Status observed at update                                                                                         |
| ---- | -------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------- |
| #215 | `feat/studio-start-screen` | `32ca706` | open; CI in progress at update (18 check runs: 12 success, 2 skipped, 4 in progress, none failed; CodeQL success) |

Wave 11 deliverables:

- Start screen: `apps/studio/src/components/StartScreen.tsx` replaces the editor while no
  project is open and offers four actions: **Open a project** (file chooser with one hidden file
  input plus saved-project list, with agent sessions still below), **Try Signal**, **Record from
  URL** (plans an automatic tour and starts a recording with the current theme and pace), and
  **Resume run**. `SourcePanel` and the sequence editor render only after a project opens.
- Signal sample: `GET /api/demo/signal` returns the Signal project with navigate URLs pointed at
  the requesting Studio host. `GET /signal/` and `GET /signal/index.html` serve the compact
  fixture from `apps/studio/assets/signal` (listed in package `files`) on loopback with
  `no-store`; `/signal` redirects to `/signal/`. Source and built server paths resolve the same
  packaged fixture; a test checks parity with `site/signal`.
- Resume run: the start screen reconnects to a running job found through `GET /api/jobs`, and
  lists runs marked `recoverable` by `GET /api/runs` when capture completed without a video or
  export stopped (`manifest.status === 'captured' || manifest.failureStage === 'export'`). A
  resumed plan job completes into the editor; clicking resume export on a capture-only run
  starts the export job.
- Capability warnings: `GET /api/health` now returns `capabilities.recording` and
  `capabilities.export` with `ready`, `detail` and `hint`. Studio computes these once at server
  start using `checkChromium` and `ffmpeg`/`ffprobe`; `healthCapabilities` overrides them in
  tests. The start screen shows warnings and disables **Record URL** when a required tool is
  missing, without blocking editing or the Signal sample. Both hints mention `journey doctor`.
- Tests and docs: new `start-screen.test.ts` (6 API tests, including fixture parity and
  package `files`) and `ui-start-screen.test.ts` (registered in the serialized browser suite:
  8 tests including a precondition check) cover the four actions, file chooser import, Signal
  loading and `/signal/` serving, plan-then-record cancellation, running-job resume that
  completes a plan, capture-only resume export start, narrow-width reflow and capability
  warnings. `ui-interactions.test.ts` plans from the start screen URL field and still checks
  planning explanations. `app.test.ts` checks health capability shape. `docs/usage/studio.md`
  documents the start screen, warnings, resume behavior and all new internal routes.

Wave 11 local checks (before the `32ca706` preload follow-up, which re-ran the focused suite
below): `pnpm --filter @journey/core build`; `pnpm --filter @journey/studio build`;
`pnpm lint`; `pnpm typecheck` (including `tsconfig.test.json`); Prettier check; `pnpm check:docs`
(90 documents checked, 114 Markdown files classified); unit Vitest on `app.test.ts`,
`start-screen.test.ts`, `projects.test.ts`, `jobs.test.ts`, `artifacts.test.ts` and
`ui-desktop.test.ts` (6 files, 75 tests passed); browser Vitest on `ui-start-screen.test.ts` and
`ui.test.ts` (2 files, 13 tests passed); focused `ui-interactions.test.ts` on save/reopen, start
screen planning, accessibility and contrast/layout (4 passed, 9 not selected); local Gitleaks on
the diff. Full local `pnpm test` was not rerun in Wave 11.

A single Wave 11 audit checked PR #215 and this ledger. It found three worthwhile gaps, all
fixed in `d72e680`: the start screen left the old empty editor and SourcePanel visible with
duplicate URL and file controls, so the editor now renders only after a project opens and App
owns one hidden file input; the Signal fixture was resolved through repository-relative paths
outside the Studio package, so it now ships in `apps/studio/assets/signal` with package `files`
and a site-parity test; resume export was only displayed, so tests now complete a resumed plan
and click resume export on a synthetic capture-only run. Docs and ledger now name the
`journey doctor` hint, the `/signal` redirect and the final head. Remaining optional notes not
changed: App still owns start-screen orchestration refs and style constants repeat across
components; no known correctness blocker remains.

Hosted CI on `d72e680` reported a high-severity CodeQL alert on `/api/demo/signal`: the route
handler read packaged fixture files per request and had no rate limiting. Fixed in `32ca706`:
the Signal template and HTML load once when the server is created, and the demo and `/signal/`
routes serve in-memory data. Re-checked after `32ca706`: Studio build, lint, typecheck,
`start-screen.test.ts` (6 tests), `app.test.ts` (45 tests), `ui-start-screen.test.ts` (8 browser
tests), Prettier check and local Gitleaks passed. CodeQL on `32ca706` succeeded; the rest of the
hosted checks were in progress at update. Full local `pnpm test` and `pnpm record:e2e` were not
run.

## Wave 12 - 29 December 2026

F6 was implemented from current `main` (`f630109`) on `feat/held-out-planner-comparison` and
opened as PR #216 (initial head `94ba161`, final head `42b2ceb`). The held-out hard benchmark
evaluates the optional AI planner on the same Atlas cases as the model-free planner. A real
local llama.cpp run with Qwen2.5 0.5B Q4_K_M was completed and recorded; a temporary local stub
was only used earlier to exercise the model path and is not recorded as a model result.

| PR   | Branch                             | Head      | Status observed at update                                                                                           |
| ---- | ---------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------- |
| #216 | `feat/held-out-planner-comparison` | `42b2ceb` | open; CI in progress at update (11 check runs reported: 1 skipped, 4 in progress, 4 queued, 2 pending, none failed) |

Wave 12 deliverables:

- Shared evaluation: `tests/integration/hard-benchmark.test.ts` uses one plan-evaluation path for
  both planners with the same cached discovery, objective when `useGoal` is true, and step limit
  for every `HARD_CASES` task. Model failures are recorded with a failure class; model values are
  never filled in when no model runs.
- Comparison metrics: new `tests/helpers/planner-comparison.ts` aggregates execution success, plan
  failures, invalid plans, coverage, objective fulfillment, grounding, ordering, redundancy,
  safety, step budget, continuity, duration accuracy and plan time, compares only measured
  metrics, and renders summary tables where unmeasured is never zero.
- Report: `benchmark.json` keeps the existing `fixtures` and deterministic `summary` fields for
  `scripts/compare-benchmark.mjs`, and adds `protocol`, `planners.deterministic`,
  `planners.model` and `comparison`. `summary.md` adds side-by-side and per-case tables and notes
  that the AI planner accepts no requested duration.
- Runner and docs: `scripts/benchmark-intelligence.mjs --suite hard --with-model` sets
  `JOURNEY_AI_BENCH=1`; `--with-model` with other suites exits 2. The model run requires
  `JOURNEY_AI_BASE_URL`, `JOURNEY_AI_API_KEY` and `JOURNEY_AI_MODEL` and uses the endpoint safety
  check used by AI planning. New `docs/engineering/held-out-planner-comparison.md` is the
  runbook: prerequisites, llama.cpp download/start command, model source and id discovery,
  environment variables, full chat-completions request contract, timeout guidance, result
  recording steps and recorded runs. `docs/engineering/quality-and-validation.md` links to it;
  `docs/manifest.json` and generated indexes include it.
- Tests: new `tests/integration/planner-comparison.test.ts` (4 tests) covers aggregation,
  failures, unmeasured model metrics and comparison formatting.
- Real recorded run: Qwen2.5 0.5B Instruct Q4_K_M from `Qwen/Qwen2.5-0.5B-Instruct-GGUF` on
  llama.cpp b13805 (`llama-b13805-bin-ubuntu-x64`), loopback 127.0.0.1:8080, 2 CPU threads, 45 s
  timeout and 512 max tokens; label `f6-qwen25-0.5b-q4_k_m`, 386 s. Model-free: 8/8 executions,
  coverage 0.875, objective fulfillment 1, zero violations, duration accuracy 0.9255, estimate
  accuracy 0.961, plan time 5.375 ms. Optional model: 1/8 executions, 7 plan failures (1 timeout,
  6 empty-plan), 6 invalid plans, coverage 0.500 (includes four featureless cases), objective 0,
  1 continuity violation, duration unmeasured, plan time 32242.25 ms; the one valid plan was an
  800 ms `wait` step. The negative result is kept and the endpoint was stopped after the run.
- Single audit of the docs follow-up (`6107a31`) found a factual error (the valid model plan was a
  wait step, not navigation), the missing `response_format: {type: "json_object"}` request contract,
  missing prerequisites/model source, duplicated instructions/template and an unclear note about
  separate model-free runs. All were fixed in `42b2ceb`; no audit fixes remain open.

Wave 12 local checks: `pnpm build`; `pnpm typecheck`; `pnpm lint`; Prettier on changed files;
`pnpm check:docs` (90 documents checked, 114 Markdown files classified); focused unit Vitest on
`planner-comparison.test.ts` (1 file, 4 tests passed); local Gitleaks on the diff.
`node scripts/benchmark-intelligence.mjs --suite hard --label f6-held-out-model-free` passed
(8 cases, 125 s): 8/8 executions, coverage 0.875, objective fulfillment 6/6 (1), 0
grounding/ordering/repetition/safety/step-budget/continuity violations, duration accuracy 0.938,
estimate accuracy 0.979, average plan time 3.75 ms; the report records model `not-run` and every
model comparison cell as `not measured`. The optional model path ran to completion on all 8 cases
against a temporary local OpenAI-compatible stub (paired fixture records and side-by-side
deltas); that stub artifact was deleted and is not evidence of real model quality. The real
Qwen2.5 0.5B run completed on all 8 cases in 386 s and is recorded in
`docs/engineering/held-out-planner-comparison.md`; the endpoint was stopped after the run.
Follow-up docs checks: `pnpm docs:sync`, `pnpm check:docs` (91 documents checked, 115 Markdown
files classified), Prettier check and local Gitleaks passed. Full local `pnpm test` and
`pnpm record:e2e` were not run.

## Wave 13 - 29 December 2026

Cloud AI provider compatibility was implemented as a stacked branch series on top of F6
(`feat/held-out-planner-comparison`, PR #216, head `42b2ceb`). Explicit `JOURNEY_AI_PROVIDER`
selects a provider; ambient cloud keys never select or enable a remote provider.
`JOURNEY_AI_API_KEY` overrides the provider's standard key variable, `JOURNEY_AI_BASE_URL`
overrides its endpoint and `JOURNEY_AI_MODEL` is required. The legacy three `JOURNEY_AI_*`
variables still select the generic `openai-compatible` endpoint without a provider variable.
Provider choice and credential handling are recorded in accepted ADR 0012
(`docs/decisions/0012-cloud-ai-providers.md`); setup and limitations are in
`docs/usage/ai-providers.md`.

The finalized stack has 26 open PRs: #217 framework, 24 stacked provider PR branches (#218-#241:
23 active provider adapters plus #231 as a docs-only GitHub Models retirement note), and #242
hardening. The framework adds one bounded request layer shared by the browser planner, Studio,
benchmarks and the desktop agent, with native adapters (OpenAI, Anthropic, Google Gemini, Azure
OpenAI, Cohere) and OpenAI-compatible cloud presets registered in
`packages/core/src/director/ai-provider-registry.ts`. API keys stay in auth headers only; remote
endpoints require HTTPS or loopback HTTP (unless `JOURNEY_AI_ALLOW_INSECURE_HTTP=1`); there are
no provider SDKs, streaming, provider-side tool loops or live cloud calls.

| PR   | Branch                           | Head      | Provider / purpose                       |
| ---- | -------------------------------- | --------- | ---------------------------------------- |
| #217 | `feat/ai-provider-framework`     | `fc06e9c` | Shared provider framework, guard and ADR |
| #218 | `feat/ai-provider-openai`        | `2927280` | OpenAI (native Chat Completions)         |
| #219 | `feat/ai-provider-anthropic`     | `4cb77b4` | Anthropic (native Messages API)          |
| #220 | `feat/ai-provider-google`        | `dd34a5d` | Google Gemini (native generateContent)   |
| #221 | `feat/ai-provider-azure`         | `a5e2b07` | Azure OpenAI (deployment endpoint)       |
| #222 | `feat/ai-provider-cohere`        | `ceb0159` | Cohere Chat v2 (native)                  |
| #223 | `feat/ai-provider-openrouter`    | `477e137` | OpenRouter                               |
| #224 | `feat/ai-provider-groq`          | `449bebe` | Groq                                     |
| #225 | `feat/ai-provider-mistral`       | `6a9bc99` | Mistral AI                               |
| #226 | `feat/ai-provider-deepseek`      | `dce9862` | DeepSeek                                 |
| #227 | `feat/ai-provider-xai`           | `576d671` | xAI                                      |
| #228 | `feat/ai-provider-together`      | `0ac017c` | Together AI                              |
| #229 | `feat/ai-provider-perplexity`    | `85bcab2` | Perplexity                               |
| #230 | `feat/ai-provider-fireworks`     | `65c9a5f` | Fireworks AI                             |
| #231 | `feat/ai-provider-github-models` | `a19a62f` | GitHub Models (retired; docs note only)  |
| #232 | `feat/ai-provider-huggingface`   | `b43e0e2` | Hugging Face router                      |
| #233 | `feat/ai-provider-nvidia`        | `a9750ba` | NVIDIA NIM                               |
| #234 | `feat/ai-provider-cerebras`      | `41e31a6` | Cerebras                                 |
| #235 | `feat/ai-provider-sambanova`     | `2a1035a` | SambaNova Cloud                          |
| #236 | `feat/ai-provider-moonshot`      | `4516ab7` | Moonshot AI (Kimi)                       |
| #237 | `feat/ai-provider-dashscope`     | `0f33e22` | Alibaba DashScope (Qwen)                 |
| #238 | `feat/ai-provider-minimax`       | `2b76607` | MiniMax                                  |
| #239 | `feat/ai-provider-deepinfra`     | `797e6bb` | DeepInfra                                |
| #240 | `feat/ai-provider-ollama-cloud`  | `3baa351` | Ollama Cloud                             |
| #241 | `feat/ai-provider-cloudflare`    | `71f9b66` | Cloudflare Workers AI                    |
| #242 | `fix/ai-provider-hardening`      | `0b7b0cf` | Remaining hardening and benchmark errors |

All 26 local branch refs and remote branch heads were updated to these commits after the final
stack rewrite. The rewritten commits were uploaded through a temporary branch, the temporary
branch was deleted, and GitHub PR branch refs were force-updated. PR descriptions for #217-#242
were refreshed to match the rewritten branches, including #231 (retitled `docs(ai): record GitHub
Models retirement`), #217 (framework scope now includes the guard, JSON-mode opt-out and
quick-start fix) and #242 (remaining desktop vision docs, benchmark config error and cross-provider
opt-out test). All provider PRs stay open and stacked in order: each base is the previous branch
(#242 is based on `feat/ai-provider-cloudflare`). No PR was merged (the stack stops before `main`
and no merge credential exists here). Live cloud qualification remains open because no provider
keys exist in this workspace.

Wave 13 deliverables:

- Shared provider layer: `packages/core/src/director/ai-provider-core.ts`,
  `ai-provider.ts`, `ai-provider-registry.ts` and `ai-providers/`; CLI disclosures and doctor,
  Studio and desktop messages, benchmark reports and tests now name the selected provider and
  report incomplete or unknown provider configuration without printing keys. Each cloud provider
  has its own module and PR; OpenAI-compatible clouds use `openAiCompatibleProviderSpec`.
- Docs: new `docs/usage/ai-providers.md` and `docs/decisions/0012-cloud-ai-providers.md`; updated
  quick-start, CLI reference, privacy, SECURITY, troubleshooting, agent docs, desktop README,
  held-out runbook, manifest and generated docs indexes.
- Moved into framework PR #217 by the stack rewrite: `aiEndpointIssue`, `aiEndpointConfigIssue`,
  `describeAiEndpoint` and the loopback helper live in `ai-provider.ts` and are enforced in
  `completeAiRequest`, `planWithAi` and the desktop gateway. The resolved config keeps the
  `JOURNEY_AI_ALLOW_INSECURE_HTTP` setting from the environment that created it, so callers with
  an injected environment get the same rule downstream. `jsonMode?: boolean` on
  `openAiCompatibleProviderSpec` lets compatible clouds omit `response_format`; the 10 prompt-only
  providers (Together, Perplexity, Fireworks, Hugging Face, NVIDIA, Cerebras, SambaNova, MiniMax,
  Ollama Cloud, Cloudflare) set `jsonMode: false` and document the request shape. Quick-start
  named-provider example corrected (`JOURNEY_AI_PROVIDER=openai`, `OPENAI_API_KEY`,
  `gpt-6.3-astra`). Framework tests grew to 29 with an injected-env allow-insecure test.
- Framework docs fixes from the single audit: privacy doc lists Bearer auth for OpenAI-compatible,
  OpenAI, Anthropic and Cohere endpoints (it no longer says `x-api-key` for Anthropic); OpenAI,
  Anthropic and Google sections list their documented aliases; the verification wording in
  `docs/usage/ai-providers.md` and ADR 0012 now distinguishes native protocol-stub tests from
  registry/JSON-mode coverage for OpenAI-compatible clouds.
- PR #242 now keeps only the desktop vision requirement (`docs/usage/agent.md`,
  `docs/usage/ai-providers.md`), the AI planning benchmark invalid-configuration throw, and the
  cross-provider opt-out test; its commit message is
  `fix(ai): finish provider hardening and benchmark config errors`.
- GitHub Models (PR #231) was fully retired on 30 July 2026 per
  `https://docs.github.com/en/rest/models/inference`; its provider module and registry entry were
  removed and the branch now carries only the retirement note in `docs/usage/ai-providers.md`, so
  later stacked provider branches inherit it. PR #231 metadata was updated to match the docs-only
  branch.
- Official-doc verification (endpoint, auth header, current model examples):
  - OpenAI: `https://api.openai.com/v1`, Bearer, `gpt-6.3-astra`, `gpt-6.2-sol`.
  - Anthropic: `https://api.anthropic.com/v1/messages`, `Authorization: Bearer` plus
    `anthropic-version: 2026-10-21`, `claude-sonnet-5-6`, `claude-opus-5-6`, `claude-haiku-5-5`;
    auth/version and model ids confirmed with official docs and Context7.
  - Google Gemini: `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`,
    `x-goog-api-key`, `gemini-4-carbon`, `gemini-helium`, `gemini-3.5-flash-lite`.
  - Azure OpenAI: deployment endpoint with `api-version` default `2024-10-21`, `api-key`,
    deployment examples `gpt-5.4-mini`, `gpt-6.3-astra`.
  - Cohere: `https://api.cohere.com/v2/chat`, Bearer, `command-a-plus-05-2026`,
    `command-a-03-2025`.
  - OpenRouter: `https://openrouter.ai/api/v1`, Bearer, `openai/gpt-5.2`,
    `anthropic/claude-sonnet-5.6`.
  - Groq: `https://api.groq.com/openai/v1`, Bearer, unchanged verified models
    `llama-3.3-70b-versatile`, `llama-3.1-8b-instant`.
  - Mistral: `https://api.mistral.ai/v1`, Bearer, `mistral-large-latest`, `mistral-5-flash`.
  - DeepSeek: base corrected to `https://api.deepseek.com` (no `/v1` suffix), Bearer,
    `deepseek-flash`, `deepseek-v4-pro`.
  - xAI: base corrected to `https://api.grok.com/v1`, Bearer, `grok-4.7`, `grok-4.6`.
  - Together AI: base corrected to `https://api.together.ai/v1`, Bearer,
    `MiniMaxAI/MiniMax-M3.1-Flash`, prompt-only JSON.
  - Perplexity: base corrected to `https://api.perplexity.ai/orchestrator/v1`; docs note the Sonar
    Chat Completions API ended 27 September 2026 and this adapter uses the Orchestrator API;
    Bearer, `perplexity/glm-5.3`, `perplexity/glm-5.3-flash`, prompt-only JSON.
  - Fireworks AI: `https://api.fireworks.ai/inference/v1`, Bearer,
    `accounts/fireworks/models/glm-5p3-flash`; structured output uses JSON schema or grammar, so
    the adapter omits `response_format`.
  - Hugging Face: `https://router.huggingface.co/v1`, Bearer (`HF_TOKEN` or
    `HUGGINGFACE_API_KEY`), `reflection/Beam-1.0-501B-A23B:baseten`,
    `deepseek-ai/DeepSeek-V4.1-Flash-1017:baseten`, prompt-only JSON.
  - NVIDIA NIM: `https://integrate.api.nvidia.com/v1`, Bearer,
    `nvidia/nemotron-3-ultra-550b-a55b`, `moonshotai/kimi-k3.1-pro`, prompt-only JSON; endpoint
    and auth confirmed with Context7 `/websites/api_nvidia`.
  - Cerebras: `https://api.cerebras.ai/v1`, Bearer, `qwen-3.8-27b`, `gpt-oss-120b`,
    prompt-only JSON.
  - SambaNova Cloud: `https://api.sambanova.ai/v1`, Bearer, `MiniMax-M3.1-Flash`,
    `gpt-oss-120b`, `GLM-5.3`, prompt-only JSON; endpoint and auth confirmed with Context7
    `/websites/sambanova_ai_en`.
  - Moonshot AI: `https://api.moonshot.ai/v1`, Bearer, `kimi-k3.2-flash`; docs give the
    mainland-China override `https://api.moonshot.cn/v1`.
  - Alibaba DashScope: `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`, Bearer,
    `qwen4-max`, `qwen3.8-max`; docs state existing domains remain usable and show
    workspace-specific domains through `JOURNEY_AI_BASE_URL`.
  - MiniMax: `https://api.minimax.io/v1`, Bearer, `MiniMax-M4`, `MiniMax-M3.1-Flash`,
    prompt-only JSON; docs note optional US host `https://api-us.minimax.io/v1`.
  - DeepInfra: `https://api.deepinfra.com/v1/openai`, Bearer,
    `deepseek-ai/DeepSeek-V4-Flash-0731`.
  - Ollama Cloud: `https://ollama.com/v1`, Bearer, `gemma4:31b`, prompt-only JSON; docs point
    self-hosted Ollama users to the generic loopback provider.
  - Cloudflare Workers AI: account-scoped
    `https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/v1`, Bearer,
    `@cf/google/gemma-4-26b-a4b-it`, prompt-only JSON; account endpoint resolution test retained.

Wave 13 local checks (final rewrite):

- Top branch `0b7b0cf`: Prettier check pass; `pnpm --filter @journey/core typecheck` pass;
  `pnpm check:docs` pass (93 documents checked, 117 Markdown files classified); focused unit
  Vitest 4 files / 77 tests passed (`ai.test.ts` 35, `gateway.test.ts` 5,
  `computer-use.test.ts` 18, `commands.test.ts` 19).
- Every one of the 26 rewritten commits (`fc06e9c` through `0b7b0cf`) passes its own
  `packages/core/src/director/ai.test.ts` run: 29 tests on the framework, 29-33 across provider
  commits, 34 on Cloudflare and 35 on the hardening top.
- Full workspace `pnpm build`, full workspace `pnpm typecheck`, full lint, local Gitleaks, Studio
  server tests, full `pnpm test` and live cloud qualification were not rerun in this final pass.
  Earlier pre-rewrite runs are superseded by these checks; no live provider call was made.

## Validation summary (this pass)

- `pnpm build`: pass (all five workspace packages, including Studio and the CLI).
- `pnpm lint`: pass. `pnpm format:check`: pass.
- `pnpm check:docs`: pass, 101 documents checked, 131 Markdown files classified. `pnpm docs:sync` run after manifest changes.
- `pnpm typecheck`: pass for workspace packages and `tsconfig.test.json`.
- `pnpm test` (after extracting local Playwright libraries; rerun on the final branch state): 129 test files passed, 1 failed, 11 skipped; 1455 tests passed, 1 failed, 18 skipped. The only failure is `packages/core/src/capture/compositor.test.ts` > `rasterizes every presentation element kind and the brand mark` (`chapter: expected 128 to be greater than 200`), which also fails on the baseline in this font-limited container and is not a regression from this pass. This full run belongs to Wave 1/2 and was not repeated in Wave 3; see the Wave 3 local checks above for the focused runs.
- Real `journey demo --out <tmp>`: exit 0; MP4 H.264, 1920x1080, 30 fps, 9.0 s, 536,368 bytes; temporary server stopped.
- Real drift smoke on that run: baseline exit 0, `--ci drift compare` exit 0 (`drift.pass`, 8 steps compared), HTML report written, `drift accept` and `drift rollback` exit 0.
- `tsc -p examples/sdk-consumer/tsconfig.json`: pass against the built core package.
- `node scripts/validate-release.mjs`: exits 1 until tag `v0.3.0` exists (expected by design; validation only).
- Docker image: not built or run (no Docker daemon in this workspace).

## Operating scorecard (no fabricated evidence)

| Measure            | Status in this pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| First export       | Not observed with external testers. One real `journey demo` run produced a valid 9 s MP4 locally; external first-export timing is unmeasured.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Repeat use         | Not observed. Drift and selective-regeneration work is local evidence only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Reliability        | PR #193 CI on `02d0161` passed 23 checks (19 success, 4 skipped, none failed) including the verify matrix, REUSE, CodeQL and gitleaks. Wave 2 PR heads passed hosted CI: #194 21 checks, #195/#196/#197 21 checks each, #198 18 checks; no failures. Wave 3: #199 and #201 were merged into `main`; follow-ups #202 and #203 passed 21 checks each on their merged heads (17 success, 4 skipped; 16 success, 5 skipped) and were merged as `498e3ad` and `ba36759`; #200 passed 21 checks on `b7fb513` (17 success, 4 skipped); #198 passed 18 checks on `013b405`. Wave 4: #204 merged as `7f0f29f`; #205 passed 21 checks on `bb004bd` (16 success, 5 skipped); #206 passed 21 checks on `b055202` (17 success, 4 skipped, none failed). Wave 5: #207 hit a Gitleaks false positive on a constant name in its first commit and was replaced by clean one-commit PR #208 on `84fb67c`, which passed 21 checks (16 success, 5 skipped, none failed); parser follow-ups `a371f1a` and `45ca1c8` were pushed to #208, and `45ca1c8` passed 21 checks (17 jobs succeeded, 4 jobs skipped, none failed). Wave 6: #209 merged as `f630109` after 21 checks on `68a3b55` (15 jobs succeeded, 4 jobs skipped, 2 checks passed); follow-up #210 on `59975ce` passed 21 checks (17 jobs succeeded, 4 jobs skipped, none failed); #210 on `497c065` passed 21 checks (15 jobs succeeded, 4 jobs skipped, 2 checks passed). Wave 7: #211 on `64c4959` had CI in progress at update; heads `2d96138` and `591ca0d` were pushed, with CI for `591ca0d` later observed with 3 failed `verify` jobs (Node 22/24/26) at `apps/studio/server/ui-interactions.test.ts:734`, 12 success, 4 skipped and 2 checks passed. Wave 8: #212 on `f3862cc` had CI in progress at update (6 jobs in progress, 4 queued, 1 skipped, none failed). Wave 9: #211 on `70049cb` passed 21 checks (17 success, 4 skipped, none failed); #212 on `f3862cc` passed 21 checks (16 success, 5 skipped, none failed); #213 on `1bd1dda` had CI in progress at update (new run started: 5 jobs queued or in progress, 1 skipped, none failed). Wave 10: #213 on `18b5495` passed 21 checks (16 success, 5 skipped, none failed); #213 on final head `8874c53` had CI in progress at update (17 of 20 check runs completed, 3 in progress, none failed); #214 on `6aca9c4` had CI in progress at update; #214 on final head `c0998e0` had CI in progress at update (3 completed, 7 in progress, 2 queued, none failed so far). Wave 11: #215 on initial head `4aa0a74` completed 21 check runs; #215 on `d72e680` reported a high-severity CodeQL missing-rate-limit alert on `/api/demo/signal`, fixed in `32ca706`; on `32ca706` CodeQL succeeded and CI was in progress at update (18 check runs: 12 success, 2 skipped, 4 in progress, none failed). Wave 12: #216 on `94ba161` completed 21 check runs (16 success, 5 skipped); #216 on final head `42b2ceb` had CI in progress at update (11 check runs reported: 1 skipped, 4 in progress, 4 queued, 2 pending, none failed). Local full `pnpm test` was not rerun after Wave 2; focused Wave 3/4/5/6/7/8/9/10 checks passed; the font-sensitive compositor test passes with bundled fonts on branches that carry them. |
| Regeneration value | Not measured. Needs matched full builds versus one-scene edits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Contributor funnel | Not observed. No community engagement is claimed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Review burden      | Not observed. No issue or PR response times are claimed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Release integrity  | Local checks and tarball evidence only. No npm publication, tag or GitHub Release was created in this pass.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## How to resume

1. Read this ledger and the latest commits on the working branch.
2. Run `pnpm install --frozen-lockfile`, `pnpm build` and `pnpm verify` (use a machine with Chromium system libraries and FFmpeg).
3. Pick the next `open`/`partial` item in the `Now` or `Next` window. Keep one branch per purpose and record the command output in the evidence column.
4. Monitor CI on open PR heads; #193, #194, #195, #196, #197, #198, #200, #205, #206, #208, #210, #211, #212, #213, #214, #215 and #216 need independent review and merge (#208 passed hosted CI on `45ca1c8`; #210 on `497c065`; #211 on `70049cb` passed 21 checks with 17 success and 4 skipped; #212 on `f3862cc` passed 21 checks with 16 success and 5 skipped; #213 on `18b5495` passed 21 checks with 16 success and 5 skipped, and final head `8874c53` has CI in progress at update; #214 on final head `c0998e0` has CI in progress at update; #215 on initial head `4aa0a74` completed 21 check runs, `d72e680` hit a high-severity CodeQL rate-limit finding fixed in final head `32ca706`, and on `32ca706` CodeQL succeeded with CI in progress at update: 12 success, 2 skipped, 4 in progress, none failed; #216 on `94ba161` completed 21 check runs with 16 success and 5 skipped; #216 on final head `42b2ceb` had CI in progress at update: 11 check runs reported, 1 skipped, 4 in progress, 4 queued, 2 pending, none failed) (#199, #201, #202, #203 and #204 are already merged into `main`, and #209 is merged as `f630109`; for stacked #198, merge #197 first or update its base; #207 is superseded by #208). Merging needs a GitHub credential with merge permission; no token exists here. F6 is done on PR #216: the held-out comparison, local model runbook and a real Qwen2.5 0.5B run (negative result) are recorded in `docs/engineering/held-out-planner-comparison.md`; a stronger local model is still needed for a positive model-quality comparison. G1 is done on PR #212, G2 is done on PR #214, F5 is done on PR #213 and J1 is done on PR #215. Next open items in the Now/Next window follow the ledger. Cloud provider PRs #217-#242 are stacked in order on top of #216; merge them in sequence. The shared framework PR #217 carries the endpoint guard, JSON-mode opt-out and quick-start fix; #231 is a docs-only GitHub Models retirement note; #242 keeps the desktop vision docs, benchmark config error and cross-provider opt-out test. No GitHub merge credential exists here, and live cloud qualification still needs provider keys.
5. Blocked items need explicit authority, hardware or private-repository access. Do not mark them done without that evidence.
