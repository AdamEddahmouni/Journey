# Solid magenta backdrop window for scripts/check-overlay-capture.mjs. It sits
# over the overlay rectangle, below the always-on-top overlay, and prints
# "ready" once it is shown. The parent process stops it after the captures.
# It is kept topmost (and placed directly behind the overlay) so normal windows
# cannot cover it between the protected and backdrop-only captures.
param(
  [Parameter(Mandatory = $true)][int]$X,
  [Parameter(Mandatory = $true)][int]$Y,
  [Parameter(Mandatory = $true)][int]$Width,
  [Parameter(Mandatory = $true)][int]$Height,
  [long]$BelowHwnd = 0
)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OverlayBackdropWin32 {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
  public static readonly IntPtr PER_MONITOR_AWARE_V2 = new IntPtr(-4);
}
"@
try { [OverlayBackdropWin32]::SetProcessDpiAwarenessContext([OverlayBackdropWin32]::PER_MONITOR_AWARE_V2) | Out-Null } catch { }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Journey overlay capture backdrop'
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$form.ShowInTaskbar = $false
$form.BackColor = [System.Drawing.Color]::FromArgb(255, 0, 255)
$form.Bounds = New-Object System.Drawing.Rectangle($X, $Y, $Width, $Height)
$form.Add_Shown({
  # TopMost is set after the handle exists, then the window is moved directly
  # below the overlay in the topmost band (SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE).
  $form.TopMost = $true
  if ($BelowHwnd -ne 0) {
    [OverlayBackdropWin32]::SetWindowPos($form.Handle, [IntPtr]$BelowHwnd, 0, 0, 0, 0, 0x0013) | Out-Null
  }
  [Console]::Out.WriteLine('ready')
  [Console]::Out.Flush()
})
[System.Windows.Forms.Application]::Run($form)
