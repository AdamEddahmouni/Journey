# Example demonstration videos

Journey-generated MP4s of the fixture landing page, recorded from
[`examples/fixture-demo`](../fixture-demo/demo.journey.json).

| File                     | Theme | Pace   | How it was produced                                           |
| ------------------------ | ----- | ------ | ------------------------------------------------------------- |
| `landing-page-dark.mp4`  | Dark  | Normal | `pnpm journey record examples/fixture-demo/demo.journey.json` |
| `landing-page-light.mp4` | Light | Fast   | `pnpm journey export <run> --theme light --pace fast`         |

Reproduce them:

```sh
node scripts/serve-fixtures.mjs
pnpm journey record examples/fixture-demo/demo.journey.json -o artifacts/examples
pnpm journey export artifacts/examples/<run-id> --theme light --pace fast
```

Both are 1920x1080, 30 fps, H.264, no audio.
