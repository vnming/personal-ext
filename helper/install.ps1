# PMT helper installer (Windows, current user only - no admin rights needed).
#  1. Finds Node.js
#  2. Computes the extension ID from extension\manifest.json ("key")
#  3. Downloads yt-dlp.exe and ffmpeg.exe into helper\bin (skipped if already present)
#  4. Writes helper\host.bat and helper\com.pmt.helper.json
#  5. Registers the native messaging host for Chrome and Edge (HKCU)
#  6. Runs a self-test
#
# Usage:  helper\install.cmd            (double-click)
#         powershell -ExecutionPolicy Bypass -File helper\install.ps1 [-SkipDownload] [-ExtensionId <id>]

param(
  [switch]$SkipDownload,
  [string]$ExtensionId
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$HelperDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $HelperDir
$HostName = 'com.pmt.helper'

function Info($m) { Write-Host "  $m" }
function Step($m) { Write-Host ""; Write-Host "== $m" -ForegroundColor Cyan }
function Fail($m) { Write-Host ""; Write-Host "LOI: $m" -ForegroundColor Red; exit 1 }

Write-Host "PMT helper installer" -ForegroundColor Green

# ---------------------------------------------------------------- 1. Node.js
Step "Kiem tra Node.js"
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Fail "Khong tim thay Node.js. Cai ban LTS tu https://nodejs.org roi chay lai." }
$node = $nodeCmd.Source
$nodeVer = & $node --version
Info "Node.js $nodeVer : $node"
if ([int]($nodeVer -replace '^v(\d+).*', '$1') -lt 18) { Fail "Can Node.js 18 tro len." }

# ---------------------------------------------------------------- 2. Extension ID
Step "Tinh ID extension"
if (-not $ExtensionId) {
  $manifestFile = Join-Path $Root 'extension\manifest.json'
  if (-not (Test-Path $manifestFile)) { Fail "Khong thay $manifestFile" }
  $manifest = Get-Content $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $manifest.key) { Fail "manifest.json khong co truong 'key'. Chay: npm run key" }
  $der = [Convert]::FromBase64String($manifest.key)
  $hash = [System.Security.Cryptography.SHA256]::Create().ComputeHash($der)
  $hex = -join ($hash[0..15] | ForEach-Object { $_.ToString('x2') })
  $ExtensionId = -join ($hex.ToCharArray() | ForEach-Object { [char]([Convert]::ToInt32([string]$_, 16) + 97) })
}
if ($ExtensionId -notmatch '^[a-p]{32}$') { Fail "ID extension khong hop le: $ExtensionId" }
Info "ID: $ExtensionId"

# ---------------------------------------------------------------- 3. yt-dlp + ffmpeg
Step "Chuan bi yt-dlp va ffmpeg"
$bin = Join-Path $HelperDir 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Find-Tool($name) {
  $local = Join-Path $bin "$name.exe"
  if (Test-Path $local) { return $local }
  $c = Get-Command $name -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  return $null
}

$ytdlp = Find-Tool 'yt-dlp'
if (-not $ytdlp -and -not $SkipDownload) {
  Info "Dang tai yt-dlp.exe tu GitHub (yt-dlp/yt-dlp) ..."
  $ytdlp = Join-Path $bin 'yt-dlp.exe'
  Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' -OutFile $ytdlp
}
if ($ytdlp) { Info "yt-dlp : $ytdlp" } else { Info "yt-dlp : CHUA CO (bo qua tai)" }

$ffmpeg = Find-Tool 'ffmpeg'
if (-not $ffmpeg -and -not $SkipDownload) {
  Info "Dang tai ffmpeg tu GitHub (BtbN/FFmpeg-Builds, khoang 80-150 MB) ..."
  $zip = Join-Path $env:TEMP 'pmt-ffmpeg.zip'
  $tmp = Join-Path $env:TEMP 'pmt-ffmpeg'
  Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip' -OutFile $zip
  if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
  Expand-Archive -Path $zip -DestinationPath $tmp
  Get-ChildItem -Path $tmp -Recurse -Include 'ffmpeg.exe', 'ffprobe.exe' | ForEach-Object { Copy-Item $_.FullName $bin -Force }
  Remove-Item -Recurse -Force $tmp
  Remove-Item -Force $zip
  $ffmpeg = Find-Tool 'ffmpeg'
}
if ($ffmpeg) { Info "ffmpeg : $ffmpeg" } else { Info "ffmpeg : CHUA CO (bo qua tai)" }

# ---------------------------------------------------------------- 4. host files
Step "Tao host.bat va manifest"
$bat = Join-Path $HelperDir 'host.bat'
$batText = "@echo off`r`n`"$node`" `"%~dp0host.js`" %*`r`n"
[IO.File]::WriteAllText($bat, $batText, [Text.Encoding]::Default)
Info $bat

$hostManifest = Join-Path $HelperDir "$HostName.json"
$obj = [ordered]@{
  name            = $HostName
  description     = 'PMT helper (yt-dlp + ffmpeg)'
  path            = $bat
  type            = 'stdio'
  allowed_origins = @("chrome-extension://$ExtensionId/")
}
[IO.File]::WriteAllText($hostManifest, ($obj | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
Info $hostManifest

# ---------------------------------------------------------------- 5. registry
Step "Dang ky voi Chrome va Edge (HKCU)"
$regRoots = @(
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'
)
foreach ($r in $regRoots) {
  $k = "$r\$HostName"
  New-Item -Path $k -Force -Value $hostManifest | Out-Null
  Info $k
}

# ---------------------------------------------------------------- 6. self-test
Step "Tu kiem tra"
& $node (Join-Path $HelperDir 'selftest.mjs')
if ($LASTEXITCODE -ne 0) { Fail "Tu kiem tra that bai. Xem helper\host.log" }

Write-Host ""
Write-Host "XONG. Mo lai popup PMT (hoac trang Cai dat) va bam 'Kiem tra lai'." -ForegroundColor Green
