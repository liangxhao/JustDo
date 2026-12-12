param(
  [Parameter(Mandatory=$true)][string]$Source,
  [Parameter(Mandatory=$true)][string]$Output
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Bitmap]::FromFile($Source)
$writer = [System.IO.BinaryWriter]::new([System.IO.File]::Create($Output))
try {
  $sizes = 16, 24, 32, 48, 64, 128, 256
  $writer.Write([uint16]0)
  $writer.Write([uint16]1)
  $writer.Write([uint16]$sizes.Count)
  $offset = 6 + 16 * $sizes.Count
  $frames = [System.Collections.Generic.List[byte[]]]::new()
  foreach ($size in $sizes) {
    $bitmap = [System.Drawing.Bitmap]::new($image, $size, $size)
    $stream = [System.IO.MemoryStream]::new()
    $icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
    try {
      $icon.Save($stream)
      $bytes = $stream.ToArray()
      $length = $bytes.Length - 22
      $writer.Write($bytes, 6, 8)
      $writer.Write([int]$length)
      $writer.Write([int]$offset)
      $offset += $length
      $frames.Add($bytes)
    } finally {
      $icon.Dispose()
      $stream.Dispose()
      $bitmap.Dispose()
    }
  }
  foreach ($frame in $frames) { $writer.Write($frame, 22, $frame.Length - 22) }
} finally {
  $writer.Dispose()
  $image.Dispose()
}
