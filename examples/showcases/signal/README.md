# Signal showcase recipe

The bundled Signal sample is a compact, project-owned web page used by `journey demo` and as a
small public showcase of a recorded walkthrough. It is not a third-party application; the
repository owns the page and the project.

| Field       | Value                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| Project     | [`apps/cli/demo/signal/demo.journey.json`](../../../apps/cli/demo/signal/demo.journey.json)                               |
| App         | [`apps/cli/demo/signal/index.html`](../../../apps/cli/demo/signal/index.html), 6,239 bytes, no external assets or network |
| App version | Repository revision that contains the fixture; no separate release version                                                |
| Seed / data | None; the page is static and deterministic                                                                                |
| Output      | One run directory with MP4 at 1920×1080, 30 fps, about 9 s on the reference VM                                            |
| Permission  | Project-owned fixture under the repository license; safe to record and share                                              |
| Budget      | The fixture file must stay at or below 20 KiB; a parity test keeps it aligned with the public site fixture                |

## Reproduce

Fastest path (temporary loopback server, collision-free port, cleanup on exit):

```sh
pnpm install --frozen-lockfile
pnpm build
node apps/cli/dist/bin.js demo --out artifacts/demo
```

Manual path:

```sh
node scripts/serve-fixtures.mjs apps/cli/demo/signal 4173
# In a second terminal, after setting target.url in a copy of the project to http://127.0.0.1:4173/:
node apps/cli/dist/bin.js record apps/cli/demo/signal/demo.journey.json --out artifacts/runs
```

The recorded MP4 and run manifest are normal run outputs under `artifacts/` and are not committed.
A public web version of the fixture lives under `site/signal`; parity between the two fixture
copies is covered by the CLI tests.

## Review checklist

- Run `journey doctor` first if recording fails; capability groups name the missing tool.
- Compare a new recording with a reviewed baseline using `journey drift compare`.
- The page has no login, no seeded secrets and no external requests, so no mask or session file
  is needed. For an authenticated showcase, follow the
  [privacy guidance](../../../docs/product/privacy.md).
