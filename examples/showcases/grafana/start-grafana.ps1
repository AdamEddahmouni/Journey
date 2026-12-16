param(
  [Parameter(Mandatory = $true)]
  [string]$GrafanaHome,
  [int]$Port = 3001
)

# Runs a local Grafana OSS with a synthetic TestData dashboard for the Journey
# showcase. No account, external data or production system is involved.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP 'journey-grafana-showcase'
$data = Join-Path $root 'data'
$logs = Join-Path $root 'logs'
$plugins = Join-Path $root 'plugins'
$provisioning = Join-Path $root 'provisioning'
foreach ($dir in @($data, $logs, $plugins, (Join-Path $provisioning 'datasources'), (Join-Path $provisioning 'dashboards'))) {
  New-Item -ItemType Directory -Force $dir | Out-Null
}

Copy-Item (Join-Path $PSScriptRoot 'testdata-datasource.yml') (Join-Path $provisioning 'datasources\testdata.yml') -Force
$dashboardPath = (Join-Path $PSScriptRoot 'journey-analytics.json').Replace('\', '/')
(Get-Content (Join-Path $PSScriptRoot 'dashboard-provider.yml.template') -Raw).Replace(
  '__DASHBOARD_PATH__',
  $dashboardPath
) | Set-Content (Join-Path $provisioning 'dashboards\journey.yml')

$env:GF_PATHS_DATA = $data
$env:GF_PATHS_LOGS = $logs
$env:GF_PATHS_PLUGINS = $plugins
$env:GF_PATHS_PROVISIONING = $provisioning
$env:GF_AUTH_ANONYMOUS_ENABLED = 'true'
$env:GF_AUTH_ANONYMOUS_ORG_ROLE = 'Viewer'
# Throwaway credential for this local demo instance only - never reuse it.
$env:GF_SECURITY_ADMIN_PASSWORD = 'journey-demo'
$env:GF_SERVER_HTTP_PORT = "$Port"
$env:GF_ANALYTICS_REPORTING_ENABLED = 'false'
$env:GF_ANALYTICS_CHECK_FOR_UPDATES = 'false'
$env:GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES = 'false'
$env:GF_LOG_LEVEL = 'warn'

Write-Output "Grafana: $GrafanaHome"
Write-Output "Dashboard: http://127.0.0.1:$Port/d/journey-analytics/journey-analytics"
& (Join-Path $GrafanaHome 'bin\grafana.exe') server --homepath $GrafanaHome
