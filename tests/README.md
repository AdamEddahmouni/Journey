# Tests

This directory holds the shared fixtures and integration suites. Unit tests live next to the code
they cover. Quality rules and the validation matrix are in
[quality-and-validation.md](../docs/engineering/quality-and-validation.md).

## Layout

- `packages/**/src/**/*.test.ts`, `apps/**/src/**/*.test.ts`, `apps/**/server/**/*.test.ts` and
  `scripts/**/*.test.mjs` - unit, API and helper tests, including desktop shell modules and docs
  tooling.
- `fixtures/` - controlled applications and pages with known expected behavior. The set covers the
  multi-page landing site plus form, SPA, dashboard, configurator, shop, catalogue, stateful,
  delayed, hostile, hidden-control, accessibility, multi-page benchmark (`atlas`), probe, broken,
  desktop and UI Automation fixtures. Add new fixtures beside them when a test needs a new app shape.
- `helpers/` - shared test utilities, including the ephemeral fixture HTTP server.
- `integration/` - engine-level tests that combine modules, including real-browser discovery,
  planning, navigation containment and browser-context isolation.
- `e2e/` - opt-in browser and media workflows: recording, long recording, replay fidelity, and the
  J015, J016 and J017 representative recording suites.
- `benchmarks/` - reserved location for benchmark fixtures; benchmarks currently live in the
  suites and scripts that own them.

## Default suite

```sh
pnpm test
```

Vitest runs two projects: `unit` (including integration and script tests, capped at two workers)
and `browser` (direct-browser Studio suites, one file at a time). Browser tests need Chromium:

```sh
pnpm --filter @journey/core exec playwright install chromium
```

## Opt-in recording suites

The end-to-end recording test needs Chromium and FFmpeg, takes about a minute, and is opt-in:

```sh
pnpm record:e2e       # run and discard the output
pnpm record:e2e:keep  # keep the video and frames under artifacts/e2e/ for inspection
```

It sets `JOURNEY_E2E=1` for you; `JOURNEY_E2E=1 pnpm test` works directly too.

Other recording suites use flags and write gitignored output under `artifacts/`:

| Suite                                                                | Flag and command                                                              | Output / label                                           |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------- |
| J015 automatic recordings (`tests/e2e/j015-recordings.test.ts`)      | `JOURNEY_RECORDINGS=1 pnpm exec vitest run tests/e2e/j015-recordings.test.ts` | `artifacts/j015/recordings/`; `JOURNEY_RECORDINGS_LABEL` |
| J016 motion recordings (`tests/e2e/j016-recordings.test.ts`)         | `JOURNEY_RECORDINGS=1 pnpm exec vitest run tests/e2e/j016-recordings.test.ts` | `artifacts/j016/recordings/`; `JOURNEY_RECORDINGS_LABEL` |
| J017 representative recordings (`tests/e2e/j017-recordings.test.ts`) | `JOURNEY_J017=1 pnpm exec vitest run tests/e2e/j017-recordings.test.ts`       | `artifacts/j017/recordings/`; `JOURNEY_J017_LABEL`       |

The J015 intelligence benchmark uses `JOURNEY_BENCH=1`; see the benchmark script and
[quality-and-validation.md](../docs/engineering/quality-and-validation.md) for the current
commands. On PowerShell, set environment variables with `$env:JOURNEY_J017='1'` before the
command.
