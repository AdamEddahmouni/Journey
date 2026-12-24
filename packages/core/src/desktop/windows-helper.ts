/**
 * The Windows helper, kept as a string so it ships with the package without a
 * build-time asset copy. It is plain PowerShell plus Add-Type C#: no third
 * party code, no admin rights, and it never touches the secure desktop.
 *
 * It runs as a line-oriented server: the C# block compiles once at startup,
 * then each stdin line is one JSON request and each reply is one JSON line on
 * stdout, flushed immediately. That keeps the per-call cost to the command
 * itself instead of a PowerShell start plus a compile.
 */
export const WINDOWS_HELPER = String.raw`
$ErrorActionPreference = 'Stop'
try {
  [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
  # Keep the host's default encoding if it refuses the change.
}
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
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern bool SetThreadDpiAwarenessContext(IntPtr context);
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  public static readonly IntPtr PER_MONITOR_AWARE_V2 = new IntPtr(-4);
  // The window rectangle in physical pixels, or null when it is minimized, unavailable or empty.
  public static long[] WindowBounds(IntPtr hwnd) {
    RECT rect;
    if (IsIconic(hwnd)) return null;
    if (!GetWindowRect(hwnd, out rect)) return null;
    int width = rect.Right - rect.Left;
    int height = rect.Bottom - rect.Top;
    if (width <= 0 || height <= 0) return null;
    return new long[] { rect.Left, rect.Top, width, height };
  }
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
# Keep the helper in physical pixels, so capture bounds and pointer coordinates
# share the same space and need no DPI conversion later.
try { [AgentWin32]::SetThreadDpiAwarenessContext([AgentWin32]::PER_MONITOR_AWARE_V2) | Out-Null } catch { }

# The physical virtual desktop rectangle: the bounds both capture paths report.
function Get-VirtualDesktopBounds {
  @{
    x      = [AgentWin32]::GetSystemMetrics(76)
    y      = [AgentWin32]::GetSystemMetrics(77)
    width  = [AgentWin32]::GetSystemMetrics(78)
    height = [AgentWin32]::GetSystemMetrics(79)
  }
}

# Dispatch one request. Every command keeps the behaviour of the one-shot
# script this replaced; only how it is invoked has changed.
function Invoke-Helper([string]$Command, [string[]]$HelperArgs) {
  switch ($Command) {
    'windows' {
      $foreground = [AgentWin32]::GetForegroundWindow().ToInt64()
      $list = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object {
        $hwnd = $_.MainWindowHandle
        # The helper is per-monitor DPI aware, so GetWindowRect returns physical pixels.
        $box = [AgentWin32]::WindowBounds($hwnd)
        $bounds = if ($null -ne $box) { @{ x = [int]$box[0]; y = [int]$box[1]; width = [int]$box[2]; height = [int]$box[3] } } else { $null }
        [pscustomobject]@{
          hwnd       = $hwnd.ToInt64()
          app        = "$($_.ProcessName).exe"
          title      = $_.MainWindowTitle
          foreground = ($hwnd.ToInt64() -eq $foreground)
          bounds     = $bounds
        }
      }
      return @($list)
    }
    'uia' {
      # uia <name> [role] [app]: find a UI Automation element by name and role.
      try {
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
        $name = $HelperArgs[0]
        $role = $HelperArgs[1]
        $app = $HelperArgs[2]
        $desktop = [System.Windows.Automation.AutomationElement]::RootElement
        $roots = @()
        if ($app) {
          $processName = [System.IO.Path]::GetFileNameWithoutExtension($app)
          foreach ($process in @(Get-Process -Name $processName -ErrorAction SilentlyContinue)) {
            $byProcess = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $process.Id)
            foreach ($window in $desktop.FindAll([System.Windows.Automation.TreeScope]::Children, $byProcess)) {
              $roots += $window
            }
          }
          if ($roots.Count -eq 0) {
            return @{ found = $false }
          }
        } else {
          $foreground = [AgentWin32]::GetForegroundWindow()
          if ($foreground.ToInt64() -ne 0) {
            $roots += [System.Windows.Automation.AutomationElement]::FromHandle($foreground)
          } else {
            $roots += $desktop
          }
        }
        $roleMap = @{
          'button'      = [System.Windows.Automation.ControlType]::Button
          'checkbox'    = [System.Windows.Automation.ControlType]::CheckBox
          'combobox'    = [System.Windows.Automation.ControlType]::ComboBox
          'edit'        = [System.Windows.Automation.ControlType]::Edit
          'hyperlink'   = [System.Windows.Automation.ControlType]::Hyperlink
          'link'        = [System.Windows.Automation.ControlType]::Hyperlink
          'list'        = [System.Windows.Automation.ControlType]::List
          'listitem'    = [System.Windows.Automation.ControlType]::ListItem
          'menu'        = [System.Windows.Automation.ControlType]::Menu
          'menuitem'    = [System.Windows.Automation.ControlType]::MenuItem
          'radio'       = [System.Windows.Automation.ControlType]::RadioButton
          'radiobutton' = [System.Windows.Automation.ControlType]::RadioButton
          'slider'      = [System.Windows.Automation.ControlType]::Slider
          'spinner'     = [System.Windows.Automation.ControlType]::Spinner
          'tab'         = [System.Windows.Automation.ControlType]::Tab
          'tabitem'     = [System.Windows.Automation.ControlType]::TabItem
          'text'        = [System.Windows.Automation.ControlType]::Text
          'textbox'     = [System.Windows.Automation.ControlType]::Edit
          'toolbar'     = [System.Windows.Automation.ControlType]::ToolBar
          'tree'        = [System.Windows.Automation.ControlType]::Tree
          'treeitem'    = [System.Windows.Automation.ControlType]::TreeItem
          'window'      = [System.Windows.Automation.ControlType]::Window
        }
        $conditions = @()
        $conditions += [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $name)
        if ($role) {
          $controlType = $roleMap[$role.ToLowerInvariant()]
          if ($controlType) {
            $conditions += [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $controlType)
          }
        }
        $condition = if ($conditions.Count -eq 1) {
          $conditions[0]
        } else {
          [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]$conditions)
        }
        $hit = $null
        foreach ($root in $roots) {
          $hit = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
          if ($hit) { break }
        }
        if ($hit) {
          $rect = $hit.Current.BoundingRectangle
          $x = 0; $y = 0; $width = 0; $height = 0
          if (-not $rect.IsEmpty) {
            $x = [int]$rect.X; $y = [int]$rect.Y
            $width = [int]$rect.Width; $height = [int]$rect.Height
          }
          return @{
            found  = $true
            name   = $hit.Current.Name
            role   = ($hit.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
            x      = $x
            y      = $y
            width  = $width
            height = $height
          }
        } else {
          return @{ found = $false }
        }
      } catch {
        return @{ found = $false; error = "$($_.Exception.Message)" }
      }
    }
  'uia-tree' {
    # uia-tree [hwnd] [budgetMs]: dump one window's UI Automation tree.
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $refs = @(
      [System.Windows.Automation.AutomationElement].Assembly.Location
      [System.Windows.Automation.ControlType].Assembly.Location
      [System.Windows.Rect].Assembly.Location
    )
    $uiaCode = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Windows.Automation;

public class AgentUiaBounds {
  public int x { get; set; }
  public int y { get; set; }
  public int width { get; set; }
  public int height { get; set; }
}

public class AgentUiaNode {
  public string role { get; set; }
  public string name { get; set; }
  public string value { get; set; }
  public AgentUiaBounds bounds { get; set; }
  public bool enabled { get; set; }
  public bool focused { get; set; }
  public bool offscreen { get; set; }
  public string automationId { get; set; }
  public List<AgentUiaNode> children { get; set; }
  public AgentUiaNode() { children = new List<AgentUiaNode>(); }
}

public class AgentUia {
  private readonly int maxDepth;
  private readonly int maxNodes;
  private readonly int budgetMs;
  private readonly Stopwatch clock = new Stopwatch();
  private int count;

  public AgentUia(int maxDepth, int maxNodes, int budgetMs) {
    this.maxDepth = maxDepth;
    this.maxNodes = maxNodes;
    this.budgetMs = budgetMs;
  }

  public bool Truncated { get; private set; }

  private static int Pixels(double value) {
    if (double.IsNaN(value) || double.IsInfinity(value)) return 0;
    return (int)Math.Round(value);
  }

  private bool Exhausted() {
    if (count >= maxNodes || clock.ElapsedMilliseconds > budgetMs) {
      Truncated = true;
      return true;
    }
    return false;
  }

  public AgentUiaNode Walk(IntPtr hwnd) {
    AutomationElement root = AutomationElement.FromHandle(hwnd);
    if (root == null) return null;
    var cache = new CacheRequest();
    cache.Add(AutomationElement.NameProperty);
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
    cache.Add(AutomationElement.IsEnabledProperty);
    cache.Add(AutomationElement.HasKeyboardFocusProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    cache.Add(AutomationElement.AutomationIdProperty);
    cache.Add(ValuePattern.ValueProperty);
    cache.TreeFilter = Automation.ControlViewCondition;
    clock.Start();
    using (cache.Activate()) {
      return Read(root, 0);
    }
  }

  private AgentUiaNode Read(AutomationElement element, int depth) {
    if (Exhausted()) return null;
    count++;
    AutomationElement.AutomationElementInformation info;
    try { info = element.Cached; } catch (Exception) { return null; }
    var node = new AgentUiaNode();
    node.role = info.ControlType == null ? "Unknown" : info.ControlType.ProgrammaticName.Replace("ControlType.", "");
    node.name = info.Name == null ? "" : info.Name;
    node.enabled = info.IsEnabled;
    node.focused = info.HasKeyboardFocus;
    node.offscreen = info.IsOffscreen;
    node.automationId = info.AutomationId == null ? "" : info.AutomationId;
    System.Windows.Rect rect = info.BoundingRectangle;
    node.bounds = new AgentUiaBounds();
    node.bounds.x = Pixels(rect.X);
    node.bounds.y = Pixels(rect.Y);
    node.bounds.width = Math.Max(0, Pixels(rect.Width));
    node.bounds.height = Math.Max(0, Pixels(rect.Height));
    try {
      var value = (ValuePattern)element.GetCachedPattern(ValuePattern.Pattern);
      if (value != null) node.value = value.Cached.Value;
    } catch (Exception) { }
    if (depth >= maxDepth) return node;
    TreeWalker walker = TreeWalker.ControlViewWalker;
    AutomationElement child;
    try { child = walker.GetFirstChild(element); } catch (Exception) { return node; }
    while (child != null) {
      if (Exhausted()) break;
      AgentUiaNode parsed = Read(child, depth + 1);
      if (parsed != null) node.children.Add(parsed);
      try { child = walker.GetNextSibling(child); } catch (Exception) { break; }
    }
    return node;
  }
}
"@
    Add-Type -TypeDefinition $uiaCode -ReferencedAssemblies $refs
    $hwnd = if ($HelperArgs[0]) { [IntPtr]([long]$HelperArgs[0]) } else { [AgentWin32]::GetForegroundWindow() }
    $budget = if ($HelperArgs[1]) { [int]$HelperArgs[1] } else { 2000 }
    $reader = [AgentUia]::new(8, 500, $budget)
    $tree = $reader.Walk($hwnd)
    try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
    if ($null -eq $tree) {
      return @{ nodes = @(); truncated = $false }
    } else {
      return @{ nodes = @($tree); truncated = $reader.Truncated }
    }
  }
    'focus' {
      $hwnd = [IntPtr]([long]$HelperArgs[0])
      $ok = [AgentWin32]::Focus($hwnd)
      return @{ focused = $ok; hwnd = $hwnd.ToInt64(); foreground = [AgentWin32]::GetForegroundWindow().ToInt64() }
    }
    'close' {
      $hwnd = [IntPtr]([long]$HelperArgs[0])
      $ok = [AgentWin32]::PostMessage($hwnd, [AgentWin32]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
      return @{ closed = $ok }
    }
    'click' {
      $x = [int]$HelperArgs[0]; $y = [int]$HelperArgs[1]
      $button = if ($HelperArgs[2]) { $HelperArgs[2] } else { 'left' }
      [AgentWin32]::SetCursorPos($x, $y) | Out-Null
      switch ($button) {
        'right'  { $down = [AgentWin32]::RIGHTDOWN; $up = [AgentWin32]::RIGHTUP }
        'middle' { $down = [AgentWin32]::MIDDLEDOWN; $up = [AgentWin32]::MIDDLEUP }
        default  { $down = [AgentWin32]::LEFTDOWN; $up = [AgentWin32]::LEFTUP }
      }
      [AgentWin32]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
      [AgentWin32]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
      return @{ clicked = @{ x = $x; y = $y; button = $button } }
    }
    'move' {
      [AgentWin32]::SetCursorPos([int]$HelperArgs[0], [int]$HelperArgs[1]) | Out-Null
      return @{ moved = @{ x = [int]$HelperArgs[0]; y = [int]$HelperArgs[1] } }
    }
    'drag' {
      [AgentWin32]::SetCursorPos([int]$HelperArgs[0], [int]$HelperArgs[1]) | Out-Null
      [AgentWin32]::mouse_event([AgentWin32]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 100
      [AgentWin32]::SetCursorPos([int]$HelperArgs[2], [int]$HelperArgs[1]) | Out-Null
      [AgentWin32]::mouse_event([AgentWin32]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
      return @{ dragged = $true }
    }
    'scroll' {
      [AgentWin32]::SetCursorPos([int]$HelperArgs[0], [int]$HelperArgs[1]) | Out-Null
      [AgentWin32]::mouse_event([AgentWin32]::WHEEL, 0, 0, [uint32]([int]$HelperArgs[2] -band 0xffffffff), [UIntPtr]::Zero)
      return @{ scrolled = [int]$HelperArgs[2] }
    }
    'type' {
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.SendKeys]::SendWait($HelperArgs[0])
      return @{ typed = $true }
    }
    'capture' {
      $out = $HelperArgs[0]
      $method = 'gdi'
      $bounds = $null
      $hasDdagrab = $false
      try { $hasDdagrab = ((& ffmpeg -hide_banner -filters 2>$null | Out-String) -match 'ddagrab') } catch { $hasDdagrab = $false }
      if ($hasDdagrab) {
        & ffmpeg -hide_banner -loglevel error -f lavfi -i "ddagrab=framerate=5" -vf "hwdownload,format=bgra" -frames:v 1 -update 1 -y $out
        if ($LASTEXITCODE -eq 0 -and (Test-Path $out)) {
          $method = 'ddagrab'
          # Desktop Duplication returns the whole virtual desktop at physical resolution.
          $bounds = Get-VirtualDesktopBounds
        }
      }
      if ($null -eq $bounds) {
        Add-Type -AssemblyName System.Drawing
        # The GDI fallback captures the whole virtual desktop, including
        # monitors left of or above the primary one. The shared bounds are
        # physical virtual-screen pixels, the same metrics DDGrab reports.
        $bounds = Get-VirtualDesktopBounds
        $bmp = New-Object System.Drawing.Bitmap $bounds.width, $bounds.height
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($bounds.x, $bounds.y, 0, 0, $bmp.Size)
        $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
        $g.Dispose(); $bmp.Dispose()
      }
      Add-Type -AssemblyName System.Drawing
      $img = [System.Drawing.Image]::FromFile($out)
      $frame = @{ width = $img.Width; height = $img.Height }
      $img.Dispose()
      return @{ captured = $out; method = $method; bounds = $bounds; frame = $frame }
    }
    'launch' {
      $p = Start-Process $HelperArgs[0] -PassThru
      return @{ launched = $HelperArgs[0]; pid = $p.Id }
    }
    default { throw "Unknown command '$Command'" }
  }
}

while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $id = $null
  try {
    $request = $line | ConvertFrom-Json
    $id = [string]$request.id
    $command = [string]$request.command
    $helperArgs = @()
    if ($null -ne $request.args) {
      $helperArgs = @($request.args | ForEach-Object { [string]$_ })
    }
    $output = Invoke-Helper $command $helperArgs
    if ($null -eq $output) { $output = @() }
    $reply = @{ id = $id; ok = $true; output = $output } | ConvertTo-Json -Compress -Depth 32
  } catch {
    $reply = @{ id = $id; ok = $false; error = "$($_.Exception.Message)" } | ConvertTo-Json -Compress -Depth 32
  }
  [Console]::Out.WriteLine($reply)
  [Console]::Out.Flush()
}
`;
