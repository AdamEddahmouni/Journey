# Local AI planning qualification (U03)

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Internal engineering record, 2026-12-16. This documents which free local models
can drive Journey's optional AI planner, on which hardware, with what evidence.
It is not a release announcement.

## Summary

| Model                 | Quant  | Backend         | Outcome                                                                                                                                                     |
| --------------------- | ------ | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Qwen2.5 0.5B Instruct | Q4_K_M | CPU (llama.cpp) | **Unqualified.** Schema-invalid steps twice (initial + repair), fell back to deterministic planning.                                                        |
| Qwen2.5 1.5B Instruct | Q4_K_M | CPU (llama.cpp) | **Unqualified.** Exceeded the 30 s request timeout; a direct replay took 66.3 s for 2000 tokens and returned an invalid schema.                             |
| Qwen2.5 7B Instruct   | Q4_K_M | Vulkan (iGPU)   | **Qualified for the landing fixture** with the improved prompt: 6/6 objectives produced a valid plan, 0 fallbacks, and one complete recording was exported. |

The 0.5B and 1.5B results were recorded in the R32 campaign and are preserved in
`artifacts/ai-plan*.json`, `artifacts/ai-requests*.log` and the readiness register
(R32-F05). They were not retried here.

## Environment (this machine)

- Windows 11 x64, 16 GB RAM.
- **Intel Arc 140V iGPU (8 GB shared), driver 32.0.101.8626** - not an NVIDIA GPU.
  CUDA is therefore not applicable in this environment; Vulkan is the usable
  acceleration path. The RTX 2070 SUPER mentioned in campaign plans is not
  present on this machine.
- llama.cpp b13392 Vulkan x64 build (official Windows release, extracted to the
  temp directory), and b13368 CPU build for the baseline.
- Node.js 22.23.5, pnpm 11.9.0.

## Inference measurements

`llama-bench`, Qwen2.5 1.5B Q4_K_M, 3 repetitions:

| Backend                      | pp512 (t/s) | tg128 (t/s) |
| ---------------------------- | ----------- | ----------- |
| CPU (`-ngl 0`)               | 1995 ± 56   | 33.3 ± 4.1  |
| Vulkan (`-ngl 99`, Arc 140V) | 2568 ± 39   | 71.8 ± 0.7  |

Vulkan on the iGPU is about +29% on prompt processing and +116% on generation.

## Structured output

llama-server supports JSON-Schema-constrained generation through the
OpenAI-compatible `response_format: {"type":"json_schema", ...}`. A probe
(`artifacts/u03/structured-probe.mjs`) with the 1.5B model returned schema-valid
JSON for a two-step plan. Journey currently sends `{"type":"json_object"}` only;
switching to a schema when the provider supports it is a possible follow-up, with
a fallback for providers that reject it.

## The prompt fix that made the 7B model work

With the original prompt, the 7B model returned steps in shorthand form
(`{"navigate": "http://..."}`, `{"click": {"role": "button", "name": "Start free"}}`).
The protocol expects a discriminated union on `action`, so every step failed with
"Invalid discriminator value", and the repair request repeated the same
ambiguity. The prompt now lists each action as an explicit JSON shape and
includes one complete valid answer. Nothing else changed: the same validation,
grounding and repair path runs afterwards.

## Benchmark (Qwen2.5 7B, Vulkan, improved prompt)

Six objectives against the landing fixture (`http://127.0.0.1:4173/landing/`),
each planned once with `--planner ai` and once with `--planner automatic`:

| Metric                        | AI          | Deterministic |
| ----------------------------- | ----------- | ------------- |
| Objectives                    | 6           | 6             |
| Valid plans (no fallback)     | 6           | 6             |
| Repairs requested             | 2           | -             |
| Repairs that still had issues | 1           | -             |
| Median wall time              | 24.7 s      | 8.7 s         |
| Step counts                   | 3,3,4,4,9,4 | 3,3,5,7,7,7   |

The AI median includes discovery (about 8 s), so the model call itself is
roughly 16 s. That leaves little headroom under the hard-coded 30 s request
timeout, which is why a configurable timeout is a justified follow-up.

## First complete AI-driven recording

Objective "show the signup form and the pricing link":

1. Plan (accepted, no repair): navigate `/landing/`, click link "Pricing",
   assert heading "Simple pricing" is visible.
2. Record: exit 0 in 22.1 s.
   Video: `artifacts/u03/runs/2026-12-16T23-51-55-755-product-demonstration/demo.mp4`.

## Reproduce

```powershell
# Servers are started by the harness; nothing needs to run beforehand.
node artifacts/u03/ai-qualify.mjs --model <qwen2.5-7b-q4_k_m.gguf> --label qwen25-7b
node artifacts/u03/ai-benchmark.mjs --model <qwen2.5-7b-q4_k_m.gguf>

# Raw request/response capture through the logging proxy:
node artifacts/u03/ai-proxy.mjs artifacts/u03/ai-exchange.log 8081
node artifacts/u03/ai-qualify.mjs --model <gguf> --ai-port 8081
```

## Limits and open work

- One model, one fixture application, six objectives, one recorded plan.
- No multi-page objective was forced; the longest plan (9 steps) was not
  executed.
- Ambiguous-control, invalid-target and consequential-action rejection are
  covered by the AI unit tests (`packages/core/src/director/ai.test.ts`), not by
  this benchmark.
- The 30 s timeout and 2000-token cap were hard-coded; both are now configurable
  (`JOURNEY_AI_TIMEOUT_MS`, `JOURNEY_AI_MAX_TOKENS`) with the old values as defaults,
  because a TodoMVC run aborted at 30 s and completed in 22 s with a 120 s timeout.
- Qwen2.5 7B has not been tried against a second application or with JSON-schema
  constrained output through Journey itself.
