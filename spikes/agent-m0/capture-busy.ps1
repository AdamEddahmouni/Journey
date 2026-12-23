Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
function Save-Frame($name) {
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $bmp.Save((Join-Path $PSScriptRoot "frames/$name.bmp"), [System.Drawing.Imaging.ImageFormat]::Bmp)
  $g.Dispose()
  $bmp.Dispose()
}
Save-Frame 'busy1'
$form = New-Object System.Windows.Forms.Form
$form.Text = 'delta probe'
$form.Width = 500
$form.Height = 400
$form.BackColor = 'Red'
$form.Show()
[System.Windows.Forms.Application]::DoEvents()
Start-Sleep -Milliseconds 500
[System.Windows.Forms.Application]::DoEvents()
Save-Frame 'busy2'
$form.Close()
"frames/busy1.bmp and frames/busy2.bmp written"
