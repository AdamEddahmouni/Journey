# Support for scripts/check-overlay-capture.mjs: window inspection, z-order
# and pointer control for the real overlay check. It runs per-monitor DPI
# aware so window rectangles, UIA bounds and pointer coordinates are physical
# screen pixels.
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('windows', 'above', 'cursor', 'moveto', 'displays')]
  [string]$Action,
  [int]$ProcessId = 0,
  [long]$Hwnd = 0,
  [long]$OtherHwnd = 0,
  [int]$X = 0,
  [int]$Y = 0
)
$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
}
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class OverlayCheckWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  public static readonly IntPtr PER_MONITOR_AWARE_V2 = new IntPtr(-4);

  [DllImport("user32.dll")] public static extern bool SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint affinity);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT point, uint flags);
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int dpiType, out uint dpiX, out uint dpiY);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  public class WindowRecord {
    public long hwnd;
    public string title;
    public int x;
    public int y;
    public int width;
    public int height;
    public long exStyle;
    public uint affinity;
    public bool layered;
  }

  public static WindowRecord[] Windows(uint pid) {
    var records = new List<WindowRecord>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint owner;
      GetWindowThreadProcessId(hWnd, out owner);
      if (owner != pid) return true;
      if (!IsWindowVisible(hWnd)) return true;
      RECT rect;
      if (!GetWindowRect(hWnd, out rect)) return true;
      int width = rect.Right - rect.Left;
      int height = rect.Bottom - rect.Top;
      if (width <= 0 || height <= 0) return true;
      var title = new StringBuilder(512);
      GetWindowText(hWnd, title, title.Capacity);
      uint affinity;
      if (!GetWindowDisplayAffinity(hWnd, out affinity)) affinity = 0;
      long exStyle = GetWindowLongPtr(hWnd, -20).ToInt64();
      records.Add(new WindowRecord {
        hwnd = hWnd.ToInt64(),
        title = title.ToString(),
        x = rect.Left,
        y = rect.Top,
        width = width,
        height = height,
        exStyle = exStyle,
        affinity = affinity,
        layered = (exStyle & 0x80000L) != 0
      });
      return true;
    }, IntPtr.Zero);
    return records.ToArray();
  }

  // Z-order ranks from EnumWindows, which enumerates top-level windows from
  // top to bottom. Returns { upperRank, lowerRank }; -1 means not found.
  public static int[] ZRanks(long upper, long lower) {
    int upperRank = -1;
    int lowerRank = -1;
    int index = 0;
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      long value = hWnd.ToInt64();
      if (value == upper) upperRank = index;
      if (value == lower) lowerRank = index;
      index++;
      return true;
    }, IntPtr.Zero);
    return new int[] { upperRank, lowerRank };
  }

  public static int[] Cursor() {
    POINT point;
    if (!GetCursorPos(out point)) return null;
    return new int[] { point.X, point.Y };
  }

  public static bool MoveCursor(int x, int y) {
    return SetCursorPos(x, y);
  }

  public static int[] DpiForPoint(int x, int y) {
    uint dpiX = 96;
    uint dpiY = 96;
    try {
      IntPtr monitor = MonitorFromPoint(new POINT { X = x, Y = y }, 2);
      if (monitor != IntPtr.Zero) {
        if (GetDpiForMonitor(monitor, 0, out dpiX, out dpiY) != 0) {
          dpiX = 96;
          dpiY = 96;
        }
      }
    } catch {
      dpiX = 96;
      dpiY = 96;
    }
    return new int[] { (int)dpiX, (int)dpiY };
  }
}
"@
try { [OverlayCheckWin32]::SetThreadDpiAwarenessContext([OverlayCheckWin32]::PER_MONITOR_AWARE_V2) | Out-Null } catch { }

$script:UiaLoaded = $false
function Get-UiaElements([long]$WindowHandle) {
  if (-not $script:UiaLoaded) {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $script:UiaLoaded = $true
  }
  $elements = @()
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$WindowHandle))
    $found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($element in $found) {
      $name = $element.Current.Name
      if ([string]::IsNullOrWhiteSpace($name)) { continue }
      $rect = $element.Current.BoundingRectangle
      $x = 0; $y = 0; $width = 0; $height = 0
      if (-not $rect.IsEmpty) {
        $x = [int]$rect.X; $y = [int]$rect.Y
        $width = [int]$rect.Width; $height = [int]$rect.Height
      }
      $elements += @{ name = $name; x = $x; y = $y; width = $width; height = $height }
    }
  } catch {
    $elements += @{ name = ''; x = 0; y = 0; width = 0; height = 0; error = "$($_.Exception.Message)" }
  }
  return $elements
}

switch ($Action) {
  'windows' {
    $rows = @()
    foreach ($record in [OverlayCheckWin32]::Windows([uint32]$ProcessId)) {
      $elements = @()
      if ($record.layered) { $elements = @(Get-UiaElements $record.hwnd) }
      $rows += @{
        hwnd = $record.hwnd
        title = $record.title
        x = $record.x
        y = $record.y
        width = $record.width
        height = $record.height
        exStyle = $record.exStyle
        affinity = $record.affinity
        layered = $record.layered
        elements = $elements
      }
    }
    ConvertTo-Json -InputObject @{ windows = @($rows) } -Depth 6 -Compress
  }
  'above' {
    $ranks = [OverlayCheckWin32]::ZRanks([long]$Hwnd, [long]$OtherHwnd)
    $above = ($ranks[0] -ge 0) -and ($ranks[1] -ge 0) -and ($ranks[0] -lt $ranks[1])
    ConvertTo-Json -InputObject @{ above = $above; upperRank = $ranks[0]; lowerRank = $ranks[1] } -Compress
  }
  'cursor' {
    $position = [OverlayCheckWin32]::Cursor()
    if ($null -eq $position) {
      ConvertTo-Json -InputObject @{ found = $false } -Compress
    } else {
      ConvertTo-Json -InputObject @{ found = $true; x = $position[0]; y = $position[1] } -Compress
    }
  }
  'moveto' {
    $moved = [OverlayCheckWin32]::MoveCursor($X, $Y)
    ConvertTo-Json -InputObject @{ moved = $moved } -Compress
  }
  'displays' {
    Add-Type -AssemblyName System.Windows.Forms
    $rows = @()
    foreach ($screen in [System.Windows.Forms.Screen]::AllScreens) {
      $area = $screen.Bounds
      $centerX = $area.X + [int]($area.Width / 2)
      $centerY = $area.Y + [int]($area.Height / 2)
      $dpi = [OverlayCheckWin32]::DpiForPoint($centerX, $centerY)
      $scale = [Math]::Round(100.0 * $dpi[0] / 96.0)
      $rows += @{
        deviceName = $screen.DeviceName
        primary = $screen.Primary
        x = [int]$area.X
        y = [int]$area.Y
        width = [int]$area.Width
        height = [int]$area.Height
        dpiX = [int]$dpi[0]
        dpiY = [int]$dpi[1]
        scalePercent = [int]$scale
      }
    }
    ConvertTo-Json -InputObject @{ displays = @($rows) } -Depth 4 -Compress
  }
}
