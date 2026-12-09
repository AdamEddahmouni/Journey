# Tests

- `fixtures/` - controlled applications with known expected behavior; currently the multi-page `landing/` site (index, pricing, docs, signup). Add new fixtures beside it as they are needed.
- `helpers/` - shared test utilities, including the ephemeral fixture HTTP server.
- `integration/` - engine-level tests that combine modules (real-browser discovery + planning).
- `e2e/` - full CLI/core workflows (record + compose + encode), opt-in.

Unit tests live next to the code they cover as `*.test.ts` and run with:

```sh
pnpm test
```

The end-to-end recording test needs Chromium and FFmpeg, takes about a minute and is opt-in:

```sh
pnpm record:e2e       # run and discard the output
pnpm record:e2e:keep  # keep the video and frames under artifacts/e2e/ for inspection
```

It sets `JOURNEY_E2E=1` for you; running `JOURNEY_E2E=1 pnpm test` directly works too.
