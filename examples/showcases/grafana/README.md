# Independent showcase: Grafana Analytics

This is the setup for the third-party showcase recorded by Journey. It runs a real, independently
developed application locally with synthetic data only.

## What is used

- **Application:** Grafana OSS 13.4.0 for Windows (x64), from the official Grafana download.
- **License:** Grafana is AGPL-3.0. It is run locally for the demonstration and is not
  redistributed with Journey.
- **Data:** synthetic values from Grafana's built-in TestData datasource. No account, customer
  data or production system is used.
- **Dashboard:** `journey-analytics.json` - four panels (request rate, latency, active users,
  error-budget burn) built from CSV metric values.
- **Access:** anonymous Viewer on loopback only. No login, no external network.

## Run it

1. Download `grafana-13.4.0.windows-amd64.zip` from
   <https://dl.grafana.com/oss/release/grafana-13.4.0.windows-amd64.zip> and extract it, for
   example to `C:\tools\grafana-13.4.0`.
2. From this directory, start Grafana (it writes its data under `%TEMP%\journey-grafana-showcase`):

   ```powershell
   .\start-grafana.ps1 -GrafanaHome C:\tools\grafana-13.4.0
   ```

3. Open <http://127.0.0.1:3001/d/journey-analytics/journey-analytics>. The first start runs
   Grafana's database migrations and can take a few minutes; later starts are quick.
4. Record the demonstration from the repository root:

   ```powershell
   pnpm journey record examples\showcases\grafana\grafana.journey.json -o artifacts\showcases\runs
   ```

## The demonstration

The Journey project (`grafana.journey.json`) is a 14-step, manually authored sequence. It is not
claimed to be fully automatic:

1. Open the dashboard.
2. Change the time range from the last 6 hours to the last 30 minutes.
3. Zoom the time range out.
4. Refresh the panels.
5. Enter dashboard edit mode, then exit it.
6. Scroll to the error-budget panel.

Journey executed it with one conservative recovery: the time-range control was delayed and was
resolved by its exact accessible name. The resulting video is H.264, 1920x1080, 30 fps, 22.0 s,
and has no opening white flash.

## Limits

- This is a synthetic Grafana dashboard, not a production Grafana deployment.
- Anonymous Viewer access cannot save dashboards; the demonstration does not modify Grafana state
  beyond time range and edit-mode navigation.
- Grafana is one independent application. It does not establish compatibility with every web app.
