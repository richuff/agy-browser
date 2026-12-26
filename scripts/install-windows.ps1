param(
  [string]$ExtensionId = "olfmnonnpfoaddacdnileinknoegcphg",
  [switch]$SkipPluginCopy
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$HostName = "com.richuff.agy_browser"
$StateDir = Join-Path $env:USERPROFILE ".gemini\agy-browser"
$HostDir = Join-Path $StateDir "host"
$HostScript = Join-Path $RepoRoot "host\native-host.mjs"
$NodeExe = (Get-Command node -ErrorAction Stop).Source

New-Item -ItemType Directory -Force -Path $HostDir | Out-Null

# 1. Create Windows batch launcher for Chrome Native Messaging (must not print to stdout)
$LauncherBat = Join-Path $HostDir "agy-browser-host.bat"
$BatContent = "@echo off`r`n`"$NodeExe`" `"$HostScript`"`r`n"
Set-Content -Path $LauncherBat -Value $BatContent -Encoding Ascii -NoNewline

# 2. Generate Native Messaging host manifest JSON
$ManifestPath = Join-Path $HostDir "$HostName.json"
$Template = Get-Content (Join-Path $RepoRoot "host\$HostName.template.json") -Raw -Encoding UTF8
$ManifestJson = $Template.Replace("__HOST_PATH__", ($LauncherBat -replace '\\', '\\')).Replace("__EXTENSION_ID__", $ExtensionId)
[System.IO.File]::WriteAllText($ManifestPath, $ManifestJson, (New-Object System.Text.UTF8Encoding($false)))

# 3. Register in HKCU for Chrome (and Chromium / Edge fallback if desired)
$RegPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
New-Item -Path $RegPath -Force | Out-Null
Set-ItemProperty -Path $RegPath -Name "(default)" -Value $ManifestPath

Write-Host "[ok] Native Messaging Host registered:" -ForegroundColor Green
Write-Host "     Registry : $RegPath"
Write-Host "     Manifest : $ManifestPath"
Write-Host "     Launcher : $LauncherBat"
Write-Host "     Ext ID   : $ExtensionId"

# 4. Copy Antigravity plugin bundle to ~/.gemini/config/plugins/agy-browser
if (-not $SkipPluginCopy) {
  $PluginDest = Join-Path $env:USERPROFILE ".gemini\config\plugins\agy-browser"
  New-Item -ItemType Directory -Force -Path $PluginDest | Out-Null
  Copy-Item (Join-Path $RepoRoot "plugin.json") $PluginDest -Force
  Copy-Item (Join-Path $RepoRoot "mcp_config.json") $PluginDest -Force
  Copy-Item (Join-Path $RepoRoot "mcp-server.mjs") $PluginDest -Force
  Copy-Item (Join-Path $RepoRoot "package.json") $PluginDest -Force
  Copy-Item (Join-Path $RepoRoot "assets") $PluginDest -Recurse -Force
  Copy-Item (Join-Path $RepoRoot "skills") $PluginDest -Recurse -Force
  Write-Host "[ok] Antigravity plugin installed to: $PluginDest" -ForegroundColor Green
}

Write-Host ""
Write-Host "Next step:" -ForegroundColor Cyan
Write-Host "  1. Open Chrome -> chrome://extensions -> enable Developer Mode"
Write-Host "  2. Click 'Load unpacked' and select: $(Join-Path $RepoRoot 'extension')"
Write-Host "  3. Restart or refresh Antigravity so the 'agy-browser' plugin appears."
