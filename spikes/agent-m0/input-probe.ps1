Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Win32 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public const uint LEFTDOWN = 0x0002;
  public const uint LEFTUP = 0x0004;
}
"@
Add-Type -AssemblyName System.Windows.Forms

$file = Join-Path $env:TEMP "journey-spike-$([guid]::NewGuid().ToString('N').Substring(0,8)).txt"
New-Item -ItemType File -Path $file | Out-Null
$np = Start-Process notepad -ArgumentList "`"$file`"" -PassThru
Start-Sleep -Seconds 2
$marker = [System.IO.Path]::GetFileNameWithoutExtension($file)
$wshell = New-Object -ComObject wscript.shell
$wshell.AppActivate($marker) | Out-Null
Start-Sleep -Milliseconds 500

$fg = [Win32]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 256
[Win32]::GetWindowText($fg, $sb, 256) | Out-Null
$title = $sb.ToString()
if ($title -notmatch [regex]::Escape($marker)) {
  throw "The spike Notepad window is not focused (foreground: '$title'); aborting without typing."
}

$rect = New-Object Win32+RECT
[Win32]::GetWindowRect($fg, [ref]$rect) | Out-Null
$x = $rect.Left + 300
$y = $rect.Top + 200
[Win32]::SetCursorPos($x, $y) | Out-Null

$sw = [System.Diagnostics.Stopwatch]::StartNew()
[Win32]::mouse_event([Win32]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
[Win32]::mouse_event([Win32]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
$sw.Stop()
"click-ms $([math]::Round($sw.Elapsed.TotalMilliseconds, 2)) at $x,$y"

$sw2 = [System.Diagnostics.Stopwatch]::StartNew()
[System.Windows.Forms.SendKeys]::SendWait('hello from journey spike')
$sw2.Stop()
"type-ms $([math]::Round($sw2.Elapsed.TotalMilliseconds, 2))"

Start-Sleep -Milliseconds 300
[System.Windows.Forms.SendKeys]::SendWait('^a')
[System.Windows.Forms.SendKeys]::SendWait('{DEL}')
Start-Sleep -Milliseconds 200
[System.Windows.Forms.SendKeys]::SendWait('%{F4}')
Start-Sleep -Milliseconds 500
if (-not $np.HasExited) { $np.WaitForExit(3000) | Out-Null }
Remove-Item $file -ErrorAction SilentlyContinue
"notepad closed, temp file removed"
