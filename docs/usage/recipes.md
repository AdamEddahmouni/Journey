# Recipes

Five concrete ways to use Journey with common web stacks and continuous
integration. Each recipe assumes Journey is installed (`pnpm journey` from a
source checkout or `journey` from the npm package) and that
`journey doctor` passes. Use a test account and disposable data. Consequential
actions remain blocked by default; see
[No-side-effects mode](cli-reference.md#no-side-effects-mode) and
[SECURITY.md](../../SECURITY.md).

## Next.js

Record a local Next.js app, then re-record it when the UI changes.

```sh
# Terminal 1: start the app on a deterministic local port
pnpm dev --port 3000

# Terminal 2: plan, validate and record
pnpm journey plan http://localhost:3000 --goal "Show the onboarding flow" \
  -o demos/nextjs.journey.json
pnpm journey validate demos/nextjs.journey.json
pnpm journey preview demos/nextjs.journey.json
pnpm journey record demos/nextjs.journey.json --theme dark --pace normal
```

For a phone-sized social clip, add a device preset to `record` or
`generate`; the preset sets the matching portrait stage and touch viewport:

```sh
pnpm journey record demos/nextjs.journey.json --device iphone-15 --device-frame \
  --out artifacts/runs
```

- Use seeded fixture data or a dedicated test route so the steps see the same
  content on every run. Next.js hot reload can change the page while recording;
  wait for the build to finish before starting.
- For a signed-in route, save a local session once and pass the file:
  `pnpm journey session save http://localhost:3000 --out artifacts/sessions/nextjs.json`
  then add `--storage-state artifacts/sessions/nextjs.json` to `preview` and
  `record`. Keep the session file out of git and never put credentials in the
  project file.
- If an auth flow posts to the app on load, either allowlist the exact endpoint
  with `--allow-request "POST http://localhost:3000/api/auth/*"` (verify the
  path first) or keep the run read-only with `--no-side-effects`.

## Rails

Use a local Rails server with predictable test data. Run the server in
development or test mode against a disposable database.

```sh
# Terminal 1: prepare data and start the server
bin/rails db:fixtures:load
bin/rails server -p 3000

# Terminal 2: inspect, plan and record
pnpm journey discover http://localhost:3000 --json > artifacts/rails-map.json
pnpm journey plan http://localhost:3000 --goal "Show creating a project" \
  -o demos/rails.journey.json
pnpm journey validate demos/rails.journey.json
pnpm journey record demos/rails.journey.json --pace normal
```

- For an authenticated demo, sign in locally with
  `pnpm journey session save http://localhost:3000 --out artifacts/sessions/rails.json`
  and pass `--storage-state artifacts/sessions/rails.json` to `preview` and
  `record`. The storage-state file grants access like a password; keep it
  local, delete it when finished, and sign out in the app to revoke the
  application session.
- Rails forms often submit CSRF-protected requests. Journey blocks
  state-changing requests in `--no-side-effects` mode and stops at the first
  unallowlisted request. For a read-only tour keep the guard on; if a
  non-destructive demo genuinely needs one request, allowlist that exact
  method and path with `--allow-request` after checking it in the app.
- Prefer a preview run before recording so changes to Turbo frames, flash
  messages or redirects are caught before frames are captured.

## Django

Record a Django app on the development server, including a localized caption
matrix when the demo is shown in more than one language.

```sh
# Terminal 1: migrate, load fixture data and serve
python manage.py migrate
python manage.py loaddata demo
python manage.py runserver 8000

# Terminal 2: plan and record
pnpm journey plan http://127.0.0.1:8000 --goal "Show the dashboard filter" \
  -o demos/django.journey.json
pnpm journey validate demos/django.journey.json
pnpm journey preview demos/django.journey.json
pnpm journey record demos/django.journey.json --theme dark --pace normal
```

- Django's admin and CSRF middleware reject requests without a valid token.
  Journey drives the real browser, so let the page complete its own form flow;
  with `--no-side-effects`, allowlist only the exact request the demo needs or
  use a read-only route.
- Save a session for signed-in screens with
  `pnpm journey session save http://127.0.0.1:8000 --out artifacts/sessions/django.json`
  and add `--storage-state artifacts/sessions/django.json` to the recording
  command.
- To produce per-locale videos and caption files, put caption elements in the
  project with stable ids and supply one translation JSON per locale:

```sh
pnpm journey localize demos/django.journey.json \
  --locales en,fr-FR \
  --captions fr-FR=translations/fr-FR.json \
  --out artifacts/locales/django
```

`translations/fr-FR.json` maps caption element ids to localized text, for
example `{ "intro-caption": "Choisissez un filtre." }`. Each locale records
into its own folder with SRT and WebVTT caption sidecars plus a
`localization-report.json` summary. Missing or extra caption ids are reported
as warnings instead of silently changing the project.

## Shopify

Record a Shopify theme in a local development store or development environment.
Confirm the URL and port printed by the Shopify CLI; `theme dev` commonly
serves a local preview on `http://127.0.0.1:9292`.

```sh
# Terminal 1: serve the theme locally (use a development store)
shopify theme dev --store your-development-store

# Terminal 2: plan and record against the local preview URL
pnpm journey plan http://127.0.0.1:9292 --goal "Show product filtering and the cart drawer" \
  -o demos/shopify.journey.json
pnpm journey validate demos/shopify.journey.json
pnpm journey preview demos/shopify.journey.json --no-side-effects
pnpm journey record demos/shopify.journey.json --theme light --pace normal
```

- Use a development store, test products and test customer data. Do not run a
  demo against a live store's real customers, prices or orders. Checkout and
  payment actions are consequential and stay blocked by default; do not pass
  `--allow-consequential-actions` to record a real purchase.
- Theme previews often call cart or localization endpoints. Start read-only
  with `--no-side-effects` and inspect the blocked request report. If the demo
  intentionally shows a cart change, allowlist only that endpoint (for example
  a theme's cart request) after confirming its method and path
  with your own request inspection; paths differ between themes and apps.
- If the preview needs a signed-in customer or Shopify account, save the
  session locally with `journey session save` and pass
  `--storage-state <file>` to `preview` and `record`. Never commit the file or
  include credentials in the project.

## CI pipeline (GitHub Actions)

Run Journey unattended in CI, fail pull requests when the recorded demo drifts
from a saved baseline, and keep artifacts available for review. Journey's
`journey drift` command saves a baseline from a fresh recording and compares a
later recording against it, writing a JSON report and diff PNGs. It exits `1`
when drift is detected and `2` for usage or validation errors; `--ci` emits one
JSON document on stdout.

```yaml
name: demo-drift

on:
  pull_request:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  demo:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: pnpm/action-setup@v4
        with:
          version: 11
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - name: Install browser and media tools
        run: |
          pnpm build
          pnpm --filter @journey/core exec playwright install --with-deps chromium
          sudo apt-get update && sudo apt-get install -y ffmpeg
      - name: Start the application
        run: |
          pnpm start --port 3000 > /tmp/app.log 2>&1 &
          for attempt in $(seq 1 30); do
            curl -fsS http://127.0.0.1:3000 > /dev/null && exit 0
            sleep 1
          done
          cat /tmp/app.log
          exit 1
      # Restore a session state JSON from repository secrets as a local file.
      # Never commit it and never upload it as an artifact.
      - name: Restore authorized session
        env:
          JOURNEY_STORAGE_STATE: ${{ secrets.JOURNEY_STORAGE_STATE }}
        run: |
          mkdir -p artifacts/sessions
          printf '%s' "$JOURNEY_STORAGE_STATE" > artifacts/sessions/session.json
          chmod 600 artifacts/sessions/session.json
      # On main (or a manual dispatch), create/refresh the baseline for a public
      # demo route. For a signed-in-only app, record first with --storage-state
      # and pass that captured run to `drift --run <run>` instead.
      - name: Save demo baseline
        if: github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'
        run: |
          pnpm journey --ci drift demos/app.journey.json \
            --save-baseline artifacts/drift-baseline --replace
      # On pull requests, compare a fresh recording against the baseline.
      # A missing baseline is a setup problem: download it from main first.
      - name: Check demo drift
        if: github.event_name == 'pull_request'
        run: |
          pnpm journey --ci drift demos/app.journey.json \
            --baseline artifacts/drift-baseline \
            --out artifacts/drift-report --json
      - name: Record demo
        if: always()
        run: |
          pnpm journey --ci record demos/app.journey.json \
            --storage-state artifacts/sessions/session.json \
            --out artifacts/runs
      - name: Upload review artifacts
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: journey-demo
          path: |
            artifacts/runs
            artifacts/drift-report
            artifacts/drift-baseline
```

Notes for a production workflow:

- **Baseline storage.** `--save-baseline <dir>` records the project and writes a
  validated baseline directory. Keep it in a cache/artifact from `main`, or
  download it before the PR job; committing a baseline with raw frames can make
  the repository large. Refresh it deliberately when the UI change is intended.
- **Deterministic environment.** Pin fonts, viewport and theme so rendering is
  stable across runners. If tiny antialiasing differences appear, tune
  `--threshold <mean>` (0-1), `--samples <n>` (2-60) or
  `--max-changed-frames <n>` conservatively rather than ignoring real drift.
  The report lists `issues` and writes up to `--max-images` three-panel diff
  PNGs.
- **Drift flags.** `journey drift <project> --baseline <dir> --out <dir>` also
  accepts `--run <dir>` to compare an existing run, `--replace` when refreshing
  a baseline, and `--json` for the report. See
  [CLI reference - drift](cli-reference.md#drift-project) and
  [Exit codes](cli-reference.md#exit-codes).
- **Sessions in CI.** `--storage-state` reads a local Playwright storage-state
  file; it is never written into the project. Store it in repository secrets,
  restrict permissions, use a least-privilege test account and revoke it if it
  leaks. Deleting the file only stops Journey using it locally; sign out in the
  application to invalidate the session. Omit the session steps and flag for
  public demos. `journey drift` accepts `--run <dir>` instead of recording a
  second run: capture with `journey record ... --storage-state <file>`, then
  pass the resulting run directory to `drift --run` for signed-in apps.
- **Safety and output.** Add `--no-side-effects` (and only the necessary
  `--allow-request` entries) when the demo should stay read-only. Upload only
  the run videos, drift report and baseline directories you intend to share;
  never upload `artifacts/sessions`. Pin GitHub Actions to full commit SHAs in
  repositories that require immutable actions.
- **Optional static player.** After a successful run, export a self-hosted
  player and embed snippet with
  `journey share artifacts/runs/<run> -o artifacts/share`; the folder is plain
  static files with no tracking and can be deployed to any static host.
