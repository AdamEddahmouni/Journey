# Development and verification resource profiles

How Journey development stays effective on a laptop without trading away evidence.
The maintainer machine is an 8-thread Intel Core Ultra 7 with 16 GB of shared memory,
so the scarce resources are memory (Chromium plus FFmpeg peaks at several GB) and the
attention of a person waiting on a run.

This document is a policy plus a set of commands, not a promise of timings.

## 1. Non-negotiables

Resource saving may never:

- skip or weaken an assertion, a safety check or a containment test;
- hide a failure behind a retry without recording it;
- replace a qualification run with an assumption, or
- report a check as passed when it did not run.

Cheap checks run often. Expensive ones run at meaningful integration checkpoints
(see [development-workflow.md](development-workflow.md)).

## 2. Profiles

| Profile               | Use it for                                          | Command                                                  | What runs                                                        |
| --------------------- | --------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------- |
| Fast edit loop        | One package, one file                               | `pnpm exec vitest run <file>`                            | The named test file(s) only                                      |
| Related               | A change with known dependents                      | `pnpm test:related <files>`                              | Tests Vitest maps to the changed modules                         |
| Targeted (no browser) | Engine/CLI/Studio logic, protocol, planning, motion | `pnpm test:unit`                                         | Every unit/integration test except the three real-browser suites |
| Browser               | Explorer, Actor, containment, Studio UI             | `pnpm test:browser`                                      | Three Chromium suites, strictly one file at a time               |
| Media / recording     | Capture, compositor, encoder or motion changes      | `pnpm record:e2e`                                        | The opt-in record test with real Chromium + FFmpeg               |
| Full checkpoint       | Before a checkpoint commit or PR                    | `pnpm verify`                                            | Build, lint, format, docs, typecheck and every test              |
| Qualification         | External application evidence                       | The application's own command, one application at a time | Discovery, plan, record and export against one local app         |

Rules of thumb:

1. Prefer the narrowest profile that can fail for the reason you are investigating.
2. Run `pnpm verify` at integration checkpoints, not after every edit.
3. Run at most one browser-heavy thing at a time: one Chromium suite, one dev
   server, one recording. The browser test project is serial for this reason.
4. Run `pnpm record:e2e` only when capture, motion, compositing or encoding
   changed, or when the checkpoint claims media output.

## 3. How the test suite is partitioned

`vitest.config.ts` defines two projects:

- **unit** - everything else, capped at two workers: many integration tests
  launch a browser through the engine, so this bounds concurrent Chromium
  instances while keeping the mostly fast suite parallel. The E2E files stay in
  this project but skip themselves unless `JOURNEY_E2E=1`.
- **browser** - `apps/studio/server/ui.test.ts`,
  `tests/integration/browser-context.test.ts` and
  `tests/integration/navigation-containment.test.ts`, with
  `fileParallelism: false` and one worker.

`pnpm record:e2e` also runs with `--no-file-parallelism`: one recording at a
time, because each one drives a browser, FFmpeg and disk together.

`pnpm test` still runs both projects, so the default is complete; the profiles only
choose how much you ask for.

## 4. Reuse instead of re-download

- `node_modules/` is kept between runs; install only when the lockfile changes:
  `pnpm install --frozen-lockfile` (add `--prefer-offline` when the network is slow).
- Playwright's Chromium lives in the user cache and is installed once
  (`pnpm exec playwright install chromium`); no test downloads a browser.
- FFmpeg is a system dependency on `PATH`; no build embeds its own copy.
- Model weights are out of scope while local inference is suspended: nothing in
  the default test path needs one, and the AI tests use stub providers.

## 5. Clean up what you start

- Tests and scripts create their work in the OS temp directory or under the
  gitignored `artifacts/` tree and remove it when done; a leaked child process is a
  bug, not a cost of doing business.
- Stop dev servers (`journey studio`, Vite) when finished; they hold a port, a
  browser and memory.
- `node scripts/clean.mjs <dir>` removes stale build output before a rebuild.
- Delete large qualification artifacts you no longer need; `artifacts/` is not in
  version control and is not backed up.

## 6. Measure before and after

`scripts/measure-memory.mjs` reports wall time, exit code and peak memory of a
whole process tree:

```sh
node scripts/measure-memory.mjs -- node apps/cli/dist/bin.js export artifacts/runs/<run>
```

Baseline on the maintainer machine (2026-12-17, full `pnpm test`, idle machine):

| Metric                   | Value                  |
| ------------------------ | ---------------------- |
| Test files               | 38 passed, 8 skipped   |
| Tests                    | 359 passed, 13 skipped |
| Wall time                | 134 s                  |
| Peak process-tree memory | 3.2 GB                 |

Treat these as a baseline to compare against, not a guarantee: a busy machine is
several times slower, and that is recorded rather than explained away.
