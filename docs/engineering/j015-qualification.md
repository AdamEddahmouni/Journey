# J015 qualification - demonstration intelligence

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

This record covers the J015 campaign: discovery, target resolution, plan
validation, deterministic/AI/manual planning, ineffective interactions and
narrative order. It is engineering evidence, not a product claim of
human-level application understanding.

## Environment and baseline

- Node.js 22+, pnpm 11, Chromium (Playwright 1.65), FFmpeg on `PATH`.
- Baseline code: `refactor/j013-j014-simplification` @ `693e030`, the last
  locally qualified state (87 tests, one opt-in recording test skipped).
- J015 branch is based on that state. No prior campaign was merged or rewritten.
- The same benchmark harness (`tests/integration/intelligence-benchmark.test.ts`)
  ran against both trees, in an isolated worktree for the baseline.

## Benchmark method

For every fixture entry point the harness records discovery, deterministic
planning and real execution, and writes JSON under `artifacts/j015/<label>/`
(gitignored). It measures: pages and elements discovered, plan length, actions
by type, state-changing actions (`click`/`type`/`select`), executed scroll
events and zero-distance scrolls, execution success, reproducibility (a second
discovery produces the same signature), planning time and feature coverage.

Feature coverage is a proxy: a fixture objective is covered when its text
appears in the plan or is visible on arrival. It is not a human judgment of
quality. Fixture objectives live in the benchmark, not in the planner.

## Objective results

| Signal (9 fixture entry points)       | Baseline | J015 |
| ------------------------------------- | -------- | ---- |
| Plan steps                            | 39       | 30   |
| State-changing actions                | 3        | 17   |
| Executed scroll events                | 14       | 2    |
| Zero-distance scroll events           | 11       | 0    |
| Average feature coverage (proxy)      | 0.52     | 1.00 |
| Discovery reproducible                | yes      | yes  |
| Deterministic replanning reproducible | yes      | yes  |
| Execution failures                    | 0        | 0    |

Per application, the J015 planner now fills form fields with synthetic values
(forms: 6 feature actions), switches tabs and filters rows (dashboard: 2),
switches the SPA view (1), configures size and colour (configurator: 2), waits
for late content (delayed), keeps the unreliable page minimal (broken: one
navigation), and still avoids every hostile control while following the safe
link (hostile: 2 steps, 1 click).

The baseline plan for the marketing site was 7 steps with 3 scrolls of which
only 2 moved; the J015 plan is 7 steps with 3 state-changing actions and 3
scroll steps, one of which the Actor suppressed because the target was already
visible (2 scroll events recorded), plus a full tour before the newsletter
interaction.

## Reuse decisions

- Accessible names: Playwright's own `ariaSnapshot` (already a dependency) is
  the authoritative mechanism. Journey parses its one-line YAML output instead
  of reimplementing the accessible-name algorithm or adding a library.
- Browser observation, element identification and validation use the existing
  Playwright/Zod stack. No new dependency was added for planning, relevance or
  workflow discovery: the heuristics are small, readable and measured here.
- No machine-learning infrastructure or custom model was introduced.

## Held-out generalization

`tests/fixtures/shop/` was written after the planner rules were settled, has
no fixture-specific planner rules and is not part of the tuning benchmark. One
evaluation produced a valid, executable 10-step tour (tab, filter, sort,
checkbox, quantity, section scroll, return to top, cart page, quantity) with no
consequential target and no zero-distance scroll.

That evaluation surfaced one general defect: the consequential-URL heuristic
did not treat a file extension as a boundary, so `delete.html` was crawled. The
boundary rule was fixed and unit-tested. The planner itself was not changed.

## Representative recordings

Automatic plans were recorded for landing, SPA, forms, dashboard, configurator
and hostile applications in both trees (real browser, screencast, compositor,
FFmpeg H.264 1080p30, `pace: fast`).

- Comparisons: `artifacts/j015/comparison/<fixture>/{baseline,improved}.mp4`
- Full runs and manifests: `artifacts/j015/recordings/{baseline,improved}/`
- Benchmarks: `artifacts/j015/{baseline-v2,improved-final}/benchmark.json`
- Held-out plan: `artifacts/j015/held-out/plan.json`

`artifacts/` is gitignored; the recordings are local deliverables.

## Repository and integration state

- J015 is based on `refactor/j013-j014-simplification` @ `693e030`, which
  contains J013/J014 and depends on `fix/j010-security-containment` @ `b1f31fe`
  and `chore/engineering-foundation-j000` @ `5fe4912`.
- PR #41 (J000 into `main`) was checked on 2026-12-10: open and mergeable, with
  no CI status checks reported. The historical GitHub Actions startup failure
  is unresolved.
- No campaign has been merged. The security and simplification branches are
  local-only, and the J015 branch `feat/j015-demonstration-intelligence` is
  local-only as well.
- Integration risk: each campaign is a dependent layer. They must be
  integrated in order (J000, security, simplification, J015), re-verified after
  each merge, and PR #41's CI must be repaired first. Do not merge without
  maintainer authorization.

## Subjective evaluation (pending)

Narrative coherence and cinematic quality require human viewing. No subjective
score is claimed here. The objective structure is: open the application, tour
content and controls in document order, switch one view, then move to one
related page and show its best feature, with no padding and no minimum length.
A one-step demonstration (broken fixture) is accepted as complete.

Known media observation for J016/J017: screencast frames are produced on visual
change, so no-op-heavy baseline runs contain as few as 3 frames while the J015
forms run contains 98. This is a capture/media-semantics finding, not a J015
fix.

## Independent review

A separate read-only reviewer examined the diff against `693e030`. It found no
blocking issues. The should-fix findings were resolved before closeout:

- target uniqueness now mirrors Playwright's substring name matching;
- AI proposals must exist unambiguously in the discovered map;
- every fallback returns the same validated deterministic plan;
- step construction uses safe parsing and bounded select values;
- link safety also considers descendant labels, resolved identity and
  truncated names, and discovery honours its deadline during name resolution;
- the sensitive-field heuristic is shared, and select actions include their
  value in the runtime safety check;
- initial navigation is required before the first interaction, not
  necessarily as step one.

Nits fixed: stale comment, duplicated heuristic, evaluation vocabulary in a
general heuristic, and a missing runtime check for selects. The review's
remaining observations are the disclosed proxy metric and the gitignored
artifacts, both described above.

A second reviewer pass on the final tip found no blockers and three
should-fix findings, all resolved: heading targets now follow the Actor's
substring/accessible-name semantics, AI targets must be targetable on the page
where they run, and the AI prompt only advertises target strategies that
grounding can verify.

## Known limitations

- Protocol compatibility: `SCHEMA_VERSION` stays 1. Role targets with a
  non-standard role name are now rejected when the project is parsed; such a
  target could never be executed by Playwright, so no working project breaks.
- The label and URL heuristics cannot identify every destructive GET endpoint;
  discovery remains same-origin, read-only, form-free and conservative.
- Static plan validation cannot prove that a target exists or an assertion
  holds; only browser execution can.
- AI planning was exercised against a controlled local OpenAI-compatible stub,
  not a real provider. Prompt-injection resistance is structural (untrusted map
  delimited, output validated), not a guarantee about a model's behavior.
- The accessibility snapshot resolves names for the candidate set only
  (120 controls per page), and names longer than the storage cap are mapped but
  never used as targets. A duplicate beyond the candidate cap cannot be
  detected; the cap is the documented bounded-exploration trade-off.
- Native `<summary>` disclosures have no ARIA role that Playwright's role/name
  locator can target, so they are not demonstrated automatically.
- Nested-container scrolls are recorded in container coordinates. The motion
  and capture layers do not consume scroll events today, but the semantic
  ambiguity is kept for the J017 media work.
- Manual planning is file-based in the CLI and Studio's step editor; there is no
  new manual-authoring screen.
