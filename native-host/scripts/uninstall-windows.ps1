$ErrorActionPreference = "Stop"
$HostName = "com.symudo.blockclip"

$RegKeys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Chromium\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Vivaldi\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Opera Software\Opera Stable\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
)

foreach ($regKey in $RegKeys) {
  if (Test-Path $regKey) {
    Remove-Item -Path $regKey -Recurse -Force
    Write-Host "[REMOVED] $regKey" -ForegroundColor Yellow
  }
}

$InstallDir = Join-Path $env:LOCALAPPDATA "BlockClip\native-host"
if (Test-Path $InstallDir) {
  Remove-Item -Path $InstallDir -Recurse -Force
  Write-Host "[REMOVED] $InstallDir" -ForegroundColor Yellow
}

Write-Host "[OK] BlockClip Native Messaging Host uninstalled." -ForegroundColor Green
