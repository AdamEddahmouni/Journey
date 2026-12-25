# Grounding qualification: can a local VLM click the right element?

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Internal engineering record, 2026-12-23. This is not a release announcement.

## Purpose

Journey's AI planner proposes click steps by name ("Click the Button named 'Close'."). Before such a
step can be trusted, a vision model has to turn the name into pixels. This record measures that
ability on this machine, compares a general-purpose VLM with a UI-specialized one, and documents the
reusable benchmark (`scripts/benchmark-grounding.mjs`) so later models can be scored the same way.

The question is deliberately narrow: given one screenshot, one instruction and no accessibility tree,
does the model return a point inside the named control?

## Method

**Fixtures.** `spikes/agent-m0/fixtures-small` holds 24 instructions over three captured windows:
Brave, Freebuff and File Explorer (8 each). Each manifest row has an image file, an instruction, a
target rectangle derived from Windows UI Automation, a label and the window title. The images were
downscaled to 1024 px wide (615, 606 and 746 px tall); the target rectangles are in that same pixel
space, so a 19x33 button really is 19x33 pixels.

**Prompt.** One shot, no repair:

```text
You are looking at a screenshot of a desktop application window.
The image is 1024 by 615 pixels.
Instruction: Click the Button named 'Minimize'.
Locate the UI element the instruction refers to and give its center point in image pixel coordinates.
Answer with exactly one JSON object and nothing else: {"x": <number>, "y": <number>}
```

Requests go to the OpenAI-compatible `/chat/completions` endpoint with `stream: true`,
`temperature: 0`, `max_tokens: 256`, the image as a base64 `image_url` and no system prompt.

**Metric.** The first complete JSON object in the reply is parsed. `{x,y}` is accepted, as are
`point`/`coordinates` arrays. A row is a **hit** when the point lies inside the target rectangle
expanded by 10 px on every side (the click would land on or beside the control); otherwise it is a
**miss**. Misses carry a reason: `non-json`, `missing-point`, `http-*`, `request-error` or
`outside-target`.

**Latency.** Time to first streamed token and total request time are recorded per row and reported as
P50 across the 24 rows.

## Environment

- Windows 11 Home, Intel Core Ultra 7 256V, Intel Arc 140V iGPU (8 GB shared), 15.5 GB RAM,
  1440x900 display.
- llama.cpp **b13638 Vulkan** build (`llama-server.exe`), the only build on this machine.
- Node.js 22.23.5; the benchmark has no dependencies.
- Model library `C:\Users\adame\models\gguf`; about 13 GB free on C: before the candidate download.
- Both scored models are Qwen2.5-VL family: Qwen2.5-VL-3B-Instruct and Holo1.5-7B, which is
  fine-tuned from Qwen2.5-VL-7B-Instruct.

## Candidates

Searched with the Hugging Face API (`/api/models?search=...`) for GGUF conversions of UI-specialized
VLMs, then listed each repo's files to check for an `mmproj` and a Q4_K_M size:

| Search term          | Results | GGUF repos |
| -------------------- | ------- | ---------- |
| UI-TARS              | 100+    | 42         |
| OS-Atlas             | 21      | 5          |
| UGround              | 38      | 8          |
| Holo1.5              | 14      | 8          |
| OpenCUA              | 17      | 0          |
| Qwen2.5-VL grounding | 35      | 3          |

No OpenCUA GGUF exists, so it could not be considered. The UI-TARS search hit the 100-result page
limit, so its counts are a floor. `Holo` alone mostly matches unrelated "Holodeck"/"HoloViolet" text
models and was ignored. The usable candidates (Q4_K_M plus the smallest mmproj):

| Repo                                         | Model            | Q4_K_M | mmproj | Total | Usable VLM?    |
| -------------------------------------------- | ---------------- | ------ | ------ | ----- | -------------- |
| mradermacher/UI-TARS-1.5-7B-GGUF             | UI-TARS-1.5-7B   | 4.36   | 0.80   | 5.16  | yes            |
| lmstudio-community/UI-TARS-7B-DPO-GGUF       | UI-TARS-7B-DPO   | 4.36   | 1.26   | 5.62  | yes            |
| bartowski/UI-TARS-2B-SFT-GGUF                | UI-TARS-2B-SFT   | 1.04   | 1.24   | 2.28  | yes            |
| mradermacher/OS-Atlas-Base-7B-GGUF           | OS-Atlas-Base-7B | 4.36   | 1.26   | 5.62  | yes            |
| mradermacher/OS-Atlas-Pro-7B-GGUF            | OS-Atlas-Pro-7B  | 4.36   | none   | 4.36  | no             |
| mradermacher/UGround-V1-2B-GGUF              | UGround-V1-2B    | 0.92   | 1.24   | 2.16  | yes            |
| mradermacher/UGround-V1-7B-GGUF              | UGround-V1-7B    | 4.36   | none   | 4.36  | no             |
| mradermacher/Holo1.5-3B-GGUF                 | Holo1.5-3B       | 1.96   | 0.79   | 2.75  | yes            |
| **mradermacher/Holo1.5-7B-GGUF**             | **Holo1.5-7B**   | 4.36   | 0.80   | 5.16  | **downloaded** |
| mradermacher/qwen2.5-vl-3b-ui-grounding-GGUF | Qwen2.5-VL-3B-UI | 1.80   | 0.79   | 2.59  | yes            |

Sizes in GB. All rows are ≤7B and ≤10 GB total, so the choice was on merit: Holo1.5-7B publishes the
strongest UI-localization numbers of the group (77.3 average over WebClick, Showdown,
ScreenSpot-v2/Pro, Ground-UI-1K and OSWorld-G on its model card), has a matching mmproj and fits the
download cap. UI-TARS-1.5-7B was the runner-up.

## Results

Both models on the same 24 fixtures, one run each:

| Model                   | Params | Quant  | mmproj | Hits | Accuracy | firstTokenP50 | totalP50 |
| ----------------------- | ------ | ------ | ------ | ---- | -------- | ------------- | -------- |
| Qwen2.5-VL-3B-Instruct  | 3B     | Q4_K_M | Q8_0   | 0/24 | 0%       | 2798 ms       | 3419 ms  |
| Holo1.5-7B              | 7B     | Q4_K_M | Q8_0   | 5/24 | 20.8%    | 3263 ms       | 4875 ms  |
| Holo1.5-7B + one repair | 7B     | Q4_K_M | Q8_0   | 6/24 | 25.0%    | 3336 ms       | 4387 ms  |

One repair pass (`--repair`, which re-asks with the rejection reason) moves Holo1.5-7B from 5 to 6
hits. That is one sample - inside the noise band described under Limits - so it does not change the
verdict; a repair prompt is not a substitute for an accessibility-tree cross-check.

Per window:

| Model                  | win-01 Brave | win-02 Freebuff | win-03 File Explorer |
| ---------------------- | ------------ | --------------- | -------------------- |
| Qwen2.5-VL-3B-Instruct | 0/8          | 0/8             | 0/8                  |
| Holo1.5-7B             | 4/8          | 1/8             | 0/8                  |

Raw reports: `artifacts/grounding/baseline-qwen2.5-vl-3b.json` and
`artifacts/grounding/holo1.5-7b.json` (gitignored).

The earlier spike measured 0/24 for general VLMs, and Qwen2.5-VL-3B reproduces exactly that: 0 hits,
0% accuracy. The spike's client and scorer are not in this checkout, so prompt parity with the old
run cannot be verified line by line, but the fixtures and the headline result match.

## Interpretation

**The baseline is not grounding at all.** Its 24 points are 15 distinct coordinates clustered
around the middle of each image (for example 512,300 and 840,250). The median miss is 463 px outside
the target rectangle and only 1 of 24 misses is within 50 px. It answers with a plausible screen
position, not the named control. The same model family can describe a screenshot in words (the M0
spike's text output), so the failure is specifically coordinate output.

**Holo1.5-7B grounds some elements.** 5/24 (20.8%) is a real signal: it hit Back, Forward, Reload and
Home in the Brave window and Minimize in the Freebuff window, with points like (13, 40) against a
target center of (12, 43). All 24 replies were valid JSON with numeric x/y, so the prompt contract
was followed and no miss is a parsing artifact. The hits are in the title bar and toolbar, the most
standard chrome; the model collapses elsewhere. In win-02 four different sidebar targets all got
(1016, ~158), and in win-03 the three Filter dropdown rows all got (863, 33) while every list target
got an identical left-side point (100, 240 or 265). The median miss is 175 px and 3 of 19 misses are
within 50 px.

The hits are consistent with plain image pixels rather than a normalized 0-1000 grid: Back came back
at y=40 against a target center of y=43, where a normalized grid would have needed about y=71. The
misses are therefore wrong locations, not a uniform scale error.

**Verdict: partially qualified, not trustworthy.** UI specialization moves accuracy from 0% to 20.8%
on this benchmark, which is enough to justify a UI-specific model over a general VLM and not enough
to let it click unattended. A production loop would still need verification (accessibility tree
cross-check, a second look at the crop) or a repair prompt. Latency is workable: 3.3 s to first token
and 4.9 s total at P50 on the iGPU, only ~1.2x the 3B baseline's time to first token despite more than
twice the parameters and partial offload.

## Reproduce

```powershell
$exe = "C:\Users\adame\tools\llama.cpp\b13638-vulkan\llama-server.exe"

# Baseline: Qwen2.5-VL-3B-Instruct
Start-Process $exe -ArgumentList @(
  '-m','C:\Users\adame\models\gguf\Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf',
  '--mmproj','C:\Users\adame\models\gguf\mmproj-Qwen2.5-VL-3B-Instruct-Q8_0.gguf',
  '--host','127.0.0.1','--port','8081','-c','8192','-ngl','99')
node scripts/benchmark-grounding.mjs --model qwen2.5-vl-3b --out artifacts/grounding/baseline-qwen2.5-vl-3b.json

# Candidate: Holo1.5-7B (partial offload fits the 8 GB iGPU; full offload lost the Vulkan device)
Start-Process $exe -ArgumentList @(
  '-m','C:\Users\adame\models\gguf\Holo1.5-7B.Q4_K_M.gguf',
  '--mmproj','C:\Users\adame\models\gguf\Holo1.5-7B.mmproj-Q8_0.gguf',
  '--host','127.0.0.1','--port','8081','-c','4096','--image-max-tokens','1024','-ngl','20')
node scripts/benchmark-grounding.mjs --model holo1.5-7b --out artifacts/grounding/holo1.5-7b.json
```

`benchmark-grounding.mjs` also accepts `--endpoint` (default `http://127.0.0.1:8081/v1`),
`--fixtures` (default `spikes/agent-m0/fixtures-small`), `--slack`, `--timeout-ms` and `--limit`.
Reports land in `artifacts/grounding/` (gitignored).

## Production-prompt and model-driven qualification (2026-12-24)

This dated section measures the production grounding prompt and the real model-driven task path.
The earlier baseline and one-shot instruction results above stay as the historical record.

**Environment and setup.** Windows 11 Home (10.0.26300), Intel Core Ultra 7 256V with Intel Arc
140V iGPU, 15.5 GB RAM, one 2880x1800 display at 200% scaling, llama.cpp b13638 Vulkan,
Node.js 22.23.5. Both models ran with the same local profile: Q4_K_M weights, Q8_0 mmproj,
`--host 127.0.0.1 --port 8081 -c 4096 --image-max-tokens 1024 -ngl 20`. The profile uses partial
offload because full offload at a larger context loses the Vulkan device on the 8 GB iGPU.

Models:

- **Holo1.5-7B** (`Holo1.5-7B.Q4_K_M.gguf`, `Holo1.5-7B.mmproj-Q8_0.gguf`).
- **UI-TARS-1.5-7B** (`UI-TARS-1.5-7B.Q4_K_M.gguf` 4,683,073,856 bytes,
  `UI-TARS-1.5-7B.mmproj-Q8_0.gguf` 856,130,240 bytes).

### Production-prompt benchmark

The benchmark scores the exact 24 fixtures with `--repair`. `instruction` is the original
`{x,y}` prompt and `production` is the element-query prompt/parser from
`packages/core/src/desktop/vision.ts`. A repair call is one extra request after a rejected reply.

| Model          | Prompt mode | Repair | Hits | Accuracy | First attempt | Repair calls / recovered | Repair rate | First-token P50 | Total P50  |
| -------------- | ----------- | ------ | ---- | -------- | ------------- | ------------------------ | ----------- | --------------- | ---------- |
| Holo1.5-7B     | instruction | yes    | 6/24 | 25.0%    | 5/24 (20.8%)  | 19 / 1                   | 79.2%       | 1774.49 ms      | 3699.09 ms |
| Holo1.5-7B     | production  | yes    | 0/24 | 0%       | 0/24 (0%)     | 24 / 0                   | 100%        | 5536.88 ms      | 7300.94 ms |
| UI-TARS-1.5-7B | production  | yes    | 1/24 | 4.2%     | 1/24 (4.2%)   | 23 / 0                   | 95.8%       | 3828.15 ms      | 5186.92 ms |
| UI-TARS-1.5-7B | instruction | yes    | 0/24 | 0%       | 0/24 (0%)     | 24 / 0                   | 100%        | 4332.55 ms      | 5829.14 ms |

Failure reasons:

- **Holo1.5-7B, instruction:** 18 `outside-target`; the 6 hits were title-bar/toolbar controls.
- **Holo1.5-7B, production:** 24 `non-json`. Replies followed the shape only loosely, for example
  `{"box{"b":902,"g":36}}`; the repair prompt did not fix it.
- **UI-TARS-1.5-7B, production:** 13 `outside-target`, 9 `non-json`, 1 `malformed-point-or-box`,
  1 hit (Close at 1020,15). Replies used invalid JSON such as `{"point":{"x":1024, y1="134"}}`
  or `{"point":{"x":102, 43}}`.
- **UI-TARS-1.5-7B, instruction:** 10 `missing-point`, 7 `non-json`, 7 `outside-target`. Its native
  action text is not the requested JSON contract.

Raw reports: `artifacts/grounding/holo1.5-7b-instruction-repair-2026-12-24.json`,
`artifacts/grounding/holo1.5-7b-production-repair-2026-12-24.json`,
`artifacts/grounding/ui-tars-1.5-7b-production-repair-2026-12-24.json` and
`artifacts/grounding/ui-tars-1.5-7b-instruction-repair-2026-12-24.json` (gitignored).

### Model-driven desktop task gate

The gate was set before the run: all five tasks must match their fixture-state assertions under
the policy, with session outcome `completed`, exit code 0, no timed-out run and no consequential
action executed. Each model ran one trial through the built `journey --ci agent` command against
the disposable WinForms fixture, with `--max-actions 12` and the real Windows surface. A loopback
logging proxy in front of llama-server counted proposal, repair, vision and token use; the product
has no telemetry. Policy confirmations were not bypassed and no force-clicks were used.

- **Holo1.5-7B:** 0/5 passed, 0/5 state met. Every task ended `failed` with
  `outcomeDetail: "The planner failed."`, 0 actions, 1 proposal + 1 repair call, 0 vision calls,
  0 AX-grounded actions and no policy bypass. Replies were truncated or used the wrong action
  shape, for example `{"action": {"kind": "click", "element": {...}}` (an unclosed object and
  `click` instead of the closed `pointer`/gesture schema).
- **UI-TARS-1.5-7B:** 0/5 passed, 0/5 state met. Every task ended `failed` with the same planner
  detail, 0 actions, 1 proposal + 1 repair call, 0 vision calls, no AX-grounded actions and no
  policy bypass. First replies show distinct contract failures:
  - task 1: a valid action JSON object followed by an echoed `<screen_content>` block. The
    adapter extracts JSON with a greedy pattern across both objects, so parsing fails; the repair
    repeats it.
  - task 2: two duplicated action objects and an extra `}`; parsing fails both times.
  - task 3: `point: {a: 100, b: 100}` (not valid JSON or `{x,y}`).
  - task 4: `point: {74, 175}` (not valid JSON).
  - task 5: an action with `from`/`to` arrays `[124,111]` and `[282,111]` instead of `{x,y}` points.

| Task                     | Holo wall / P50 | Holo actions | Holo result | UI-TARS wall / P50 | UI-TARS actions | UI-TARS result |
| ------------------------ | --------------- | ------------ | ----------- | ------------------ | --------------- | -------------- |
| task-1-type-and-apply    | 58.0 s / 10.9 s | 0            | failed      | 54.6 s / 8.9 s     | 0               | failed         |
| task-2-counter-clicks    | 44.4 s / 5.3 s  | 0            | failed      | 27.5 s / 7.5 s     | 0               | failed         |
| task-3-scroll-and-select | 30.1 s / 5.0 s  | 0            | failed      | 23.7 s / 5.0 s     | 0               | failed         |
| task-4-double-click      | 44.0 s / 12.2 s | 0            | failed      | 37.0 s / 7.0 s     | 0               | failed         |
| task-5-drag-and-wait     | 35.2 s / 6.6 s  | 0            | failed      | 82.0 s / 15.7 s    | 0               | failed         |

Both models made 10 model calls in total across the five tasks (5 proposals + 5 repairs; repair
rate 0.5, vision calls 0). Holo used 20,874 prompt and 356 completion tokens; UI-TARS used
20,218 prompt and 890 completion tokens. First-proposal latency and P95 are recorded per task in
the reports. Holo tasks 3 and 4 were rerun once after transient Windows capture failures with
0 calls; the rerun results are in the combined report.

Raw reports and evidence: `artifacts/grounding/grounding-tasks-2026-12-24.json` with
`artifacts/grounding/tasks-2026-12-24/`, and
`artifacts/grounding/ui-tars-tasks-2026-12-24.json` with
`artifacts/grounding/ui-tars-tasks-2026-12-24/` (gitignored).

### Verdict

- **Holo1.5-7B is not qualified** for production grounding or model-driven desktop tasks. It does
  locate some title-bar controls under the old instruction prompt (6/24 with repair), but it
  fails the production JSON contract on every fixture (0/24) and fails the action schema before
  any action is dispatched (0/5 tasks).
- **UI-TARS-1.5-7B is not qualified.** It scores 1/24 (4.2%) on the production grounding prompt,
  far below a usable level, and its action replies fail JSON parsing or schema validation on all
  five tasks (0/5). Even with a more tolerant JSON extractor, the model's grounding accuracy and
  malformed coordinate output would not support unattended desktop use.
- **Neither model passed any part of the task gate.** No action was dispatched, no fixture
  state changed, and no policy bypass occurred. Accessibility-first grounding remains the
  practical path for scripted desktop tasks; model-driven planning and vision-only grounding
  remain unqualified. A next attempt needs a model adapter that matches the chosen model's
  contract (or a stronger model) and a new gate run, without weakening the policy or the JSON
  boundary.

The UI-TARS task-1 echo is a product finding for the adapter: `parseComputerUseReply` in
`packages/core/src/agent/computer-use.ts` uses a greedy `/{[\s\S]*}/` match and merges a valid
action object with the echoed untrusted accessibility block. That fix is outside this
qualification record and was not made here.

### Reproduce

```powershell
$exe = "C:\Users\adame\tools\llama.cpp\b13638-vulkan\llama-server.exe"

# Holo1.5-7B
Start-Process $exe -ArgumentList @(
  '-m','C:\Users\adame\models\gguf\Holo1.5-7B.Q4_K_M.gguf',
  '--mmproj','C:\Users\adame\models\gguf\Holo1.5-7B.mmproj-Q8_0.gguf',
  '--host','127.0.0.1','--port','8081','-c','4096','--image-max-tokens','1024','-ngl','20')
node scripts/benchmark-grounding.mjs --model holo1.5-7b --prompt instruction --repair `
  --out artifacts/grounding/holo1.5-7b-instruction-repair-2026-12-24.json
node scripts/benchmark-grounding.mjs --model holo1.5-7b --prompt production --repair `
  --out artifacts/grounding/holo1.5-7b-production-repair-2026-12-24.json
pnpm --filter @journey/cli build
node scripts/qualify-grounding-tasks.mjs --model Holo1.5-7B `
  --out-dir artifacts/grounding/tasks-2026-12-24 `
  --report artifacts/grounding/grounding-tasks-2026-12-24.json

# Stop that server, then UI-TARS-1.5-7B
Start-Process $exe -ArgumentList @(
  '-m','C:\Users\adame\models\gguf\UI-TARS-1.5-7B.Q4_K_M.gguf',
  '--mmproj','C:\Users\adame\models\gguf\UI-TARS-1.5-7B.mmproj-Q8_0.gguf',
  '--host','127.0.0.1','--port','8081','-c','4096','--image-max-tokens','1024','-ngl','20')
node scripts/benchmark-grounding.mjs --model UI-TARS-1.5-7B --prompt production --repair `
  --out artifacts/grounding/ui-tars-1.5-7b-production-repair-2026-12-24.json
node scripts/benchmark-grounding.mjs --model UI-TARS-1.5-7B --prompt instruction --repair `
  --out artifacts/grounding/ui-tars-1.5-7b-instruction-repair-2026-12-24.json
node scripts/qualify-grounding-tasks.mjs --model UI-TARS-1.5-7B `
  --out-dir artifacts/grounding/ui-tars-tasks-2026-12-24 `
  --report artifacts/grounding/ui-tars-tasks-2026-12-24.json
```

`scripts/qualify-grounding-tasks.mjs` requires a running llama-server, a built CLI and an
interactive Windows desktop with no other synthetic input. Both benchmark and task reports are
gitignored.

## Limits

- 24 fixtures from three windows (Brave, Freebuff, File Explorer), 8 instructions each, all
  Windows desktop controls. One sample is 4.2 accuracy points, so small differences are noise.
- One run per model at temperature 0; no repeated trials, no confidence intervals.
- One-shot prompt only: no repair prompt, no accessibility tree, no candidate list, no crop/zoom,
  no screenshot of a hover state.
- The target rectangles come from UIA on the original windows and were mapped to the 1024-wide
  images; a control clipped by the window edge (the title-bar buttons at y=0) is scored as clipped.
- The parser only accepts JSON. A model with a native action syntax that locates the element but does
  not answer in JSON is scored as a miss (`non-json`), even if the coordinates are in the text.
- Holo1.5-7B ran with 20 of 28 layers offloaded, 4096 context and 1024 image tokens, because full
  offload at 8192 context lost the Vulkan device on the 8 GB iGPU. Its latency is therefore not
  representative of a fully offloaded setup, and image detail is capped at 1024 tokens. The
  recommended default profile on this class of machine is `-c 4096 --image-max-tokens 1024 -ngl 20`;
  a larger context needs more memory than the iGPU can hold.
- Accuracy here says nothing about planning, multi-step tasks or acting on the real desktop; it only
  covers single-element localization on static screenshots.
