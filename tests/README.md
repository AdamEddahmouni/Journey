# Tests

- `fixtures/` - controlled applications with known expected behavior (landing page, multi-page site, SPA, dashboard, forms, delayed/broken/hostile/sensitive apps).
- `helpers/` - shared test utilities, including the ephemeral fixture HTTP server.
- `integration/` - engine-level tests that combine modules (real-browser discovery + planning).
- `e2e/` - full CLI/core workflows (record + compose + encode).
- `benchmarks/` - capture cadence, dropped frames and export timing.

Unit tests live next to the code they cover as `*.test.ts` and run with:

```sh
pnpm test
```

The end-to-end recording test needs Chromium and FFmpeg, takes about a minute and is opt-in:

```sh
pnpm record:e2e
```

It sets `JOURNEY_E2E=1` for you; running `JOURNEY_E2E=1 pnpm test` directly works too.
