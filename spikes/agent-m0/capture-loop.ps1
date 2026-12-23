Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
New-Item -ItemType Directory -Force frames | Out-Null
$times = @()
for ($i = 1; $i -le 20; $i++) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $bmp.Save((Join-Path 'frames' ('frame-{0:d4}.png' -f $i)))
  $g.Dispose(); $bmp.Dispose()
  $sw.Stop()
  $times += $sw.ElapsedMilliseconds
  Start-Sleep -Milliseconds 100
}
$times | Measure-Object -Average -Maximum
