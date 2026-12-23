/**
 * The Windows helper, kept as a string so it ships with the package without a
 * build-time asset copy. It is plain PowerShell plus Add-Type C#: no third
 * party code, no admin rights, and it never touches the secure desktop.
 */
export const WINDOWS_HELPER = String.raw`
param([string]$Command, [string]$P1, [string]$P2, [string]$P3)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class AgentWin32 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint attach, uint attachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  public const uint LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010, MIDDLEDOWN = 0x0020, MIDDLEUP = 0x0040, WHEEL = 0x0800;
  public const uint WM_CLOSE = 0x0010;
  public static bool Focus(IntPtr hwnd) {
    ShowWindow(hwnd, 9);
    if (SetForegroundWindow(hwnd)) return true;
    uint pid;
    uint target = GetWindowThreadProcessId(hwnd, out pid);
    uint current = GetCurrentThreadId();
    if (target == current) return false;
    if (!AttachThreadInput(current, target, true)) return false;
    try { return SetForegroundWindow(hwnd); } finally { AttachThreadInput(current, target, false); }
  }
}
"@
function Emit($obj) { $obj | ConvertTo-Json -Compress }
switch ($Command) {
  'windows' {
    $foreground = [AgentWin32]::GetForegroundWindow().ToInt64()
    $list = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object {
      [pscustomobject]@{
        hwnd       = $_.MainWindowHandle.ToInt64()
        app        = "$($_.ProcessName).exe"
        title      = $_.MainWindowTitle
        foreground = ($_.MainWindowHandle.ToInt64() -eq $foreground)
      }
    }
    Emit @($list)
  }
  'focus' {
    $hwnd = [IntPtr]([long]$P1)
    $ok = [AgentWin32]::Focus($hwnd)
    Emit @{ focused = $ok; hwnd = $hwnd.ToInt64(); foreground = [AgentWin32]::GetForegroundWindow().ToInt64() }
  }
  'close' {
    $hwnd = [IntPtr]([long]$P1)
    $ok = [AgentWin32]::PostMessage($hwnd, [AgentWin32]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
    Emit @{ closed = $ok }
  }
  'click' {
    $x = [int]$P1; $y = [int]$P2
    $button = if ($P3) { $P3 } else { 'left' }
    [AgentWin32]::SetCursorPos($x, $y) | Out-Null
    switch ($button) {
      'right'  { $down = [AgentWin32]::RIGHTDOWN; $up = [AgentWin32]::RIGHTUP }
      'middle' { $down = [AgentWin32]::MIDDLEDOWN; $up = [AgentWin32]::MIDDLEUP }
      default  { $down = [AgentWin32]::LEFTDOWN; $up = [AgentWin32]::LEFTUP }
    }
    [AgentWin32]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
    [AgentWin32]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
    Emit @{ clicked = @{ x = $x; y = $y; button = $button } }
  }
  'move' {
    [AgentWin32]::SetCursorPos([int]$P1, [int]$P2) | Out-Null
    Emit @{ moved = @{ x = [int]$P1; y = [int]$P2 } }
  }
  'drag' {
    [AgentWin32]::SetCursorPos([int]$P1, [int]$P2) | Out-Null
    [AgentWin32]::mouse_event([AgentWin32]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 100
    [AgentWin32]::SetCursorPos([int]$P3, [int]$P2) | Out-Null
    [AgentWin32]::mouse_event([AgentWin32]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
    Emit @{ dragged = $true }
  }
  'scroll' {
    [AgentWin32]::SetCursorPos([int]$P1, [int]$P2) | Out-Null
    [AgentWin32]::mouse_event([AgentWin32]::WHEEL, 0, 0, [uint32]([int]$P3 -band 0xffffffff), [UIntPtr]::Zero)
    Emit @{ scrolled = [int]$P3 }
  }
  'type' {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.SendKeys]::SendWait($P1)
    Emit @{ typed = $true }
  }
  'capture' {
    $out = $P1
    $hasDdagrab = $false
    try { $hasDdagrab = ((& ffmpeg -hide_banner -filters 2>$null | Out-String) -match 'ddagrab') } catch { $hasDdagrab = $false }
    if ($hasDdagrab) {
      & ffmpeg -hide_banner -loglevel error -f lavfi -i "ddagrab=framerate=5" -vf "hwdownload,format=bgra" -frames:v 1 -update 1 -y $out
      if ($LASTEXITCODE -eq 0 -and (Test-Path $out)) { Emit @{ captured = $out; method = 'ddagrab' }; break }
    }
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Windows.Forms
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    Emit @{ captured = $out; method = 'gdi' }
  }
  'launch' {
    $p = Start-Process $P1 -PassThru
    Emit @{ launched = $P1; pid = $p.Id }
  }
  default { throw "Unknown command '$Command'" }
}
`;
