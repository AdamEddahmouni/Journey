# Journey examples

Small, runnable projects and recorded output. Every project is a plain
`demo.journey.json` - read one to learn the format, or record it as is.

## Cookbook

| Example                                                  | What it shows                                                                                       | How to run it                                                                                                            |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Bundled Signal sample (no file to edit)                  | The compact one-command demo served by `journey demo`.                                              | `pnpm journey demo --out artifacts/demo`; recipe in [`showcases/signal`](showcases/signal/README.md)                     |
| [`fixture-demo`](fixture-demo/demo.journey.json)         | A 6-step walkthrough of the landing fixture: scroll, hover, click, wait.                            | `node scripts/serve-fixtures.mjs tests/fixtures 4173` then `pnpm journey record examples/fixture-demo/demo.journey.json` |
| [`landing-page`](landing-page/demo.journey.json)         | A 5-step marketing-page tour with motion and assertions.                                            | Point `target.url` at your running app, or serve one on `http://localhost:3000`.                                         |
| [`form-walkthrough`](form-walkthrough/demo.journey.json) | An 8-step form tour: fields, selects, assertions.                                                   | Same as above - it targets `http://localhost:3000`.                                                                      |
| [`showcases/grafana`](showcases/grafana)                 | An independent third-party application: dashboard, data source and launch script, plus the project. | See its [README](showcases/grafana/README.md).                                                                           |
| [`videos`](videos)                                       | Recorded MP4 output of the landing page in dark and light themes.                                   | Play the files; see its [README](videos/README.md).                                                                      |

## Making your own

```sh
# Plan from a URL, then edit the generated project
pnpm journey plan http://localhost:3000 --goal "Show the onboarding flow" -o my.journey.json

# Validate before recording
pnpm journey validate my.journey.json

# Record and export
pnpm journey record my.journey.json
```

More recipes (local app, authenticated staging, CI drift, broken selector, captions) are in
[the cookbook](../docs/usage/cookbook.md). Project files are documented in
[the project format](../docs/usage/project-format.md).
Run output under `artifacts/` is gitignored and never committed. The curated files in
[`examples/videos`](videos) are intentionally versioned example outputs.
