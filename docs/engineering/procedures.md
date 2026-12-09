# Development procedures

Consolidated standard operating procedures for Journey. They are organized by capability, not one file per
procedure. Every procedure names when it applies, what it needs, what to do, what evidence to leave and when
it is done. Detailed qualification methods for product work live in
[quality-and-validation.md](quality-and-validation.md); releases live in
[release-and-maintenance.md](release-and-maintenance.md).

Common shorthand used below:

- **Verify** - `pnpm verify` (build, lint, format check, typecheck, tests).
- **Record check** - `pnpm record:e2e` (real Chromium capture + FFmpeg export, opt-in).
- **Evidence** - command output, a test name, a screenshot/frame/video, or a measurement, pasted into the PR.

---

## Engineering

### E1. Project orientation

**When** starting any task in an unfamiliar area.
**Inputs** README, [architecture overview](../architecture/overview.md), MVP spec, `AGENTS.md`.
**Steps** Identify the package that owns the behavior; read its entry point and tests; trace one example
end to end; check recent history with `git log --oneline -- <path>`.
**Evidence** A one-paragraph orientation in the task notes or issue comment.
**Done** You can name the modules involved and the command that exercises the behavior.

### E2. Task assessment and planning

**When** always, before implementation.
**Steps** Restate the goal; classify the task (trivial/standard/significant/critical/release); list acceptance
criteria; list the files you expect to touch; decide what evidence proves success; stop and ask if the
scope is ambiguous or the change is critical without authorization.
**Evidence** The plan in the issue or PR description.
**Done** The plan fits on one screen and a reviewer could agree with it.

### E3. Technical research

**When** the decision is not obvious or the API may have changed.
**Steps** Prefer primary sources: official docs, source code, changelogs, specs. Check the version actually
pinned in the lockfile. Record the options considered and why one won. Never claim a capability you did not
confirm.
**Evidence** Links and a short decision note in the issue/PR.
**Done** The chosen approach is justified against at least one real alternative.

### E4. Build-versus-reuse evaluation

**When** implementing substantial functionality or reconsidering an existing one.
**Steps** Follow [engineering-standard.md §6](engineering-standard.md#6-build-versus-reuse). Compare the
existing implementation, established libraries and the platform. Decide explicitly.
**Evidence** A reuse decision paragraph: candidates, criteria where they differed, decision.
**Done** The decision is recorded and the dependency cost is understood.

### E5. Feature implementation

**When** an accepted feature issue is assigned.
**Steps** Write or extend the protocol contract first if the feature crosses a boundary; add a failing test
for the core behavior; implement the simplest version; cover the failure path; update docs and examples;
run Verify.
**Evidence** Tests added, Verify output, docs diff.
**Done** Acceptance criteria met, tests protect the behavior, no scope creep in the diff.

### E6. Bug investigation and repair

**When** something is broken or behaves contrary to docs.
**Steps** Reproduce it exactly (command, URL, artifact); minimize it; find the root cause before editing;
add a regression test that fails; fix the cause, not the symptom; re-run the reproduction and the suite.
**Evidence** Reproduction, root cause, failing-then-passing test output.
**Done** The original reproduction no longer fails and the regression test would catch a recurrence.

### E7. Refactoring and simplification

**When** code is harder to understand or maintain than it needs to be.
**Steps** Establish a green baseline; state the readability or correctness goal; refactor in small
behavior-preserving steps; run tests after each step; compare the diff for accidental behavior change.
**Evidence** Baseline and final Verify output; a sentence on what became simpler.
**Done** The same behavior with less code, clearer boundaries or fewer concepts - and passing tests.

### E8. Dependency management

**When** adding, upgrading or removing a dependency.
**Steps** Justify it (E4); check maintenance, license, size, transitive footprint and security advisories;
add with `pnpm add` so the lockfile updates; run Verify and the affected recording/browser tests; note the
license in `THIRD_PARTY_NOTICES.md` if it is a new third-party component.
**Evidence** Rationale, version, license, Verify output.
**Done** The dependency earns its cost and the lockfile is committed with it.

### E9. Architecture changes

**When** module boundaries, data flow, storage or the protocol change shape.
**Steps** Treat as significant or critical; write an ADR draft (context, options, decision, consequences);
get maintainer agreement before large work; migrate incrementally; keep old formats readable or document
the break.
**Evidence** ADR under `docs/decisions/`, migration tests, updated architecture overview.
**Done** The decision is durable, documented and the code reflects it.

### E10. Documentation maintenance

**When** behavior, commands, structure or policy changes.
**Steps** Update the authoritative document, not a copy; check every command you touch; fix links; keep the
README short and link outward.
**Evidence** `pnpm format:check` and the diff.
**Done** No document contradicts the code.

---

## Quality assurance

### Q1. Baseline qualification

**When** starting work, especially after pulling or switching branches.
**Steps** Ensure a clean tree, `pnpm install --frozen-lockfile`, then Verify. Record any pre-existing failure
before blaming your change.
**Evidence** Baseline output; pre-existing failures named.
**Done** You know exactly which failures are yours.

### Q2. Unit, integration and end-to-end testing

**When** every behavior change.
**Steps** Unit test next to the code for logic; integration under `tests/integration` for module combinations
and real-browser flows; `tests/e2e` for full pipelines. Add the lowest level that can catch the bug.
**Evidence** Test names and output.
**Done** New behavior is covered, and the suite is green.

### Q3. Browser verification

**When** discovery, execution, capture or Studio changes.
**Steps** Run against the local fixture server (`tests/fixtures` or `scripts/serve-fixtures.mjs`); exercise
the actual browser path, not a mock; check console errors and unexpected network requests.
**Evidence** The scenario, observed behavior, and any console output.
**Done** Observed in a real browser, or explicitly marked unverified with the reason.

### Q4. Visual and UX review

**When** UI, generated video or branding changes.
**Steps** Capture before/after; check hierarchy, alignment, readability, empty/error states, keyboard use
and contrast for Studio; watch the generated video at normal speed.
**Evidence** Images/video in the PR plus a short critique.
**Done** The change looks intentional on the smallest and largest supported sizes.

### Q5. Generated demonstration review

**When** planning, motion, capture or export changes.
**Steps** Use the checklist in [quality-and-validation.md §1-3](quality-and-validation.md): story
coherence, meaningful actions, cursor and scroll quality, framing, pacing, final media properties.
**Evidence** The project file, the exported MP4, `ffprobe` output and a few extracted frames.
**Done** The demonstration is watchable, accurate to the app, and its defects are either fixed or filed.

### Q6. Performance benchmarking

**When** a change could affect discovery duration, capture cadence, encoding time or Studio responsiveness.
**Steps** Use a fixed fixture and machine; measure before and after with the same command; report median of
at least three runs, plus the environment.
**Evidence** Numbers with units and the command used.
**Done** The claim is measured, not asserted.

### Q7. Security and privacy review

**When** permissions, origins, untrusted input, embeddings, file access, dependencies or CI change.
**Steps** Re-check the invariants in [engineering-standard.md §4](engineering-standard.md#4-journey-specific-boundaries);
trace every untrusted input to its sinks; confirm no secret or local data leaves the machine; run the
security-relevant tests; for critical changes, request independent review.
**Evidence** Threat notes, tests, and a statement of what was checked.
**Done** No unresolved high-severity path, or a documented maintainer decision.

### Q8. Code quality and readability review

**When** before requesting review.
**Steps** Read the full diff; rename for clarity; delete dead code and debug output; check error messages;
confirm comments explain intent; check that abstractions pull their weight.
**Evidence** A self-review note with anything intentionally left.
**Done** You would approve this diff as a stranger.

### Q9. Regression investigation

**When** a previously working behavior fails.
**Steps** Reproduce on `main` if possible; bisect or trace the introducing change; read its PR and tests;
fix forward or revert; add the missing test.
**Evidence** The failing case, the introducing commit if known, and the fix.
**Done** The regression is covered by a test and the cause is understood.

### Q10. Independent qualification

**When** significant, critical or release work; whenever the author's judgment is not enough.
**Steps** Use a second reviewer (human, or a scoped read-only agent whose independence is disclosed). Give
it the acceptance criteria and the diff, not your conclusions. Record findings and resolutions.
**Evidence** The review perspective, findings and what changed.
**Done** Findings are resolved or explicitly accepted by a maintainer.

---

## Open-source stewardship

### S1. Contributor onboarding

**When** a new contributor appears or onboarding docs change.
**Steps** Point to [CONTRIBUTING.md](../../CONTRIBUTING.md); help them choose a scoped issue; confirm their
environment; offer review expectations. Never require AI tooling.
**Evidence** A working first build/test, or the undocumented step that blocked it (then fix the docs).
**Done** The contributor can run the project and knows where to ask questions.

### S2. Issue triage

**When** a new issue arrives.
**Steps** Reproduce or ask for a reproduction; classify (bug, feature, docs, question, security); set labels;
deduplicate; decide accept/decline/needs-info; close with an explanation when declining.
**Evidence** Labels and a short triage comment.
**Done** Every open issue has an owner decision or a clear request for information.

### S3. Feature proposals

**When** an issue asks for new capability.
**Steps** Check the MVP spec and roadmap: is it in scope now, deferred, or out? Ask what problem it solves;
sketch the smallest version; get maintainer acceptance before implementation.
**Evidence** A decision on the issue.
**Done** Accepted with acceptance criteria, or declined with the reason and the roadmap pointer.

### S4. Branch and commit management

**When** starting or finishing work. See [development-workflow.md §3-4](development-workflow.md#3-branches).
**Evidence** A clean `git status` and focused commits.
**Done** The branch contains only the intended change.

### S5. Pull request preparation

**When** the change is ready.
**Steps** Fill the template; include evidence; self-review; ensure CI is green; mark significant or critical
notes; request review.
**Evidence** The PR description.
**Done** A reviewer can understand and verify it without asking you for context.

### S6. Pull request review

**When** reviewing.
**Steps** Read the issue and PR first; check scope, correctness, tests, security, readability and evidence
in that order; run it locally when behavior is subtle; write actionable, respectful comments; distinguish
blocking from optional.
**Evidence** Review comments; approval or request-changes with reasons.
**Done** The decision is clear and justified.

### S7. Contributor communication

**When** responding to issues, PRs or discussions.
**Steps** Assume good intent; be specific; explain the why behind a decline; thank people; never require
private context. Keep AI-generated comments clearly the human's responsibility.
**Done** The contributor knows the next step.

### S8. Vulnerability reporting

**When** a security report arrives or a vulnerability is found.
**Steps** Handle privately per [SECURITY.md](../../SECURITY.md); reproduce in isolation; assess severity;
fix on a private branch if needed; coordinate disclosure with the reporter; credit them unless they decline;
publish an advisory when a fix is available.
**Done** Fixed, verified, disclosed responsibly.

### S9. Release preparation

Follow [release-and-maintenance.md](release-and-maintenance.md#release-procedure).

### S10. Incident response and rollback

Follow [release-and-maintenance.md](release-and-maintenance.md#incident-response-and-rollback).

### S11. License and provenance review

**When** adding a dependency, asset, font, image, dataset or copied code.
**Steps** Identify the source and license; check compatibility with Journey's (still undecided) final license;
record attribution in `THIRD_PARTY_NOTICES.md` or the asset's source note; never import code of unknown
origin. Licensing decisions belong to the founder - raise them, do not invent them.
**Evidence** Source, license and attribution for each added third-party item.
**Done** Provenance is traceable and no incompatible license was introduced.

### S12. Repository maintenance

**When** periodically or when drift is noticed.
**Steps** Check stale issues and branches; prune merged branches; review Dependabot PRs; confirm CI health;
check docs links; keep `main` releasable. Do not perform destructive cleanup without confirming it is merged
work.
**Done** The repository is tidy without losing anyone's work.

---

## Journey-specific engineering

Detailed evaluation methods are in [quality-and-validation.md](quality-and-validation.md).

- **J1. Application discovery evaluation** - accuracy of the discovered map, coverage of real features,
  boundedness, read-only safety, behavior on hostile or broken pages.
- **J2. Demonstration planning evaluation** - meaningful action selection, coherent story, no pointless or
  unsafe steps, deterministic fallback quality, AI plan validity.
- **J3. Cursor, scrolling, motion and cinematography evaluation** - natural movement, correct placement,
  smooth scroll, framing, zoom, pacing, transitions.
- **J4. Capture and rendering qualification** - frame cadence, dropped/duplicated frames, sync, dimensions,
  codec/container validity, duration, encode time, playback compatibility, perceptual quality.
- **J5. Showcase and example production** - every example is real, reproducible, current and representative;
  never claim a site has a feature Journey did not discover.
- **J6. Protocol and project format compatibility** - schema versioning, backward readability, validation
  errors, migration notes, round-trip tests.
- **J7. Brand and artwork production** - preserve identity; no generic AI-looking assets; source files and
  licenses recorded; founder approves substantial changes.
- **J8. Studio experience evaluation** - usability, accessibility (keyboard, focus, contrast), responsiveness,
  error handling, honesty of status, persistence behavior.

For each: **When** the area changes; **Steps/Evidence/Done** as defined in the quality guide's matching
section.
