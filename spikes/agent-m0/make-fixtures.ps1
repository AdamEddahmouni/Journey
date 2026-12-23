Add-Type @"
using System.Runtime.InteropServices;
public class Dpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[Dpi]::SetProcessDPIAware() | Out-Null

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

New-Item -ItemType Directory -Force fixtures | Out-Null
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$root = [System.Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll(
  [System.Windows.Automation.TreeScope]::Children,
  [System.Windows.Automation.Condition]::TrueCondition
)
$manifest = @()
$index = 0
foreach ($win in $wins) {
  $name = $win.Current.Name
  if (-not $name) { continue }
  if ($name -match 'journey-agent-m0|llama-server|OpenCode') { continue }
  $r = $win.Current.BoundingRectangle
  if ($r.Width -lt 400 -or $r.Height -lt 300) { continue }
  $x = [math]::Max(0, [int]$r.X)
  $y = [math]::Max(0, [int]$r.Y)
  $w = [math]::Min([int]$r.Width, $screen.Width - $x)
  $h = [math]::Min([int]$r.Height, $screen.Height - $y)
  if ($w -lt 400 -or $h -lt 300) { continue }
  $index++
  $file = 'win-{0:d2}.png' -f $index
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
  $bmp.Save((Join-Path $PWD "fixtures/$file"))
  $g.Dispose(); $bmp.Dispose()

  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false
  )
  $els = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $picked = 0
  foreach ($el in $els) {
    if ($picked -ge 3) { break }
    $ename = $el.Current.Name
    if (-not $ename -or $ename.Length -gt 60) { continue }
    $type = $el.Current.ControlType.ProgrammaticName -replace 'ControlType\.', ''
    if ($type -notmatch '^(Button|MenuItem|Hyperlink|TabItem|CheckBox|ListItem|Edit|ComboBox)$') { continue }
    $er = $el.Current.BoundingRectangle
    if ($er.Width -lt 10 -or $er.Height -lt 10) { continue }
    $rx = [int]($er.X - $x); $ry = [int]($er.Y - $y)
    if ($rx -lt 0 -or $ry -lt 0 -or ($rx + $er.Width) -gt $w -or ($ry + $er.Height) -gt $h) { continue }
    $picked++
    $manifest += [pscustomobject]@{
      file        = $file
      instruction = "Click the $type named '$ename'."
      target      = [pscustomobject]@{ x = $rx; y = $ry; w = [int]$er.Width; h = [int]$er.Height }
      label       = $ename
      window      = $name
    }
  }
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content fixtures/manifest.json
"fixtures: $($manifest.Count) rows, $($index) window images"
