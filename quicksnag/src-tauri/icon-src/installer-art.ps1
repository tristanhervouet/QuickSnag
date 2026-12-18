param([string]$OutDir, [string]$IconPath)
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

function RoundRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}
function Hq($g) {
  $g.SmoothingMode = 'AntiAlias'
  $g.InterpolationMode = 'HighQualityBicubic'
  $g.PixelOffsetMode = 'HighQuality'
  $g.TextRenderingHint = 'AntiAliasGridFit'
}

$img = [System.Drawing.Image]::FromFile($IconPath)
$teal = [System.Drawing.Color]::FromArgb(15, 118, 110)
$tealDark = [System.Drawing.Color]::FromArgb(11, 84, 79)

# ---- Sidebar 164x314 ----
$W = 164; $H = 314
$bmp = New-Object System.Drawing.Bitmap $W, $H, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [System.Drawing.Graphics]::FromImage($bmp); Hq $g
$grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point 0, $H), $teal, $tealDark
$g.FillRectangle($grad, 0, 0, $W, $H)
# soft arc in the lower part
$arc = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(28, 255, 255, 255))
$g.FillEllipse($arc, -90, 150, 344, 300)

# white tile with the icon
$tile = 92; $tx = ($W - $tile) / 2; $ty = 72
$shadow = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(45, 0, 0, 0))
$g.FillPath($shadow, (RoundRect ($tx + 1) ($ty + 4) $tile $tile 22))
$g.FillPath([System.Drawing.Brushes]::White, (RoundRect $tx $ty $tile $tile 22))
$is = 72; $g.DrawImage($img, [int](($W - $is) / 2), [int]($ty + ($tile - $is) / 2), $is, $is)

$sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'
$f1 = New-Object System.Drawing.Font 'Segoe UI', 17, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$f2 = New-Object System.Drawing.Font 'Segoe UI', 11, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('QuickSnag', $f1, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0, 176, $W, 26), $sf)
$sub = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(225, 255, 255, 255))
$g.DrawString('Screenshots, GIF & video', $f2, $sub, (New-Object System.Drawing.RectangleF 0, 204, $W, 18), $sf)
$g.Dispose()
$bmp.Save((Join-Path $OutDir 'sidebar.bmp'), [System.Drawing.Imaging.ImageFormat]::Bmp); $bmp.Dispose()

# ---- Header 150x57 ----
$W = 150; $H = 57
$bmp = New-Object System.Drawing.Bitmap $W, $H, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [System.Drawing.Graphics]::FromImage($bmp); Hq $g
$g.Clear([System.Drawing.Color]::White)
$is = 40; $g.DrawImage($img, $W - $is - 8, 5, $is, $is)
$g.FillRectangle((New-Object System.Drawing.SolidBrush $teal), 0, $H - 4, $W, 4)
$g.Dispose()
$bmp.Save((Join-Path $OutDir 'header.bmp'), [System.Drawing.Imaging.ImageFormat]::Bmp); $bmp.Dispose()
$img.Dispose()
"ok"
