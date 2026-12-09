# Tests

- `fixtures/` - controlled applications with known expected behavior (landing page, multi-page site, SPA, dashboard, forms, delayed/broken/hostile/sensitive apps).
- `integration/` - engine-level tests that combine modules.
- `e2e/` - full CLI and Studio workflows.
- `benchmarks/` - capture cadence, dropped frames and export timing.

Unit tests live next to the code they cover as `*.test.ts` and run with:

```sh
pnpm test
```
