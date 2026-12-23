<#
.SYNOPSIS
  Registers the BlockClip zero-network Native Messaging Host on Windows (HKCU, no Admin required)
  and runs an immediate binary ping/pong self-test.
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
  throw "Could not find blockclip-host.cjs. Please run 'pnpm run build:host' first or run inside the downloaded native-host folder."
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
$NodePath = (Resolve-Path $NodePath).Path
$NodeVer = & $NodePath -v 2>&1
Write-Host "[INFO] Node.js: $NodePath ($NodeVer)" -ForegroundColor Cyan

$InstallDir = Join-Path $env:LOCALAPPDATA "BlockClip\native-host"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$InstalledScript = Join-Path $InstallDir "blockclip-host.cjs"
if ($HostScript -ne $InstalledScript) {
  Copy-Item -Force -Path $HostScript -Destination $InstalledScript
}

# Use %~dp0 so Chinese/non-ASCII Windows usernames NEVER get garbled by cmd.exe GBK/CP936!
# Also write .bat using system ANSI encoding so even non-ASCII NodePath works under cmd.exe.
$LauncherPath = Join-Path $InstallDir "blockclip-host.bat"
$LauncherContent = "@echo off`r`n`"$NodePath`" `"%~dp0blockclip-host.cjs`" %*`r`n"
[System.IO.File]::WriteAllText($LauncherPath, $LauncherContent, [System.Text.Encoding]::Default)

# Also check if cmd.exe AutoRun exists (a common hidden cause of Native Messaging stdout corruption)
foreach ($autoRunKey in @("HKCU:\Software\Microsoft\Command Processor", "HKLM:\Software\Microsoft\Command Processor")) {
  if (Test-Path $autoRunKey) {
    $ar = (Get-ItemProperty -Path $autoRunKey -Name "AutoRun" -ErrorAction SilentlyContinue).AutoRun
    if ($ar) {
      Write-Host "[WARN] Detected cmd.exe AutoRun in $autoRunKey : $ar" -ForegroundColor Yellow
      Write-Host "       If AutoRun prints text to stdout, it can break Native Messaging!" -ForegroundColor Yellow
    }
  }
}

function Normalize-ExtensionId([string]$raw) {
  $s = $raw.Trim().Trim('"').Trim("'").Trim()
  $s = $s -replace '^chrome-extension://', ''
  $s = $s -replace '^extension://', ''
  $s = $s.TrimEnd('/').Trim().ToLowerInvariant()
  return $s
}

$CleanedIds = @()
foreach ($rawId in $ChromeExtensionId) {
  foreach ($part in ($rawId -split ",")) {
    $norm = Normalize-ExtensionId $part
    if ($norm.Length -gt 0) { $CleanedIds += $norm }
  }
}

if ($CleanedIds.Count -eq 0) {
  $promptId = Read-Host "Enter Chromium Extension ID (32 lowercase letters from chrome://extensions, or press Enter for Firefox only)"
  if ($promptId -and $promptId.Trim().Length -gt 0) {
    $CleanedIds += (Normalize-ExtensionId $promptId)
  }
}

foreach ($cid in $CleanedIds) {
  if ($cid -notmatch '^[a-p]{32}$') {
    Write-Host "[WARN] Extension ID '$cid' does not look like a standard 32-char Chromium ID (a-p)." -ForegroundColor Yellow
    Write-Host "       Please copy the exact ID from chrome://extensions or the BlockClip Side Panel." -ForegroundColor Yellow
  }
}

$Utf8NoBom = New-Object System.Text.UTF8Encoding $false

# 1. Register Chromium-based browsers (Chrome / Edge / Brave / Chromium / Vivaldi / Opera)
if ($CleanedIds.Count -gt 0) {
  $AllowedOrigins = @($CleanedIds | ForEach-Object { "chrome-extension://$_/" })
  $ChromeManifestPath = Join-Path $InstallDir "$HostName.chrome.json"
  $ChromeManifestObj = [ordered]@{
    name = $HostName
    description = "BlockClip zero-network local IDE bridge (Chromium)"
    path = $LauncherPath
    type = "stdio"
    allowed_origins = $AllowedOrigins
  }
  [System.IO.File]::WriteAllText($ChromeManifestPath, ($ChromeManifestObj | ConvertTo-Json -Depth 4), $Utf8NoBom)

  $ChromiumRegKeys = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Chromium\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Vivaldi\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Opera Software\Opera Stable\NativeMessagingHosts\$HostName"
  )
  foreach ($regKey in $ChromiumRegKeys) {
    New-Item -Path $regKey -Force | Out-Null
    Set-ItemProperty -Path $regKey -Name "(Default)" -Value $ChromeManifestPath
  }
  Write-Host "[OK] Registered Chromium Native Host for IDs: $($CleanedIds -join ', ')" -ForegroundColor Green
  Write-Host "     Manifest: $ChromeManifestPath" -ForegroundColor DarkGray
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

# 3. Immediate real Native Messaging 4-byte-framed binary self-test via blockclip-host.bat
Write-Host ""
Write-Host "[TEST] Running live Native Messaging binary ping/pong self-test..." -ForegroundColor Cyan
$SelfTestCode = @'
var cp = require('child_process');
var bat = process.argv[1];
var child = cp.spawn(process.env.ComSpec || 'cmd.exe', ['/c', bat], { stdio: ['pipe', 'pipe', 'pipe'] });
var out = Buffer.alloc(0);
var err = '';
child.stdout.on('data', function (d) { out = Buffer.concat([out, d]); });
child.stderr.on('data', function (d) { err += d.toString('utf8'); });
var payload = Buffer.from(JSON.stringify({ id: 'selftest', type: 'ping' }), 'utf8');
var header = Buffer.alloc(4);
header.writeUInt32LE(payload.length, 0);
child.stdin.end(Buffer.concat([header, payload]));
var timer = setTimeout(function () {
  child.kill();
  console.log('SELF_TEST_TIMEOUT (stderr=' + err.trim() + ')');
  process.exit(2);
}, 5000);
child.on('close', function (code) {
  clearTimeout(timer);
  if (out.length < 4) {
    console.log('SELF_TEST_FAIL: no stdout frame (exit=' + code + ')');
    if (err.trim()) console.log('STDERR:\n' + err.trim());
    process.exit(1);
  }
  var len = out.readUInt32LE(0);
  if (len <= 0 || len > 65536 || out.length < 4 + len) {
    console.log('SELF_TEST_FAIL: corrupted stdout header (maybe cmd.exe AutoRun printed text!). Raw prefix: ' + JSON.stringify(out.slice(0, 80).toString('utf8')));
    if (err.trim()) console.log('STDERR:\n' + err.trim());
    process.exit(1);
  }
  var json = JSON.parse(out.slice(4, 4 + len).toString('utf8'));
  if (json.type === 'pong') {
    console.log('SELF_TEST_OK: hostVersion=' + json.hostVersion + ' bridgeDir=' + json.bridgeDir);
    process.exit(0);
  }
  console.log('SELF_TEST_FAIL: unexpected response ' + JSON.stringify(json));
  process.exit(1);
});
'@

$PrevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$TestLines = & $NodePath -e $SelfTestCode $LauncherPath 2>&1
$TestExit = $LASTEXITCODE
$ErrorActionPreference = $PrevEap

$TestOutput = ($TestLines | ForEach-Object { $_.ToString() }) -join "`n"
if ($TestExit -eq 0) {
  Write-Host "[PASS] $TestOutput" -ForegroundColor Green
} else {
  Write-Host "[FAIL] $TestOutput" -ForegroundColor Red
  Write-Host "       Check log: $(Join-Path $InstallDir 'host.log')" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Installed files in: $InstallDir" -ForegroundColor Cyan
Write-Host "Bridge directory:   $(Join-Path $env:LOCALAPPDATA 'BlockClip\bridge')" -ForegroundColor Cyan
Write-Host "Tip: Click 'Reload' on the extension card or click '重新检测' in the BlockClip Side Panel." -ForegroundColor Gray
