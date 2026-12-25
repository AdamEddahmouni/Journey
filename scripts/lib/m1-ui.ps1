# UI automation and synthetic input helper for scripts/qualify-m1.mjs.
# Runs per-monitor DPI aware so UIA bounds and pointer coordinates are physical pixels.
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('foreground', 'windows', 'elements', 'invoke', 'setvalue', 'keychord', 'doubleescape', 'key', 'click', 'tray-windows', 'tray-elements', 'tray-invoke', 'tray-probe', 'tray-stop')]
  [string]$Action,
  [int]$ProcessId = 0,
  [long]$Hwnd = 0,
  [string]$Name = '',
  [string]$Value = '',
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

public class M1UiWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  public static readonly IntPtr PER_MONITOR_AWARE_V2 = new IntPtr(-4);

  [DllImport("user32.dll")] public static extern bool SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }

  public class WindowRecord {
    public long hwnd;
    public string title;
    public int x;
    public int y;
    public int width;
    public int height;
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
      records.Add(new WindowRecord {
        hwnd = hWnd.ToInt64(), title = title.ToString(),
        x = rect.Left, y = rect.Top, width = width, height = height
      });
      return true;
    }, IntPtr.Zero);
    return records.ToArray();
  }

  public static void KeyDown(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); }
  public static void KeyUp(byte vk) { keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(60);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(40);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
  public static void RightClick(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(80);
    mouse_event(0x0008, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(50);
    mouse_event(0x0010, 0, 0, 0, UIntPtr.Zero);
  }
  public static int[] Cursor() {
    POINT point;
    if (!GetCursorPos(out point)) return new int[] { 0, 0 };
    return new int[] { point.X, point.Y };
  }
}
"@
try { [M1UiWin32]::SetThreadDpiAwarenessContext([M1UiWin32]::PER_MONITOR_AWARE_V2) | Out-Null } catch { }

$script:UiaLoaded = $false
function Load-Uia {
  if (-not $script:UiaLoaded) {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $script:UiaLoaded = $true
  }
}

function Get-RectInfo($rect) {
  $x = 0; $y = 0; $width = 0; $height = 0
  if (-not $rect.IsEmpty -and -not [double]::IsInfinity($rect.X) -and -not [double]::IsNaN($rect.X) -and -not [double]::IsInfinity($rect.Y) -and -not [double]::IsNaN($rect.Y) -and -not [double]::IsInfinity($rect.Width) -and -not [double]::IsNaN($rect.Width) -and -not [double]::IsInfinity($rect.Height) -and -not [double]::IsNaN($rect.Height)) {
    $x = [int]$rect.X; $y = [int]$rect.Y
    $width = [int]$rect.Width; $height = [int]$rect.Height
  }
  return @{ x = $x; y = $y; width = $width; height = $height }
}

function Get-Elements([System.Windows.Automation.AutomationElement]$Root, [bool]$IncludeEmpty = $false) {
  Load-Uia
  $rows = @()
  try {
    $found = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($element in $found) {
      $elementName = $element.Current.Name
      $automationId = $element.Current.AutomationId
      $controlType = ($element.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
      if (-not $IncludeEmpty -and [string]::IsNullOrWhiteSpace($elementName)) { continue }
      $box = Get-RectInfo $element.Current.BoundingRectangle
      $x = $box.x; $y = $box.y; $width = $box.width; $height = $box.height
      $rows += @{
        name = $elementName
        automationId = $automationId
        className = $element.Current.ClassName
        role = $controlType
        enabled = [bool]$element.Current.IsEnabled
        offscreen = [bool]$element.Current.IsOffscreen
        x = $x; y = $y; width = $width; height = $height
      }
    }
  } catch {
    $rows += @{ name = ''; role = 'error'; error = "$($_.Exception.Message)" }
  }
  return $rows
}

function Find-Element([System.Windows.Automation.AutomationElement]$Root, [string]$ElementName, [int]$Index = 0) {
  Load-Uia
  $matches = @()
  $found = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($element in $found) {
    if ($element.Current.Name -eq $ElementName) { $matches += $element }
  }
  return $matches | Select-Object -Skip $Index -First 1
}

function Invoke-Named([System.Windows.Automation.AutomationElement]$Root, [string]$ElementName, [int]$Index = 0) {
  $element = Find-Element $Root $ElementName $Index
  if ($null -eq $element) { throw "Element '$ElementName' was not found." }
  $pattern = $null
  if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    $pattern.Invoke()
    return $true
  }
  if ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
    $pattern.Select()
    return $true
  }
  $rect = $element.Current.BoundingRectangle
  if (-not $rect.IsEmpty) {
    [M1UiWin32]::Click([int]($rect.X + $rect.Width / 2), [int]($rect.Y + $rect.Height / 2))
    return $true
  }
  throw "Element '$ElementName' cannot be invoked."
}

function Close-FromUiaPattern($pattern) {
  if ($null -ne $pattern) { $pattern.Close() }
}

function Get-TrayRoot {
  Load-Uia
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Shell_TrayWnd')
  $tray = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $condition)
  if ($null -eq $tray) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ClassNameProperty, 'NotifyIconOverflowWindow')
    $tray = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $condition)
  }
  return $tray
}

switch ($Action) {
  'foreground' {
    $hwnd = [M1UiWin32]::GetForegroundWindow()
    [uint32]$ownerPid = 0
    [M1UiWin32]::GetWindowThreadProcessId($hwnd, [ref]$ownerPid) | Out-Null
    $builder = [System.Text.StringBuilder]::new(512)
    [M1UiWin32]::GetWindowText($hwnd, $builder, $builder.Capacity) | Out-Null
    $processName = ''
    try { $processName = (Get-Process -Id ([int]$ownerPid) -ErrorAction Stop).ProcessName } catch { }
    ConvertTo-Json -InputObject @{ hwnd = [long]$hwnd; processId = [int]$ownerPid; process = $processName; title = $builder.ToString() } -Compress
  }
  'windows' {
    $rows = @()
    foreach ($record in [M1UiWin32]::Windows([uint32]$ProcessId)) {
      $rows += @{
        hwnd = $record.hwnd; title = $record.title
        x = $record.x; y = $record.y; width = $record.width; height = $record.height
      }
    }
    ConvertTo-Json -InputObject @{ windows = @($rows) } -Depth 6 -Compress
  }
  'elements' {
    Load-Uia
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$Hwnd))
    $elements = @(Get-Elements $root)
    ConvertTo-Json -InputObject @{ elements = @($elements) } -Depth 6 -Compress
  }
  'invoke' {
    Load-Uia
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$Hwnd))
    $ok = Invoke-Named $root $Name
    ConvertTo-Json -InputObject @{ invoked = $ok; name = $Name } -Compress
  }
  'setvalue' {
    Load-Uia
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$Hwnd))
    $element = $null
    $pattern = $null
    foreach ($candidate in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
      if ($candidate.Current.Name -eq $Name) {
        $foundPattern = $null
        if ($candidate.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$foundPattern)) {
          $element = $candidate
          $pattern = $foundPattern
          break
        }
      }
    }
    if ($null -eq $element) { throw "Element '$Name' with a ValuePattern was not found." }
    $pattern.SetValue($Value)
    ConvertTo-Json -InputObject @{ set = $true; name = $Name } -Compress
  }
  'keychord' {
    # Ctrl+Alt+Shift+S, the desktop stop shortcut.
    [M1UiWin32]::KeyDown(0x11)
    Start-Sleep -Milliseconds 40
    [M1UiWin32]::KeyDown(0x12)
    Start-Sleep -Milliseconds 40
    [M1UiWin32]::KeyDown(0x10)
    Start-Sleep -Milliseconds 40
    [M1UiWin32]::KeyDown(0x53)
    Start-Sleep -Milliseconds 60
    [M1UiWin32]::KeyUp(0x53)
    [M1UiWin32]::KeyUp(0x10)
    [M1UiWin32]::KeyUp(0x12)
    [M1UiWin32]::KeyUp(0x11)
    ConvertTo-Json -InputObject @{ sent = 'Ctrl+Alt+Shift+S' } -Compress
  }
  'key' {
    $vk = [byte][int]$Value
    [M1UiWin32]::KeyDown($vk)
    Start-Sleep -Milliseconds 50
    [M1UiWin32]::KeyUp($vk)
    ConvertTo-Json -InputObject @{ sent = [int]$vk } -Compress
  }
  'doubleescape' {
    [M1UiWin32]::KeyDown(0x1B)
    Start-Sleep -Milliseconds 40
    [M1UiWin32]::KeyUp(0x1B)
    Start-Sleep -Milliseconds 160
    [M1UiWin32]::KeyDown(0x1B)
    Start-Sleep -Milliseconds 40
    [M1UiWin32]::KeyUp(0x1B)
    ConvertTo-Json -InputObject @{ sent = 'Escape x2' } -Compress
  }
  'click' {
    [M1UiWin32]::Click($X, $Y)
    ConvertTo-Json -InputObject @{ clicked = @{ x = $X; y = $Y } } -Compress
  }
  'tray-windows' {
    $root = Get-TrayRoot
    if ($null -eq $root) { ConvertTo-Json -InputObject @{ windows = @() } -Compress; break }
    $elements = @(Get-Elements $root $true)
    $windows = @()
    foreach ($row in $elements) {
      if ($row.role -eq 'Window') { $windows += $row }
    }
    ConvertTo-Json -InputObject @{ windows = @($windows); all = @($elements) } -Depth 6 -Compress
  }
  'tray-elements' {
    $root = Get-TrayRoot
    if ($null -eq $root) { ConvertTo-Json -InputObject @{ elements = @() } -Compress; break }
    $elements = @(Get-Elements $root $true)
    ConvertTo-Json -InputObject @{ elements = @($elements) } -Depth 6 -Compress
  }
  'tray-stop' {
    Load-Uia
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $taskbar = Get-TrayRoot
    $iconCondition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'NotifyItemIcon')
    $icon = $null
    if ($null -ne $taskbar) {
      foreach ($candidate in $taskbar.FindAll([System.Windows.Automation.TreeScope]::Descendants, $iconCondition)) {
        if ($candidate.Current.Name -like '*Journey Desktop*') { $icon = $candidate; break }
      }
      if ($null -eq $icon) {
        $nameCondition = [System.Windows.Automation.PropertyCondition]::new(
          [System.Windows.Automation.AutomationElement]::NameProperty, 'Show Hidden Icons')
        $openButton = $taskbar.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $nameCondition)
        if ($null -ne $openButton) {
          $pattern = $null
          if ($openButton.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
            $pattern.Invoke()
          } else {
            $rect = $openButton.Current.BoundingRectangle
            [M1UiWin32]::Click([int]($rect.X + $rect.Width / 2), [int]($rect.Y + $rect.Height / 2))
          }
          Start-Sleep -Milliseconds 600
        }
      }
    }
    if ($null -eq $icon) {
      foreach ($candidate in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $iconCondition)) {
        if ($candidate.Current.Name -like '*Journey Desktop*') { $icon = $candidate; break }
      }
    }
    if ($null -eq $icon) { throw 'The Journey Desktop tray icon was not found.' }
    $box = Get-RectInfo $icon.Current.BoundingRectangle
    [M1UiWin32]::RightClick([int]($box.x + $box.width / 2), [int]($box.y + $box.height / 2))
    $stopCondition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::NameProperty, 'Stop agent')
    $stopItem = $null
    $deadline = [DateTime]::UtcNow.AddMilliseconds(3000)
    while ($null -eq $stopItem -and [DateTime]::UtcNow -lt $deadline) {
      Start-Sleep -Milliseconds 200
      try {
        $stopItem = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $stopCondition)
      } catch { }
    }
    if ($null -eq $stopItem) {
      $cursor = [M1UiWin32]::Cursor()
      throw "The Stop agent tray menu item was not found. icon=$($box.x),$($box.y),$($box.width),$($box.height) cursor=$($cursor[0]),$($cursor[1])"
    }
    $invoked = $false
    $pattern = $null
    if ($stopItem.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
      $pattern.Invoke(); $invoked = $true
    } else {
      $itemBox = Get-RectInfo $stopItem.Current.BoundingRectangle
      [M1UiWin32]::Click([int]($itemBox.x + $itemBox.width / 2), [int]($itemBox.y + $itemBox.height / 2))
      $invoked = $true
    }
    ConvertTo-Json -InputObject @{ stopped = $invoked; icon = @{ x = $box.x; y = $box.y; width = $box.width; height = $box.height } } -Compress
  }
  'tray-probe' {
    Load-Uia
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $taskbar = Get-TrayRoot
    $opened = $false
    if ($null -ne $taskbar) {
      $openButton = Find-Element $taskbar 'Show Hidden Icons'
      if ($null -ne $openButton) {
        $pattern = $null
        if ($openButton.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
          $pattern.Invoke(); $opened = $true
        } else {
          $rect = $openButton.Current.BoundingRectangle
          [M1UiWin32]::Click([int]($rect.X + $rect.Width / 2), [int]($rect.Y + $rect.Height / 2))
          $opened = $true
        }
      }
    }
    Start-Sleep -Milliseconds 800
    $wins = @()
    foreach ($child in $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
      $box = Get-RectInfo $child.Current.BoundingRectangle
      $wins += @{
        name = $child.Current.Name
        className = $child.Current.ClassName
        role = ($child.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
        x = $box.x; y = $box.y; width = $box.width; height = $box.height
      }
    }
    $journey = @()
    foreach ($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
      if ($element.Current.Name -like '*Journey*') {
        $box = Get-RectInfo $element.Current.BoundingRectangle
        $journey += @{
          name = $element.Current.Name
          automationId = $element.Current.AutomationId
          className = $element.Current.ClassName
          role = ($element.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
          x = $box.x; y = $box.y; width = $box.width; height = $box.height
        }
      }
    }
    ConvertTo-Json -InputObject @{ opened = $opened; windows = @($wins); journey = @($journey) } -Depth 6 -Compress
  }
  'tray-invoke' {
    $root = Get-TrayRoot
    if ($null -eq $root) { throw 'The taskbar was not found.' }
    $ok = Invoke-Named $root $Name
    ConvertTo-Json -InputObject @{ invoked = $ok; name = $Name } -Compress
  }
}
