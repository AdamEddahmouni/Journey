# Independent application qualification - TodoMVC (U04)

Internal engineering record, 2026-12-17. A second independently developed
application was run through Journey to test discovery, planning, recording and
output composition beyond the Grafana showcase. Local only; synthetic data; no
account and no production system.

## Application

- **TodoMVC - jQuery example** (`examples/jquery/dist`), from the public
  `tastejs/todomvc` repository, served at `http://127.0.0.1:4200/` with the
  repository's static fixture server. It is a prebuilt static app: no package
  install, no build and no backend.
- State is browser-local (localStorage); every run starts empty.

## Results

| Check                | Result                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Discovery            | 1 page, title "TodoMVC: jQuery", 1 heading, 7 elements, 0 sensitive                                                 |
| Deterministic plan   | 2 steps: navigate, type into "What needs to be done?"; the goal matched nothing, so the planner showed the overview |
| Deterministic record | Completed: 3.7 s, 16 captured frames, 111 encoded frames, 142 KB MP4                                                |
| AI plan (Qwen2.5 7B) | 3 steps after one repair: navigate, type "Buy milk", wait 800 ms                                                    |
| AI record            | Completed: 10.6 s wall, valid MP4                                                                                   |
| WebM re-export       | Completed from the AI run                                                                                           |
| GIF re-export        | Refused at 1920x1080/30 fps with exact guidance; completed at `--size 1280x720 --fps 20`                            |

Planning and recording walls: AI plan 22.2 s including discovery; deterministic
plan and record are faster because no model is involved.

## Unsupported behaviour (documented, not a defect)

TodoMVC adds a todo only when Enter is pressed in the input. The closed action
protocol has no key-press action, so Journey can type into the field but cannot
submit it. With an empty list, the per-item checkbox, the filters and the
clear-completed control never appear. The demonstration therefore shows the
empty state and typing; it cannot show completing or filtering todos. Reaching
those states would need either a seeded session state or a new protocol action,
and both are product decisions, not fixes.

## Findings

- Journey works on a second real third-party app for the supported actions.
- The 30 s AI timeout was too tight for this app in one run (the request aborted
  and fell back). With `JOURNEY_AI_TIMEOUT_MS=120000` the same objective planned
  in 22 s. The configurable timeout was added on this branch as a result.
- Bounded formats behave as documented: the GIF path refuses an unsupported
  size/fps combination instead of silently degrading.

## Reproduce

```powershell
git clone --depth 1 https://github.com/tastejs/todomvc <temp>\todomvc
node scripts/serve-fixtures.mjs <temp>\todomvc\examples\jquery\dist 4200
node apps/cli/dist/bin.js discover http://127.0.0.1:4200/
node apps/cli/dist/bin.js plan http://127.0.0.1:4200/ --goal "add a todo item" -o artifacts/u04/todomvc-auto.journey.json
node apps/cli/dist/bin.js record artifacts/u04/todomvc-auto.journey.json -o artifacts/u04/runs
# AI (llama-server on 8080 with Qwen2.5 7B, see ai-qualification.md):
node artifacts/u03/ai-qualify.mjs --model <gguf> --label todomvc-7b --url http://127.0.0.1:4200/ `
  --goal "add a todo item, mark it complete and filter to completed" --ai-timeout 120000 --record
```

## Limits

- One additional application, one objective, one recorded AI plan.
- No authenticated environment and no responsive-layout check.
- Replay fidelity was not measured numerically; the run manifests and media
  checks passed.
