$ErrorActionPreference = "Stop"

$HostName = "com.richuff.agy_browser"
$RegPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$StateDir = Join-Path $env:USERPROFILE ".gemini\agy-browser"
$PluginDest = Join-Path $env:USERPROFILE ".gemini\config\plugins\agy-browser"

if (Test-Path $RegPath) {
  Remove-Item -Path $RegPath -Recurse -Force
  Write-Host "[ok] Removed registry key: $RegPath" -ForegroundColor Green
}
if (Test-Path $StateDir) {
  Remove-Item -Path $StateDir -Recurse -Force
  Write-Host "[ok] Removed state directory: $StateDir" -ForegroundColor Green
}
if (Test-Path $PluginDest) {
  Remove-Item -Path $PluginDest -Recurse -Force
  Write-Host "[ok] Removed Antigravity plugin: $PluginDest" -ForegroundColor Green
}
