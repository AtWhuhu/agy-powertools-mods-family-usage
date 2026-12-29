param(
  [string]$PluginId = "agy-powertools-mods-family-usage",
  [switch]$PurgeData
)

$ErrorActionPreference = "Stop"

if ($PluginId -eq "agy-powertools") {
  throw "Refusing to remove agy-powertools."
}

$TargetDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\$PluginId"
if (Test-Path $TargetDir) {
  Remove-Item -Path $TargetDir -Recurse -Force
  Write-Host "[OK] Removed plugin directory: $TargetDir" -ForegroundColor Green
} else {
  Write-Host "[INFO] Plugin directory not found: $TargetDir"
}

if ($PurgeData) {
  $DataDir = Join-Path $env:USERPROFILE ".gemini\antigravity\plugin_data\$PluginId"
  if (Test-Path $DataDir) {
    Remove-Item -Path $DataDir -Recurse -Force
    Write-Host "[OK] Purged plugin data directory: $DataDir" -ForegroundColor Green
  } else {
    Write-Host "[INFO] Plugin data directory not found: $DataDir"
  }
} else {
  Write-Host "Tip: pass -PurgeData to also delete saved config in ~/.gemini/antigravity/plugin_data/$PluginId"
}
