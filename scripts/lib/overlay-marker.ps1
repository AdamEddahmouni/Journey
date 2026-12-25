# Small solid-colour topmost marker window for scripts/check-overlay-capture.mjs.
# The capture matrix places one marker at a known physical pixel on every display
# and checks the same point in each capture path. It prints "ready" once shown.
param(
  [Parameter(Mandatory = $true)][int]$X,
  [Parameter(Mandatory = $true)][int]$Y,
  [Parameter(Mandatory = $true)][int]$Size,
  [Parameter(Mandatory = $true)][int]$R,
  [Parameter(Mandatory = $true)][int]$G,
  [Parameter(Mandatory = $true)][int]$B,
  [string]$Label = 'Journey capture marker'
)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OverlayMarkerWin32 {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
  public static readonly IntPtr PER_MONITOR_AWARE_V2 = new IntPtr(-4);
  public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
}
"@
try { [OverlayMarkerWin32]::SetProcessDpiAwarenessContext([OverlayMarkerWin32]::PER_MONITOR_AWARE_V2) | Out-Null } catch { }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = $Label
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$form.ShowInTaskbar = $false
$form.BackColor = [System.Drawing.Color]::FromArgb($R, $G, $B)
$form.Bounds = New-Object System.Drawing.Rectangle($X, $Y, $Size, $Size)
$form.Add_Shown({
  # Exact physical bounds in the topmost band (SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE).
  [OverlayMarkerWin32]::SetWindowPos($form.Handle, [OverlayMarkerWin32]::HWND_TOPMOST, 0, 0, 0, 0, 0x0013) | Out-Null
  [Console]::Out.WriteLine('ready')
  [Console]::Out.Flush()
})
[System.Windows.Forms.Application]::Run($form)
