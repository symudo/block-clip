<#
.SYNOPSIS
  Registers the BlockClip zero-network Native Messaging Host on Windows (HKCU, no Admin required).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install-windows.ps1 -ChromeExtensionId "abcdefghijklmnopabcdefghijklmnop"
#>
param(
  [string[]]$ChromeExtensionId = @(),
  [string]$FirefoxAddonId = "blockclip-bridge@symudo.github.io",
  [string]$NodePath = ""
)

$ErrorActionPreference = "Stop"

$HostName = "com.symudo.blockclip"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$CandidatePaths = @(
  (Join-Path $ScriptDir "blockclip-host.cjs"),
  (Join-Path (Split-Path -Parent $ScriptDir) "dist\blockclip-host.cjs")
)

$HostScript = $CandidatePaths | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $HostScript) {
  throw "Could not find blockclip-host.cjs. Please run 'pnpm run build:host' first."
}
$HostScript = (Resolve-Path $HostScript).Path

if (-not $NodePath) {
  $NodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $NodeCmd) { $NodeCmd = Get-Command node -ErrorAction SilentlyContinue }
  if (-not $NodeCmd) {
    throw "Node.js not found in PATH. Please install Node.js 18+ or pass -NodePath 'C:\Program Files\nodejs\node.exe'."
  }
  $NodePath = $NodeCmd.Source
}

$InstallDir = Join-Path $env:LOCALAPPDATA "BlockClip\native-host"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$InstalledScript = Join-Path $InstallDir "blockclip-host.cjs"
Copy-Item -Force -Path $HostScript -Destination $InstalledScript

$LauncherPath = Join-Path $InstallDir "blockclip-host.cmd"
$LauncherContent = "@echo off`r`n`"$NodePath`" `"$InstalledScript`" %*`r`n"
[System.IO.File]::WriteAllText($LauncherPath, $LauncherContent, (New-Object System.Text.UTF8Encoding $false))

$CleanedIds = @()
foreach ($rawId in $ChromeExtensionId) {
  foreach ($part in ($rawId -split ",")) {
    $trimmed = $part.Trim()
    if ($trimmed.Length -gt 0) { $CleanedIds += $trimmed }
  }
}

if ($CleanedIds.Count -eq 0) {
  $promptId = Read-Host "Enter Chromium Extension ID (from chrome://extensions, or press Enter to register Firefox only)"
  if ($promptId.Trim().Length -gt 0) {
    $CleanedIds += $promptId.Trim()
  }
}

$Utf8NoBom = New-Object System.Text.UTF8Encoding $false

# 1. Register Chromium-based browsers (Chrome / Edge / Brave)
if ($CleanedIds.Count -gt 0) {
  $AllowedOrigins = $CleanedIds | ForEach-Object { "chrome-extension://$_/" }
  $ChromeManifestPath = Join-Path $InstallDir "$HostName.chrome.json"
  $ChromeManifestObj = [ordered]@{
    name = $HostName
    description = "BlockClip zero-network local IDE bridge (Chromium)"
    path = $LauncherPath
    type = "stdio"
    allowed_origins = @($AllowedOrigins)
  }
  [System.IO.File]::WriteAllText($ChromeManifestPath, ($ChromeManifestObj | ConvertTo-Json -Depth 4), $Utf8NoBom)

  $ChromiumRegKeys = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
  )
  foreach ($regKey in $ChromiumRegKeys) {
    New-Item -Path $regKey -Force | Out-Null
    Set-ItemProperty -Path $regKey -Name "(Default)" -Value $ChromeManifestPath
  }
  Write-Host "[OK] Registered Chromium Native Host for: $($CleanedIds -join ', ')" -ForegroundColor Green
}

# 2. Register Firefox
$FirefoxManifestPath = Join-Path $InstallDir "$HostName.firefox.json"
$FirefoxManifestObj = [ordered]@{
  name = $HostName
  description = "BlockClip zero-network local IDE bridge (Firefox)"
  path = $LauncherPath
  type = "stdio"
  allowed_extensions = @($FirefoxAddonId)
}
[System.IO.File]::WriteAllText($FirefoxManifestPath, ($FirefoxManifestObj | ConvertTo-Json -Depth 4), $Utf8NoBom)

$FirefoxRegKey = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
New-Item -Path $FirefoxRegKey -Force | Out-Null
Set-ItemProperty -Path $FirefoxRegKey -Name "(Default)" -Value $FirefoxManifestPath

Write-Host "[OK] Registered Firefox Native Host ($FirefoxAddonId)" -ForegroundColor Green
Write-Host "Installed files in: $InstallDir" -ForegroundColor Cyan
Write-Host "Bridge directory:   $(Join-Path $env:LOCALAPPDATA 'BlockClip\bridge')" -ForegroundColor Cyan
