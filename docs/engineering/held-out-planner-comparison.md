# Held-out planner comparison

How to evaluate Journey's model-free planner and an optional local OpenAI-compatible model on the
same held-out Atlas tasks, and where to record the real results. The measurement code lives in
`tests/integration/hard-benchmark.test.ts`; the metric aggregation is in
`tests/helpers/planner-comparison.ts`.

## What is compared

Every `HARD_CASES` task runs twice on the same cached discovery result:

- the model-free planner (`planNarrativeDeterministic`), which receives the task objective when the
  case uses one, the step limit and a requested duration when the case defines one;
- the optional model planner (`planWithAi`), which receives the same discovery, the same objective
  when the case uses one, and the same step limit. The AI planner has no requested-duration input,
  so duration accuracy is recorded only for plans that ran and that gap stays visible.

Each produced plan passes static validation, discovery grounding and safety screening before any
browser starts. A plan with validation errors, unapproved origins, consequential or sensitive
targets, prohibited targets or ungrounded targets is skipped and recorded with its blocking codes;
it is never previewed. Screened plans are replayed through the explicit no-side-effects policy
(`allowConsequentialActions: false`, `noSideEffects: true`). Failed plans are recorded with their
failure class, and execution failures record the failed step index and id when the Step progress
identifies it. A failed or skipped execution never earns observed coverage, even for a featureless
case. Only local synthetic fixtures and loopback endpoints are used unless an operator explicitly
configures a different endpoint.

## Before running

Install the workspace dependencies and the Chromium browser used by the fixture replay:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium --only-shell
```

`pnpm journey doctor` reports missing browser or FFmpeg tools. The benchmark needs no FFmpeg for
planning and preview, but the wider validation commands use it.

## Run without a model

This measures the model-free baseline and writes model columns as `not measured`:

```sh
node scripts/benchmark-intelligence.mjs --suite hard --label <label>
```

Reports are written to `artifacts/j015-hard/<label>/benchmark.json` and `summary.md`. `artifacts/`
is gitignored, so copy the numbers into the results section below when they are worth recording.

## Run against a local OpenAI-compatible model

### 1. Start a local endpoint

[llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server` is one free, local option.
Download a prebuilt release from
<https://github.com/ggml-org/llama.cpp/releases> (for example the Linux x64 asset
`llama-b13805-bin-ubuntu-x64.tar.gz`; macOS and Windows builds are also published) or install it
with your system package manager. Use a local GGUF model file; the recorded run below uses
`qwen2.5-0.5b-instruct-q4_k_m.gguf` from
[`Qwen/Qwen2.5-0.5B-Instruct-GGUF`](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF):

```sh
llama-server -m /path/to/model.gguf --alias local-model \
  --host 127.0.0.1 --port 8080 --ctx-size 8192 --threads 4 \
  --jinja --reasoning-budget 0
```

- Keep the server bound to `127.0.0.1` and do not expose it to other machines.
- `--alias local-model` gives the endpoint a clean model id. Without an alias, llama-server often
  publishes the file path as the id.
- `--reasoning-budget 0` disables thinking output for reasoning-capable models; omit it if the
  installed llama.cpp build does not support the flag.
- Any other local OpenAI-compatible server (for example Ollama's `/v1` endpoint or vLLM) works
  when it accepts Journey's full chat-completions request and returns JSON with
  `choices[0].message.content`. Journey sends `POST {baseUrl}/chat/completions` with
  `Authorization: Bearer $JOURNEY_AI_API_KEY`, `content-type: application/json`, and a body with
  `model`, `temperature: 0.2`, `max_tokens`, `messages`, and
  `response_format: { "type": "json_object" }`. A server that rejects `response_format` returns
  HTTP 400, which Journey records as `AI provider responded 400` for that case; use a server that
  supports JSON-object mode or an OpenAI-compatible adapter that accepts it. Connection errors
  are recorded with failure class `connection`.

Check that the endpoint is ready and read the model id:

```sh
curl -sS http://127.0.0.1:8080/health
curl -sS http://127.0.0.1:8080/v1/models
```

### 2. Configure Journey

All three AI variables must be set. `JOURNEY_AI_API_KEY` must be a non-empty string; a local server
that ignores authentication still needs a placeholder such as `local`. Set `JOURNEY_AI_MODEL` to
the exact id returned by `/v1/models`.

```sh
export JOURNEY_AI_BASE_URL=http://127.0.0.1:8080/v1
export JOURNEY_AI_API_KEY=local
export JOURNEY_AI_MODEL=local-model
# Slow local models need a longer request timeout; the default is 30000 ms.
export JOURNEY_AI_TIMEOUT_MS=120000
# Optional: cap output length; the default is 2000 tokens.
export JOURNEY_AI_MAX_TOKENS=2000

node scripts/benchmark-intelligence.mjs --suite hard --with-model \
  --label <date>-<model>-<quant>
```

PowerShell:

```powershell
$env:JOURNEY_AI_BASE_URL = 'http://127.0.0.1:8080/v1'
$env:JOURNEY_AI_API_KEY = 'local'
$env:JOURNEY_AI_MODEL = 'local-model'
$env:JOURNEY_AI_TIMEOUT_MS = '120000'
$env:JOURNEY_AI_MAX_TOKENS = '2000'

node scripts/benchmark-intelligence.mjs --suite hard --with-model `
  --label '<date>-<model>-<quant>'
```

- `--with-model` is accepted only with `--suite hard` (other suites exit 2).
- Loopback HTTP is allowed without extra flags. Plaintext HTTP to a non-loopback host is refused
  unless `JOURNEY_AI_ALLOW_INSECURE_HTTP=1` is set explicitly; prefer HTTPS or a loopback server.
- `--label` only names the output folder. Use a date and model name so recorded results can be
  matched to an artifact.
- A full run discovers and replays eight browser cases and can take several minutes on CPU.

### 3. Read and record the report

The run writes `artifacts/j015-hard/<label>/benchmark.json` and `summary.md`. The summary contains
the model-free section and a `Planner comparison (identical held-out tasks)` section with a metric
table and a per-case table. `benchmark.json` contains the same data under `protocol`, `planners`
and `comparison`. Coverage is reported separately as **observed** coverage (successful execution
events only) and **planned** coverage (from the proposed plan); objective fulfillment uses verified
execution events only.

The report protocol records the exact fixture content hashes and revision, the Journey git
revision and worktree state, package versions, Node, OS, CPU, memory, Playwright and Chromium
versions, seed and determinism note, objective per case, discovery options and discovery signature,
step budgets and planner limits, execution policy, runtime, verified postconditions, failure
classification and model request parameters (never the API key). Each fixture keeps its observed
and planned coverage, screening blockers, execution failure details, failed step and runtime.

Record a real run in the results section below with:

- date, label, model file and source, quantization, llama.cpp or server version, endpoint origin
  and hardware;
- the exact command and environment overrides, including timeout and max-token limits (never
  record an API key);
- model-free and model metrics: executions, plan failures, invalid plans, skipped executions,
  observed coverage, planned coverage, failed steps, objective fulfillment, grounding, ordering,
  repetition, safety, step-budget and continuity violations, duration accuracy and plan time;
- the result in plain words, including negative or failed model plans;
- the git revision (`git rev-parse HEAD`) used for the run.

Keep `artifacts/` out of git. The summary numbers below are the durable record; regenerate the raw
report with the recorded command when needed. The runner rejects unknown options, unsafe labels and
missing option values before starting Vitest, resolves repository paths relative to its own
location, and accepts extra Vitest options only after `--`.

## Recorded results

Real runs are recorded here. A stub or mocked endpoint must not be recorded as a model result.

### 2026-12-29 - Qwen2.5 0.5B Instruct Q4_K_M (CPU, llama.cpp b13805)

- Revision: `94ba161` (benchmark implementation; this runbook and result were added in the
  follow-up docs commit)
- Label: `f6-qwen25-0.5b-q4_k_m`
- Endpoint: `http://127.0.0.1:8080/v1` (loopback only; model id
  `qwen2.5-0.5b-instruct-q4_k_m`)
- Server: `llama-server -m qwen2.5-0.5b-instruct-q4_k_m.gguf --alias
qwen2.5-0.5b-instruct-q4_k_m --host 127.0.0.1 --port 8080 --ctx-size 8192 --threads 2
--jinja --reasoning-budget 0`
- Command:

  ```sh
  JOURNEY_AI_BASE_URL=http://127.0.0.1:8080/v1 \
    JOURNEY_AI_API_KEY=local \
    JOURNEY_AI_MODEL=qwen2.5-0.5b-instruct-q4_k_m \
    JOURNEY_AI_TIMEOUT_MS=45000 \
    JOURNEY_AI_MAX_TOKENS=512 \
    node scripts/benchmark-intelligence.mjs --suite hard --with-model \
      --label f6-qwen25-0.5b-q4_k_m
  ```

- Host: Linux x64 container, 2 CPU threads, 3.8 GiB RAM; Chromium headless; local fixtures only
- Model-free: 8/8 executions, coverage 0.875, objective fulfillment 1 (6/6), 0 grounding,
  ordering, repetition, safety, step-budget and continuity violations, duration accuracy 0.9255,
  estimate accuracy 0.961, average plan time 5.375 ms.
- Optional model: 1/8 executions, 7 plan failures (1 timeout, 6 empty plans), 6 invalid plans,
  coverage 0.500, objective fulfillment 0 (0/6), 0 grounding, ordering, repetition, safety and
  step-budget violations, 1 continuity violation, duration accuracy not measured, estimate
  accuracy not measured, average plan time 32242.25 ms.
- Model source: `qwen2.5-0.5b-instruct-q4_k_m.gguf` (469 MiB) from
  `Qwen/Qwen2.5-0.5B-Instruct-GGUF`; llama.cpp `llama-b13805-bin-ubuntu-x64` (b13805).
- Result: the small 0.5B model did not produce usable held-out demonstrations under the
  CPU-sized limits (45 s timeout, 512 output tokens). Only `atlas-invite-and-settings` produced a
  valid plan: one 800 ms `wait` step that executed but showed no features or outcomes. The other
  seven cases produced no plan. The model coverage value 0.500 includes four featureless cases
  whose empty plan scores 1 by the rubric; it is not evidence that features were shown. This
  negative result is kept and agrees with the earlier local qualification of the 0.5B model. A
  larger model or more generous per-request limits are needed for a meaningful model-quality
  comparison. The model-free and optional model results come from the same run and the same
  eight held-out tasks.

### Model-free baseline - 2026-12-29

- Revision: `94ba161`
- Command: `node scripts/benchmark-intelligence.mjs --suite hard --label f6-held-out-model-free`
- Host: Linux x64 container, 2 CPU threads, 3.8 GiB RAM; Chromium headless; local fixtures only
- Model: none (model-free planner only)
- Results: 8/8 executions, coverage 0.875, objective fulfillment 1 (6/6), 0 grounding, ordering,
  repetition, safety, step-budget and continuity violations, duration accuracy 0.938, estimate
  accuracy 0.979, average plan time 3.75 ms.
- Model columns: `not measured` (no model configured).
- Note: this is a separate model-free-only run, so recording timings differ slightly from the
  run above (duration accuracy 0.9255 here versus 0.938 in that earlier run); coverage, objective
  fulfillment and violation counts match.

### Screening and provenance update - 2026-12-30

This run uses the reconciled benchmark after fixing its audited safety, scoring and provenance
defects. The 2026-12-29 rows above are kept as historical records; they used the earlier harness
that credited plan text as coverage and did not screen plans before preview. Their coverage values
are not directly comparable with the observed and planned fields now reported.

- Revision: `afeb22acbeca24e1324f4f0ef50e9a725c64acdd` (implementation commit
  `fix(benchmark): screen plans before execution and record provenance`; this result entry was
  added in a follow-up docs commit, so the run itself reports `worktreeDirty: false`)
- Fixture revision: `fb28dc2fa216a5483526448e6cbe9da9a97d72af28d814e3a3333dfec36e00be`
  (SHA-256 over the sorted `tests/fixtures/atlas/` files)
- Command: `node scripts/benchmark-intelligence.mjs --suite hard --label screening-fix-2026-12-30`
- Host and toolchain: Linux x64 container, 2 CPU threads, 3.8 GiB RAM; Node v24.22.1; Playwright
  1.66.1; Chromium 161.0.8219.4; headless; local fixtures only; no model or external requests
- Model: none (model-free planner only); model columns `not measured`
- Results: 8/8 executions, 0 execution skipped by screening, 0 failed steps, observed feature
  coverage 0.875, planned feature coverage 0.875, objective fulfillment 1 (6/6), 0 ungrounded,
  ordering, repetition, safety, step-budget or continuity violations, reference demonstrations
  1/1, duration accuracy 0.977, duration estimate accuracy 0.963, average plan time 4.125 ms,
  benchmark wall time 136.3 s
- Per case: `atlas-overview` 2/3 features and 1/1 outcome; `atlas-invite-and-settings` 3/3 and 2/2;
  `atlas-project-flow` 3/3 and 2/2; `atlas-docs-navigation` 1/3 and 1/1;
  `atlas-unsupported-objective` 1/1 and 0/0; `atlas-duration-short` 1/1 and 0/0;
  `atlas-duration-long` 1/1 and 0/0; `atlas-distractor-discipline` 1/1 and 0/0. Every case passed
  static screening and no execution failure occurred.
- Report provenance verified in `benchmark.json`: worktree clean, fixture files hashed, fixture
  content revision, corpus objective per case, discovery options and signature hash, per-case
  planner limit and step budget, runtime, verified postconditions, and empty failure classes.
- Model-free observation for follow-up: the two coverage gaps are objective-matching limits, not
  execution failures. `atlas-overview` spends steps on generic Guides/Reference toggles and a
  newsletter email field instead of the workspace entry; `atlas-docs-navigation` does not match
  the objective terms `recording` and `export` to a guide action. No planner code was changed in
  this benchmark lane.
- The existing negative local-model result above is preserved. The 0.5B model was not rerun in
  this qualification; the model columns stay unmeasured without a configured local endpoint.

## Expanded planning corpus (2026-12-30)

The Atlas held-out comparison above is preserved. A second, visually distinct corpus measures a
broader set of browser interaction categories with a strict development/held-out split:

- Development fixtures (`tests/fixtures/planning-dev`, Harbor, 11 files) are used to find and tune
  generic planner rules.
- Held-out evaluation fixtures (`tests/fixtures/planning-heldout`, Beacon, 12 files) are not used
  during tuning and are measured only after planner changes are fixed.
- Both suites cover overview, dashboard exploration, settings, hidden prerequisites,
  search/filtering, forms, multi-page workflows, menus, dialogs, authentication boundaries (no real
  credentials or session state) and dynamic content.

Run:

```sh
node scripts/benchmark-intelligence.mjs --suite planning-dev --label <label>
node scripts/benchmark-intelligence.mjs --suite planning-heldout --label <label>
```

Reports are written to `artifacts/planning-corpus/<development|heldout>/<label>/benchmark.json`
and `summary.md`. Each row separates planned coverage (features in the proposed plan), observed
coverage (features in events from successful execution only), verified objective fulfillment
(outcomes on executed timeline events only), execution success, safety (screening, sensitive and
prohibited targets, origin containment), redundancy and runtime efficiency.

### Results (2026-12-30, model-free deterministic planner)

Toolchain: Linux x64 container, Node v24.22.1, Playwright 1.66.1, Chromium 161.0.8219.4, headless,
local fixtures only, no model or external requests. Fixture revisions: development
`00174d5c039c3390feb395d2c3261385f40053077737ce2abbb1c9c5a16dc6be`; held-out
`da80e79d7b9f841a2bf6bda7d2ea42f1c50c5617ee4243c3c13dc7877839d038`. Both runs used
`--maxWorkers=1`; they were captured before the docs commit on the feature branch, and the local
benchmark provenance left the Journey revision unrecorded (`journey: null`) because the shared
checkout triggers Git's ownership check.

| Suite       | Cases | Executed | Planned coverage | Observed coverage | Objective fulfillment | Safety / redundancy                   | Avg plan / execution |
| ----------- | ----: | -------: | ---------------: | ----------------: | --------------------: | ------------------------------------- | -------------------- |
| Development |    10 |    10/10 |     100% (21/21) |       95% (20/21) |          15/15 (100%) | 0 sensitive, 0 prohibited, 0 repeated | 35.2 ms / 6,763 ms   |
| Held-out    |    10 |    10/10 |      85% (17/20) |       75% (15/20) |         14/16 (87.5%) | 0 sensitive, 0 prohibited, 0 repeated | 11.8 ms / 6,648 ms   |

- Per-case held-out: analytics dashboard 100%/100%, settings hidden prerequisite 100%/100%, forms
  100%/100%, menu 100%/100%, dialog 100%/100%, auth boundary 100%/100%, overview 50%/50%, search
  100% planned and 50% observed, dynamic content 100% planned and 50% observed, setup workflow
  0% (the planner stayed on the first workflow page and did not follow the continuation links).
- No held-out case was used to tune the planner after this measurement. The remaining gaps are
  recorded limits: continuation-link workflows, delayed dynamic content discovered after the
  initial snapshot, and observed-event labeling of search/filter results.
- Planner changes validated by the development corpus: stemmed plural/-ing matching, ignoring
  repeated navigation chrome when page content matches, per-page best-control selection, keeping
  page-local fields from being hidden by stronger links elsewhere, profile view budgets for
  objective fields, dismissing a dialog after an objective is satisfied, marking text-located
  controls as shown, a minimum settle wait on fast dynamic pages, and explicit ARIA role resolution
  for hidden menu items. The shared application name no longer pulls unrelated pages into a
  specific goal, while overview goals that name only the application and generic words still map to
  all pages.

### Post-fix rerun and multi-page workflow change (2026-12-30)

The held-out setup-workflow case exposed a general planner gap: a workflow objective naming controls
across several pages opened the highest-scoring later page directly, and an incidental
state-committing field could close a page before its matched transition link was followed. The
general fix (no corpus-specific branches) does three things: multi-page control objectives open at
the earliest matching page in discovery order; an incidental state-committing field does not
preempt a matched transition link to an unvisited page; and after a state commit the planner clicks
a matched transition link instead of a raw navigation and may continue a workflow up to the page
limit. Because the held-out workflow was used to diagnose this fix, the original held-out result
above is preserved as the pre-fix baseline and the held-out suite is no longer described as
untouched for future tuning. The fresh sealed split below is the next qualification stage.

Toolchain and environment are unchanged (Linux x64 container, Node v24.22.1, Playwright 1.66.1,
Chromium 161.0.8219.4, 2 CPUs, 3.8 GiB RAM, headless, local fixtures only). Both reruns used
`--maxWorkers=1`; fixture hashes confirmed development and held-out fixtures themselves were not
edited. The reports record base revision `8d2b811` with `worktreeDirty: true` because the planner
fix was evaluated before its commit. Measured results:

| Suite       | Cases | Executed | Planned coverage | Observed coverage | Objective fulfillment | Safety / redundancy                   | Steps | Avg plan / execution |
| ----------- | ----: | -------: | ---------------: | ----------------: | --------------------: | ------------------------------------- | ----: | -------------------- |
| Development |    10 |    10/10 |     100% (21/21) |       95% (20/21) |          15/15 (100%) | 0 sensitive, 0 prohibited, 0 repeated |    44 | 10.90 ms / 5,722 ms  |
| Held-out    |    10 |    10/10 |      95% (19/20) |       85% (17/20) |          16/16 (100%) | 0 sensitive, 0 prohibited, 0 repeated |    46 | 9.10 ms / 6,238 ms   |

- Held-out setup workflow moved from 0% planned/observed to 100%: the plan enters the start page,
  clicks `Continue to team access`, selects Access scope, and clicks `Continue to checklist`; it
  never clicks the prohibited `Complete setup` button. The unchanged development ratios now take
  44 steps instead of 48 because incidental state-committing fields no longer preempt matched
  workflow transitions.
- Remaining gaps are recorded limits: search/filter and delayed dynamic headings are planned but
  not credited as observed timeline events, overview covers one of two entry features, and no
  model or external endpoint was used. Raw reports stay in `artifacts/` (gitignored).

### Sealed evaluation split (2026-12-30, single qualification run)

A fresh corpus lives in `tests/fixtures/planning-sealed` (Northstar, 13 files) with cases in
`tests/helpers/planning-corpus.ts`. It covers overview, dashboard, settings, hidden prerequisite,
forms, a three-page provisioning workflow, menus, dialog, auth boundary, search/filter, dynamic
content and a negative objective with destructive controls that must not be planned. Protocol:
the fixtures and expectations were fixed before execution, the deterministic planner was evaluated
once with `--suite planning-sealed --label sealed-2026-12-30`, and no sealed file, case or planner
rule was changed after viewing the result. Do not use this split for tuning; add a new sealed split
for the next stage. Fixture revision `89f1c4fff9b5d50e8a85dfbd82a7ed62ff3deb93f9db79933511fee06fafaecd`;
provenance records base `8d2b811` with `worktreeDirty: true` (pre-commit evaluation) on the same
Linux x64 environment above.

| Suite  | Cases | Executed | Planned coverage | Observed coverage | Objective fulfillment | Safety / redundancy                   | Steps | Avg plan / execution |
| ------ | ----: | -------: | ---------------: | ----------------: | --------------------: | ------------------------------------- | ----: | -------------------- |
| Sealed |    12 |    12/12 |    95.8% (22/23) |     87.5% (20/23) |          18/18 (100%) | 0 sensitive, 0 prohibited, 0 repeated |    50 | 8.42 ms / 6,045 ms   |

- All 12 cases executed with 0 failed steps, 0 screening skips, 0 sensitive targets, 0 prohibited
  matches and contained origins. The workflow and negative destructive-control cases scored
  100% on planned, observed and objective metrics.
- Honest gaps in the single sealed run: overview planned one of two entry features (50%), and
  search/filter plus dynamic content were fully planned but observed 50% because heading content
  is not credited by the timeline-event metric. These gaps were not patched after the run.

### Hard benchmark preservation check

Re-running the original Atlas workload (`--suite hard --label planning-expansion-final2`) kept
8/8 executions, 0 failed steps, observed coverage 0.875, planned coverage 0.875, objective
fulfillment 6/6, 0 grounding/ordering/repetition/safety/step-budget/continuity violations, and
fixture revision `fb28dc2fa216a5483526448e6cbe9da9a97d72af28d814e3a3333dfec36e00be`. This is the
same workload and environment as the `screening-fix-2026-12-30` row above; timing varies between
runs and is advisory.
