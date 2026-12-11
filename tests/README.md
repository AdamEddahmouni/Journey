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

The J017 representative-recording suite (seven fixtures, alternative resolutions,
delayed content, media verification) is opt-in with its own flag:

```sh
# PowerShell
$env:JOURNEY_J017='1'; pnpm exec vitest run tests/e2e/j017-recordings.test.ts
# POSIX
JOURNEY_J017=1 pnpm exec vitest run tests/e2e/j017-recordings.test.ts
```

Output goes to `artifacts/j017/recordings/` (gitignored); `JOURNEY_J017_LABEL`
names the set. The J015/J016 recording suites use `JOURNEY_RECORDINGS=1` the
same way, and the J015 intelligence benchmark uses `JOURNEY_BENCH=1`.
