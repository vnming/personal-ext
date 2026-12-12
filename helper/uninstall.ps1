# Removes the PMT native messaging host registration (Chrome + Edge, current user).
# -All also deletes helper\bin (yt-dlp.exe, ffmpeg.exe).
param([switch]$All)

$ErrorActionPreference = 'Continue'
$HelperDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$HostName = 'com.pmt.helper'

foreach ($r in @('HKCU:\Software\Google\Chrome\NativeMessagingHosts', 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts')) {
  $k = "$r\$HostName"
  if (Test-Path $k) { Remove-Item -Path $k -Force; Write-Host "Da xoa $k" }
}
foreach ($f in @('host.bat', "$HostName.json")) {
  $p = Join-Path $HelperDir $f
  if (Test-Path $p) { Remove-Item -Force $p; Write-Host "Da xoa $p" }
}
if ($All) {
  $bin = Join-Path $HelperDir 'bin'
  if (Test-Path $bin) { Remove-Item -Recurse -Force $bin; Write-Host "Da xoa $bin" }
}
Write-Host "Xong."
