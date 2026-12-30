# 0012 - Cloud AI provider adapters and credential handling

- Status: accepted
- Date: 2026-12-29
- Supersedes: none
- Superseded by: none

## Context

Journey's optional AI features originally spoke one OpenAI-compatible HTTP shape: a configured base
URL, a Bearer API key and a model name, all read from `JOURNEY_AI_*` variables. That works for local
model servers and some clouds, but not for providers with different endpoints, authentication
headers, message shapes or API versions. Users also keep standard cloud keys such as
`OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` in their environment.

Supporting more providers adds credential-handling and data-flow choices. The browser planner sends
the objective and rediscovered application map; the desktop agent also sends screenshots unless
`--no-frames` is used. Journey must not contact a remote provider unless the user selected it, must
not leak keys into logs, projects, artifacts, health responses or errors, and must keep the existing
HTTPS requirement for remote endpoints.

## Decision

Add an explicit provider adapter layer under the Director AI request path, shared by browser AI
planning, Studio planning, benchmarks and the desktop agent.

- `JOURNEY_AI_PROVIDER` selects a named provider. Without it, the historical
  `JOURNEY_AI_BASE_URL`, `JOURNEY_AI_API_KEY` and `JOURNEY_AI_MODEL` combination keeps the generic
  OpenAI-compatible behavior. Provider keys present in the ambient environment never select or
  enable a remote provider on their own.
- For a named provider, the key comes from `JOURNEY_AI_API_KEY` when set, otherwise from that
  provider's documented standard environment variable or variables. The endpoint comes from
  `JOURNEY_AI_BASE_URL` when set, otherwise from a provider-specific endpoint variable or a
  documented default. `JOURNEY_AI_MODEL` is required.
- Each provider adapter builds exactly one bounded request and extracts text (plus optional token
  usage) from the provider response. Adapters cover native cloud APIs (for example Anthropic
  Messages, Gemini generateContent, Azure OpenAI deployments and Cohere v2 chat) and
  OpenAI-compatible clouds. No provider SDK, streaming, tool call, agent loop or automatic retry is
  added; the planner keeps its single validation repair.
- Authentication stays in provider-defined request headers. The existing transport rule remains:
  HTTPS for remote hosts, plaintext HTTP only for loopback or when
  `JOURNEY_AI_ALLOW_INSECURE_HTTP=1` is set explicitly. Keys are read from the environment at
  request time, are not written to files or output, and are not stored in projects or run
  artifacts.
- Provider integrations are fixture-tested with local protocol stubs. Native adapters (Anthropic,
  Google, Azure OpenAI, Cohere) and the shared transport assert URL, headers, request body and
  response parsing; OpenAI-compatible clouds are covered by registry endpoint/auth tests and
  JSON-mode tests. Anthropic Messages uses `x-api-key` and `anthropic-version: 2023-06-01`; the
  official documentation was checked on 2026-12-30 and confirms Perplexity at
  `https://api.perplexity.ai`, xAI at `https://api.grok.com/v1` and Together at
  `https://api.together.ai/v1`. They are not live-qualified against paid services in this
  repository, and connectivity, structured-output behavior and plan quality remain separate
  qualification questions recorded in the provider capability matrix.

## Consequences

- Users can select supported cloud providers with their standard key variables while local
  OpenAI-compatible servers keep working unchanged.
- The request layer stays small and dependency-free, with one adapter file per provider.
- Each new provider is additive and needs protocol tests, documentation of its endpoint and key
  variable, and no change to the planner validation boundary.
- Ambient keys cannot trigger silent remote uploads, and `journey doctor` can report an unknown or
  incomplete explicit provider without printing a key.
- Live provider availability, model names, quotas and billing remain the user's responsibility;
  documentation examples use placeholders and do not imply a hosted Journey service.
