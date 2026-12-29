# AI providers and API keys

Journey's optional AI planner and experimental desktop agent can use a local model server or a
cloud model provider. AI is opt-in: without a configured provider, planning is deterministic and
needs no model or key. A model only proposes steps or actions; Journey validates them and the
Actor executes them.

This page lists supported providers, the environment variables each one reads and the data each
request sends. The decision record is [ADR 0012](../decisions/0012-cloud-ai-providers.md).

## Configure a provider

Set a provider only when you want Journey to contact it:

```sh
# OpenAI-compatible local server (legacy variables, unchanged)
export JOURNEY_AI_BASE_URL=http://127.0.0.1:8080/v1
export JOURNEY_AI_API_KEY=local
export JOURNEY_AI_MODEL=local-model

# Named cloud provider: standard key variable plus model
export JOURNEY_AI_PROVIDER=openai
export OPENAI_API_KEY=...
export JOURNEY_AI_MODEL=gpt-6.3-astra
```

PowerShell:

```powershell
$env:JOURNEY_AI_PROVIDER = 'openai'
$env:OPENAI_API_KEY = '...'
$env:JOURNEY_AI_MODEL = 'gpt-6.3-astra'
```

Rules that apply to every provider:

- **Explicit selection:** `JOURNEY_AI_PROVIDER` selects a named provider. A cloud key in your
  environment never selects or enables a remote provider by itself.
- **Existing behavior:** without `JOURNEY_AI_PROVIDER`, all three of `JOURNEY_AI_BASE_URL`,
  `JOURNEY_AI_API_KEY` and `JOURNEY_AI_MODEL` keep the generic OpenAI-compatible behavior.
- **Key precedence:** `JOURNEY_AI_API_KEY` overrides a provider's standard key variable when both
  are set. The provider's own variable is used otherwise.
- **Endpoint precedence:** `JOURNEY_AI_BASE_URL` overrides a provider default or provider-specific
  endpoint variable. Use this for proxies, regional endpoints or a local gateway.
- **Model:** `JOURNEY_AI_MODEL` is required for every provider. Use the exact model id (or Azure
  deployment name) supported by your account.
- **Limits:** `JOURNEY_AI_TIMEOUT_MS` sets the request timeout in milliseconds (default `30000`).
  `JOURNEY_AI_MAX_TOKENS` sets the maximum generated tokens (default `2000`).
- **Transport:** remote endpoints must use HTTPS. Plaintext HTTP is accepted only for loopback
  (`localhost`, `127.0.0.0/8`, `::1`), or when `JOURNEY_AI_ALLOW_INSECURE_HTTP=1` is set
  explicitly; that override sends the payload and key unencrypted.
- **Diagnostics:** run `journey doctor` after setting variables. It reports the provider label and
  endpoint origin, reports an unknown or incomplete provider with a fix hint, and never prints a
  key.

## Supported providers

- `openai-compatible` - generic compatible API; key `JOURNEY_AI_API_KEY`; set `JOURNEY_AI_BASE_URL`
- `openai` - OpenAI API; key `OPENAI_API_KEY`; `https://api.openai.com/v1`
- `anthropic` - Anthropic Messages API; key `ANTHROPIC_API_KEY`; `https://api.anthropic.com/v1`
- `google` - Google Gemini API; key `GEMINI_API_KEY`; `https://generativelanguage.googleapis.com/v1beta`
- `azure` - Azure OpenAI; key `AZURE_OPENAI_API_KEY`; endpoint in `AZURE_OPENAI_ENDPOINT`
- `cohere` - Cohere Chat v2; key `COHERE_API_KEY`; `https://api.cohere.com/v2`
- `openrouter` - OpenRouter; key `OPENROUTER_API_KEY`; `https://openrouter.ai/api/v1`
- `groq` - Groq; key `GROQ_API_KEY`; `https://api.groq.com/openai/v1`
- `mistral` - Mistral AI; key `MISTRAL_API_KEY`; `https://api.mistral.ai/v1`
- `deepseek` - DeepSeek; key `DEEPSEEK_API_KEY`; `https://api.deepseek.com`
- `xai` - xAI; key `XAI_API_KEY`; `https://api.grok.com/v1`
- `together` - Together AI; key `TOGETHER_API_KEY`; `https://api.together.ai/v1`
- `perplexity` - Perplexity; key `PERPLEXITY_API_KEY`; `https://api.perplexity.ai/orchestrator/v1`
- `fireworks` - Fireworks AI; key `FIREWORKS_API_KEY`; `https://api.fireworks.ai/inference/v1`
- `huggingface` - Hugging Face router; key `HF_TOKEN`; `https://router.huggingface.co/v1`
- `nvidia` - NVIDIA NIM; key `NVIDIA_API_KEY`; `https://integrate.api.nvidia.com/v1`
- `cerebras` - Cerebras; key `CEREBRAS_API_KEY`; `https://api.cerebras.ai/v1`
- `sambanova` - SambaNova Cloud; key `SAMBANOVA_API_KEY`; `https://api.sambanova.ai/v1`
- `moonshot` - Moonshot AI (Kimi); key `MOONSHOT_API_KEY`; `https://api.moonshot.ai/v1`
- `dashscope` - Alibaba DashScope (Qwen); key `DASHSCOPE_API_KEY`; `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`
- `minimax` - MiniMax; key `MINIMAX_API_KEY`; `https://api.minimax.io/v1`
- `deepinfra` - DeepInfra; key `DEEPINFRA_API_KEY`; `https://api.deepinfra.com/v1/openai`
- `ollama-cloud` - Ollama Cloud; key `OLLAMA_API_KEY`; `https://ollama.com/v1`
- `cloudflare` - Cloudflare Workers AI; key `CLOUDFLARE_API_TOKEN`; account id in `CLOUDFLARE_ACCOUNT_ID`

Provider-specific sections below give the exact endpoint, key variable, model example and request
shape. Some compatible clouds omit `response_format` and rely on the JSON prompt plus validation
repair, because their model coverage for JSON-object mode varies; the section states which shape
applies. All keys are read from the process environment; Journey does not load `.env` files itself
and does not store keys in projects, logs, run artifacts or Studio health output.

## Generic OpenAI-compatible endpoint

Use this for a local model server or any cloud service that implements
`POST {baseUrl}/chat/completions` with a Bearer key:

```sh
export JOURNEY_AI_BASE_URL=https://api.example.com/v1
export JOURNEY_AI_API_KEY=...
export JOURNEY_AI_MODEL=model-name
```

Journey sends `content-type: application/json`, `authorization: Bearer $JOURNEY_AI_API_KEY`, and a
body with `model`, `temperature: 0.2`, `max_tokens`, `messages`, and
`response_format: { "type": "json_object" }`. The server must return JSON with
`choices[0].message.content`. A server that rejects `response_format` returns HTTP 400, which
Journey records as `AI provider responded 400` for that plan. A connection error is recorded as a
`connection` failure.

## Credentials and privacy

- Keys are sent only in the selected provider's authentication header on each request. Journey
  sends `authorization: Bearer ...` for OpenAI-compatible providers, OpenAI and Anthropic Messages,
  `x-goog-api-key` for Gemini, `api-key` for Azure OpenAI, and the provider's documented header for
  other adapters.
- Keys are not written to logs, error messages, projects, run artifacts, session files, benchmark
  reports or Studio health output. The CLI and Studio health output show only the endpoint origin.
- The browser AI planner sends the objective and the discovered application map; the desktop agent
  sends its instruction, window names and screenshots (unless `--no-frames`). Treat a cloud
  provider with the same care as a recording. See [Privacy and data handling](../product/privacy.md)
  for the exact fields and redaction rules.
- There is no Journey-hosted model service. Each provider processes the request under its own
  terms, retention policy and billing. Revoke or rotate a key at that provider if it is exposed.
- Each request is one bounded call with at most one validation repair. Journey does not use
  provider-side tools, file search, stored conversations or streaming.
- The desktop agent declares vision capability and sends screenshots unless `--no-frames` is
  set; choose a model that accepts image inputs for desktop sessions.

## OpenAI

```sh
export JOURNEY_AI_PROVIDER=openai
export OPENAI_API_KEY=...
export JOURNEY_AI_MODEL=gpt-6.3-astra
```

- **Endpoint:** `https://api.openai.com/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL`
  for a gateway or proxy.
- **Auth:** `Authorization: Bearer $OPENAI_API_KEY` (or `JOURNEY_AI_API_KEY` when set).
- **Request:** Chat Completions with `response_format: { "type": "json_object" }`; the model must
  support JSON-object output.
- **Model examples:** `gpt-6.3-astra`, `gpt-6.2-sol` or another chat model available to your
  account. Use an organization or project scoped key if your workspace requires one.
- **Aliases:** `openai-api`.

## Anthropic

```sh
export JOURNEY_AI_PROVIDER=anthropic
export ANTHROPIC_API_KEY=...
export JOURNEY_AI_MODEL=claude-sonnet-5-6
```

- **Endpoint:** `https://api.anthropic.com/v1/messages`; override with `JOURNEY_AI_BASE_URL` only
  when using a compatible proxy.
- **Auth:** `Authorization: Bearer $ANTHROPIC_API_KEY` (or `JOURNEY_AI_API_KEY`) and
  `anthropic-version: 2026-10-21`.
- **Request:** the system prompt is sent in Anthropic's top-level `system` field, conversation
  messages use `user` and `assistant` roles, and `max_tokens` is required by the API. Journey does
  not send `response_format`; the prompt asks for JSON and the normal validation repair applies.
- **Model examples:** `claude-sonnet-5-6`, `claude-opus-5-6`, `claude-haiku-5-5` or another model
  id available to your account.
- **Aliases:** `claude`.

## Google Gemini

```sh
export JOURNEY_AI_PROVIDER=google
export GEMINI_API_KEY=...   # or GOOGLE_API_KEY
export JOURNEY_AI_MODEL=gemini-4-carbon
```

- **Endpoint:**
  `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`;
  override with `JOURNEY_AI_BASE_URL` for a proxy or another API version.
- **Auth:** `x-goog-api-key: $GEMINI_API_KEY` (or `GOOGLE_API_KEY`, or `JOURNEY_AI_API_KEY`).
- **Request:** system messages go in `systemInstruction`, `assistant` messages map to the `model`
  role, and JSON mode sets `generationConfig.responseMimeType` to `application/json`.
- **Model examples:** `gemini-4-carbon`, `gemini-helium`, `gemini-3.5-flash-lite` or another model
  available to your key. A leading `models/` in `JOURNEY_AI_MODEL` is accepted.
- **Aliases:** `gemini`, `google-gemini`.

## Azure OpenAI

```sh
export JOURNEY_AI_PROVIDER=azure
export AZURE_OPENAI_ENDPOINT=https://your-resource.openai.azure.com
export AZURE_OPENAI_API_KEY=...
export JOURNEY_AI_MODEL=your-deployment-name
# Optional; defaults to 2024-10-21.
export AZURE_OPENAI_API_VERSION=2024-10-21
```

- **Endpoint:** set `AZURE_OPENAI_ENDPOINT` (or `JOURNEY_AI_BASE_URL`) to the resource endpoint
  root, such as `https://your-resource.openai.azure.com`. Journey calls
  `/openai/deployments/{model}/chat/completions?api-version={version}`.
- **Auth:** `api-key: $AZURE_OPENAI_API_KEY` (or `JOURNEY_AI_API_KEY`). Microsoft Entra ID bearer
  tokens and managed identity are not configured by this adapter.
- **Model:** `JOURNEY_AI_MODEL` is the deployment name, not the base model family name.
- **Model examples:** deploy a current model such as `gpt-5.4-mini` or `gpt-6.3-astra`, then use
  its deployment name (for example `my-gpt-5-4-mini`) in `JOURNEY_AI_MODEL`.
- **Request:** Chat Completions with `response_format: { "type": "json_object" }`; the deployment's
  model must support JSON-object output.
- **Aliases:** `azure-openai`.

## Cohere

```sh
export JOURNEY_AI_PROVIDER=cohere
export COHERE_API_KEY=...
export JOURNEY_AI_MODEL=command-a-plus-05-2026
```

- **Endpoint:** `https://api.cohere.com/v2/chat`; override with `JOURNEY_AI_BASE_URL` for a
  compatible proxy.
- **Auth:** `Authorization: Bearer $COHERE_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** v2 Chat messages with `model`, `temperature` and `max_tokens`. Journey does not send
  `response_format`; the prompt asks for JSON and the normal validation repair applies.
- **Response:** reads text blocks from `message.content` and token usage from
  `usage.tokens` (with `usage.billed_units` fallback).
- **Model examples:** `command-a-plus-05-2026`, `command-a-03-2025` or another chat model
  available to your account.
- **Aliases:** `cohere-v2`.

## OpenRouter

```sh
export JOURNEY_AI_PROVIDER=openrouter
export OPENROUTER_API_KEY=...
export JOURNEY_AI_MODEL=openai/gpt-5.2
```

- **Endpoint:** `https://openrouter.ai/api/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL`
  for a proxy.
- **Auth:** `Authorization: Bearer $OPENROUTER_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions with `response_format: { "type": "json_object" }`.
  Choose a routed model that supports JSON-object output and accepts the `json_object` mode.
- **Model examples:** use the exact OpenRouter model id, including its provider prefix, such as
  `openai/gpt-5.2` or `anthropic/claude-sonnet-5.6`.

## Groq

```sh
export JOURNEY_AI_PROVIDER=groq
export GROQ_API_KEY=...
export JOURNEY_AI_MODEL=llama-3.3-70b-versatile
```

- **Endpoint:** `https://api.groq.com/openai/v1/chat/completions`; override with
  `JOURNEY_AI_BASE_URL` for a proxy.
- **Auth:** `Authorization: Bearer $GROQ_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions with `response_format: { "type": "json_object" }`.
  Choose a Groq model that supports JSON-object output.
- **Model examples:** `llama-3.3-70b-versatile`, `llama-3.1-8b-instant` or another model available
  to your account.

## Mistral AI

```sh
export JOURNEY_AI_PROVIDER=mistral
export MISTRAL_API_KEY=...
export JOURNEY_AI_MODEL=mistral-large-latest
```

- **Endpoint:** `https://api.mistral.ai/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL` for
  a proxy.
- **Auth:** `Authorization: Bearer $MISTRAL_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions with `response_format: { "type": "json_object" }`.
- **Model examples:** `mistral-large-latest`, `mistral-5-flash` or another model available to your
  account.
- **Aliases:** `mistral-ai`.

## DeepSeek

```sh
export JOURNEY_AI_PROVIDER=deepseek
export DEEPSEEK_API_KEY=...
export JOURNEY_AI_MODEL=deepseek-flash
```

- **Endpoint:** `https://api.deepseek.com/chat/completions`; override with `JOURNEY_AI_BASE_URL`
  for a proxy.
- **Auth:** `Authorization: Bearer $DEEPSEEK_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions with `response_format: { "type": "json_object" }`.
- **Model examples:** `deepseek-flash`, `deepseek-v4-pro`. Prefer a model and account that allow
  JSON-object output; long reasoning output can reduce plan quality under the token cap.

## xAI

```sh
export JOURNEY_AI_PROVIDER=xai
export XAI_API_KEY=...
export JOURNEY_AI_MODEL=grok-4.7
```

- **Endpoint:** `https://api.grok.com/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL` for
  a proxy.
- **Auth:** `Authorization: Bearer $XAI_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions with `response_format: { "type": "json_object" }`.
- **Model examples:** `grok-4.7`, `grok-4.6` or another model available to your account.
- **Aliases:** `grok`.

## Together AI

```sh
export JOURNEY_AI_PROVIDER=together
export TOGETHER_API_KEY=...
export JOURNEY_AI_MODEL=MiniMaxAI/MiniMax-M3.1-Flash
```

- **Endpoint:** `https://api.together.ai/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL`
  for a proxy.
- **Auth:** `Authorization: Bearer $TOGETHER_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation.
- **Model examples:** use the exact Together model id, including its organization prefix, such as
  `MiniMaxAI/MiniMax-M3.1-Flash`.
- **Aliases:** `together-ai`.

## Perplexity

```sh
export JOURNEY_AI_PROVIDER=perplexity
export PERPLEXITY_API_KEY=...
export JOURNEY_AI_MODEL=perplexity/glm-5.3
```

- **Endpoint:** `https://api.perplexity.ai/orchestrator/v1/chat/completions`; override with
  `JOURNEY_AI_BASE_URL` for a proxy.
- **Auth:** `Authorization: Bearer $PERPLEXITY_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **API:** Perplexity ended the Sonar Chat Completions API on 27 September 2026. This adapter uses
  the Orchestrator API, which exposes OpenAI-compatible `POST /orchestrator/v1/chat/completions`
  with Bearer auth. The Agent API at `/v1/agent` is not a Chat Completions endpoint.
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation.
- **Model examples:** `perplexity/glm-5.3`, `perplexity/glm-5.3-flash` or another Orchestrator
  model available to your account.

## Fireworks AI

```sh
export JOURNEY_AI_PROVIDER=fireworks
export FIREWORKS_API_KEY=...
export JOURNEY_AI_MODEL=accounts/fireworks/models/glm-5p3-flash
```

- **Endpoint:** `https://api.fireworks.ai/inference/v1/chat/completions`; override with
  `JOURNEY_AI_BASE_URL` for a proxy.
- **Auth:** `Authorization: Bearer $FIREWORKS_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation. Fireworks structured output uses JSON schema or
  grammar, not the `json_object` shape.
- **Model examples:** use the exact Fireworks model id, commonly
  `accounts/fireworks/models/...`; for example `accounts/fireworks/models/glm-5p3-flash`.
- **Aliases:** `fireworks-ai`.

## GitHub Models (retired)

GitHub Models was fully retired on 30 July 2026. The playground, model catalog, inference API and
bring-your-own-key endpoint are no longer available. Journey does not register a `github-models`
provider. Use another provider in this guide, such as OpenAI, Azure OpenAI or Hugging Face.

## Hugging Face

```sh
export JOURNEY_AI_PROVIDER=huggingface
export HF_TOKEN=hf_...
export JOURNEY_AI_MODEL=reflection/Beam-1.0-501B-A23B:baseten
```

- **Endpoint:** `https://router.huggingface.co/v1/chat/completions`; override with
  `JOURNEY_AI_BASE_URL` for a proxy.
- **Auth:** `Authorization: Bearer $HF_TOKEN` (or `HUGGINGFACE_API_KEY`, or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation. The router sends the request to a third-party
  inference provider; its `response_format` support is model-dependent.
- **Model examples:** `reflection/Beam-1.0-501B-A23B:baseten`,
  `deepseek-ai/DeepSeek-V4.1-Flash-1017:baseten`, or a provider-pinned model id from your Hugging
  Face router settings.
- **Aliases:** `hf`.

## NVIDIA NIM

```sh
export JOURNEY_AI_PROVIDER=nvidia
export NVIDIA_API_KEY=nvapi-...
export JOURNEY_AI_MODEL=nvidia/nemotron-3-ultra-550b-a55b
```

- **Endpoint:** `https://integrate.api.nvidia.com/v1/chat/completions`; override with
  `JOURNEY_AI_BASE_URL` for a proxy or self-hosted NIM.
- **Auth:** `Authorization: Bearer $NVIDIA_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation. For a self-hosted NIM, set `JOURNEY_AI_BASE_URL`.
- **Model examples:** `nvidia/nemotron-3-ultra-550b-a55b`, `moonshotai/kimi-k3.1-pro` or another
  model from the hosted `/v1/models` catalog.
- **Aliases:** `nvidia-nim`, `nim`.

## Cerebras

```sh
export JOURNEY_AI_PROVIDER=cerebras
export CEREBRAS_API_KEY=csk-...
export JOURNEY_AI_MODEL=qwen-3.8-27b
```

- **Endpoint:** `https://api.cerebras.ai/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL`
  for a proxy.
- **Auth:** `Authorization: Bearer $CEREBRAS_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation.
- **Model examples:** use the exact Cerebras model id, such as `qwen-3.8-27b` or
  `gpt-oss-120b` when available to your account.
- **Aliases:** `cerebras-ai`.

## SambaNova Cloud

```sh
export JOURNEY_AI_PROVIDER=sambanova
export SAMBANOVA_API_KEY=...
export JOURNEY_AI_MODEL=MiniMax-M3.1-Flash
```

- **Endpoint:** `https://api.sambanova.ai/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL`
  for a proxy.
- **Auth:** `Authorization: Bearer $SAMBANOVA_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation.
- **Model examples:** use the exact SambaNova model id, such as `MiniMax-M3.1-Flash`,
  `gpt-oss-120b` or `GLM-5.3`.
- **Aliases:** `sambanova-ai`, `samba-nova`.

## Moonshot AI

```sh
export JOURNEY_AI_PROVIDER=moonshot
export MOONSHOT_API_KEY=...
export JOURNEY_AI_MODEL=kimi-k3.2-flash
```

- **Endpoint:** `https://api.moonshot.ai/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL`
  for the mainland-China endpoint (`https://api.moonshot.cn/v1`) or a proxy.
- **Auth:** `Authorization: Bearer $MOONSHOT_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions with `response_format: { "type": "json_object" }`.
  Choose a Kimi model that supports JSON-object output.
- **Model examples:** use the exact Moonshot model id, such as `kimi-k3.2-flash`, or
  another current Kimi model available to your account.
- **Aliases:** `kimi`, `moonshot-ai`.

## Alibaba DashScope

```sh
export JOURNEY_AI_PROVIDER=dashscope
export DASHSCOPE_API_KEY=sk-...
export JOURNEY_AI_MODEL=qwen4-max
```

- **Endpoint:**
  `https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions`. Existing domains remain
  usable. Alibaba recommends workspace-specific domains, configured through `JOURNEY_AI_BASE_URL`:
  for example `https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1` (Singapore)
  or `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` (Beijing). Use the
  workspace ID from the Model Studio console; other regions follow the same domain pattern.
- **Auth:** `Authorization: Bearer $DASHSCOPE_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions with `response_format: { "type": "json_object" }`.
  Choose a Qwen model that supports JSON-object output in compatible mode.
- **Model examples:** `qwen4-max`, `qwen3.8-max` or another model available to your
  account.
- **Aliases:** `qwen`, `dashscope-intl`, `alibaba`.

## MiniMax

```sh
export JOURNEY_AI_PROVIDER=minimax
export MINIMAX_API_KEY=...
export JOURNEY_AI_MODEL=MiniMax-M4
```

- **Endpoint:** `https://api.minimax.io/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL`
  for a regional endpoint or a proxy. MiniMax also documents optional US hosting at
  `https://api-us.minimax.io/v1` for some models.
- **Auth:** `Authorization: Bearer $MINIMAX_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation.
- **Model examples:** use the exact MiniMax model id, such as `MiniMax-M4` or
  `MiniMax-M3.1-Flash` when available to your account.
- **Aliases:** `minimax-ai`.

## DeepInfra

```sh
export JOURNEY_AI_PROVIDER=deepinfra
export DEEPINFRA_API_KEY=...
export JOURNEY_AI_MODEL=deepseek-ai/DeepSeek-V4-Flash-0731
```

- **Endpoint:** `https://api.deepinfra.com/v1/openai/chat/completions`; override with
  `JOURNEY_AI_BASE_URL` for a proxy.
- **Auth:** `Authorization: Bearer $DEEPINFRA_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions with `response_format: { "type": "json_object" }`.
  Choose a served model that supports JSON-object output.
- **Model examples:** use the exact DeepInfra model id, such as
  `deepseek-ai/DeepSeek-V4-Flash-0731`, or another model from the DeepInfra catalog.
- **Aliases:** `deep-infra`.

## Ollama Cloud

```sh
export JOURNEY_AI_PROVIDER=ollama-cloud
export OLLAMA_API_KEY=...
export JOURNEY_AI_MODEL=gemma4:31b
```

- **Endpoint:** `https://ollama.com/v1/chat/completions`; override with `JOURNEY_AI_BASE_URL` for a
  proxy.
- **Auth:** `Authorization: Bearer $OLLAMA_API_KEY` (or `JOURNEY_AI_API_KEY`).
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation.
- **Model examples:** use the exact Ollama cloud model name, such as `gemma4:31b`.
- **Aliases:** `ollama`.
- **Self-hosted Ollama:** use the generic `openai-compatible` provider with
  `JOURNEY_AI_BASE_URL=http://127.0.0.1:11434/v1` and a local model name. Loopback HTTP is allowed; no
  cloud key is needed.

## Cloudflare Workers AI

```sh
export JOURNEY_AI_PROVIDER=cloudflare
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
export JOURNEY_AI_MODEL=@cf/google/gemma-4-26b-a4b-it
```

- **Endpoint:**
  `https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/v1/chat/completions`;
  override with `JOURNEY_AI_BASE_URL` for a gateway.
- **Auth:** `Authorization: Bearer $CLOUDFLARE_API_TOKEN` (or `JOURNEY_AI_API_KEY`). Use an API token
  with Workers AI read permission.
- **Account:** `CLOUDFLARE_ACCOUNT_ID` is required unless `JOURNEY_AI_BASE_URL` is set; Journey uses
  it to build the account-scoped endpoint.
- **Request:** OpenAI-compatible Chat Completions without `response_format`; Journey requests JSON
  in the prompt and checks it with validation.
- **Model examples:** `@cf/google/gemma-4-26b-a4b-it` or another catalog model id.
- **Aliases:** `workers-ai`, `cloudflare-workers-ai`.

## Status and verification

Provider adapters are tested with local protocol stubs. Native providers (Anthropic, Google,
Azure OpenAI, Cohere) and the shared transport have stub tests that assert the request URL,
headers, body and response parsing; OpenAI-compatible clouds are covered by registry tests for
endpoint and Bearer auth, plus tests for their JSON-mode behavior. They are not live-qualified
against paid services, and plan quality with a real model is separate from connectivity. See
[AI qualification](../engineering/ai-qualification.md).
