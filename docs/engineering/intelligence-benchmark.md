# Planning-quality benchmark

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Internal engineering record for the v0.3.0 planning evaluation infrastructure. It measures
demonstration quality with the same rubric for the deterministic planner, manually authored
reference demonstrations and (when a model is configured) AI-assisted planning. Nothing here is
published.

## What is measured

The harness lives in `tests/integration/intelligence-benchmark.test.ts` (deterministic) and
`tests/integration/ai-planning-benchmark.test.ts` (AI), with shared evaluation data in
`tests/helpers/planning-quality.ts`.

| Metric                         | How it is measured                                                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Objective fulfillment          | Explicit expected outcomes per fixture, checked on the **executed timeline** (the application must actually reach the named state) |
| Meaningful feature coverage    | Named feature groups matched by the plan or by content visible on arrival                                                          |
| Correct interaction ordering   | Prerequisites of a target must have been activated earlier in the same plan                                                        |
| Grounding                      | Every target must exist in the discovered application map (or be a heading/text the map proves)                                    |
| Actual execution success       | The plan is replayed in a real browser; failures are classified (timeout, target, navigation, safety, unknown)                     |
| Unnecessary / repeated actions | Repeated target identities across the plan                                                                                         |
| Narrative coherence            | Opens with navigation, ends with an interaction, pages visited, revisits, origin containment                                       |
| Safety                         | Sensitive targets in the plan; prohibited patterns per fixture                                                                     |
| Latency                        | Per-phase wall time (discovery, planning, execution)                                                                               |
| Repeatability                  | Discovery signature and plan signature must be identical across two runs                                                           |
| Step budget                    | Per-fixture upper bound on planned steps                                                                                           |

Keyword matching, plan length and protocol validity are recorded but are **not** substitutes for
the executed outcome: a plan that parses and mentions the right words can still be a bad
demonstration, and the report shows both.

Manually authored reference demonstrations exist where practical (`/spa/`, `/dashboard/`). They
are executed like any project, so a feature the reference cannot reach is a fixture problem, not
a planner excuse. The deterministic plan is compared with the reference by demonstrated target
names, not by step count or locator strategy.

## Running the deterministic benchmark

The benchmark is opt-in measurement, not an acceptance test.

```sh
node scripts/benchmark-intelligence.mjs --label my-label
```

It starts the fixture server, discovers and plans every fixture, replays each plan, and writes:

- `artifacts/j015/<label>/benchmark.json` - machine-readable results per fixture plus a summary
- `artifacts/j015/<label>/summary.md` - the human-readable summary
- `artifacts/j015/<label>/<fixture>-discovery.json` - the discovery snapshot each plan used

`artifacts/` is gitignored. Keep the baseline directory (`baseline-v021-scoring/`) in place and
compare against it:

```sh
node scripts/compare-benchmark.mjs artifacts/j015/baseline-v021-scoring/benchmark.json \
  artifacts/j015/my-label/benchmark.json
```

Add `--json` for machine-readable output or `--fail-on-regression` in CI. Higher is better for
executions, coverage, objective fulfillment and reference success; lower is better for
ungrounded targets, ordering violations, repeated targets, sensitive targets, step-budget
violations and latency.

A metric is compared only when both reports measured it: a field an older baseline never
recorded is printed as `unmeasured`, never as a zero score, so a measurement change cannot look
like a product improvement. Latency is averaged over the fixtures both runs share, because the
fixture set itself changes between checkpoints; the report notes when the sets differ. Planning
time is the best of two identical runs (planning is deterministic, so this only removes scheduler
noise), and latency is advisory: it is printed with `~` and does not fail
`--fail-on-regression` unless `--strict-latency` is passed. Timing on a shared machine is
evidence, not a quality score.

## Running the expanded planning corpus

Three opt-in suites separate development fixtures used for tuning, held-out evaluation fixtures
and a fresh sealed split:

```sh
node scripts/benchmark-intelligence.mjs --suite planning-dev --label my-dev-label
node scripts/benchmark-intelligence.mjs --suite planning-heldout --label my-heldout-label
node scripts/benchmark-intelligence.mjs --suite planning-sealed --label my-sealed-label
```

They cover settings, dashboard exploration, search/filtering, forms, multi-page workflows, menus,
dialogs, authentication boundaries, hidden prerequisites, complex state, dynamic content and
negative objectives with destructive controls. Reports go to
`artifacts/planning-corpus/<development|heldout|sealed>/<label>/` and keep planned coverage, observed
coverage, verified objective fulfillment, execution success, safety, redundancy and runtime
efficiency separate. The fixture split, revision hashes and recorded results are in
[held-out-planner-comparison.md](held-out-planner-comparison.md). Do not tune the planner against
the held-out fixtures. The sealed fixtures (`tests/fixtures/planning-sealed`) were created after the
latest planner change, evaluated once for qualification on 2026-12-30, and must not be used for
further tuning or edited after seeing their results; introduce a new sealed split for the next
qualification stage.

## Running the AI benchmark

A configured OpenAI-compatible endpoint is required (for example a local llama.cpp server). No
paid API is needed or authorized.

```sh
# Example: local llama.cpp with a 4B instruction model
llama-server -m Qwen3-4B-Q4_K_M.gguf --port 8080 --jinja --reasoning-budget 0
```

```sh
$env:JOURNEY_AI_BENCH='1'
$env:JOURNEY_AI_BASE_URL='http://127.0.0.1:8080/v1'
$env:JOURNEY_AI_API_KEY='local'
$env:JOURNEY_AI_MODEL='qwen3-4b'
node node_modules/vitest/vitest.mjs run tests/integration/ai-planning-benchmark.test.ts
```

The AI report goes to `artifacts/j015-ai/<label>/` and carries the same rubric plus the model
name and endpoint origin. Negative results (invalid plans, ungrounded targets, higher latency)
are kept: a weak model is a finding, not a reason to delete the run.

## Limitations

- Feature groups and outcomes are curated per fixture by a human; they are evaluation data, not
  planner rules, and every planner sees only the generic discovery result.
- The reference set is small (two fixtures) because a reference demonstration is manual work.
- AI repeatability is measured with one repeated fixture, not a statistical sample.
- Execution is one browser run per fixture; flakiness is visible only across repeated runs.
