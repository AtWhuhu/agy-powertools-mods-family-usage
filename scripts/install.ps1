param(
  [string]$PluginId = "agy-powertools-mods-family-usage"
)

$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$TargetDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\$PluginId"

# 安全护栏：仅安装运行时文件，使用真实复制而非符号链接，绝不触碰 agy-powertools 或 config.json
if ($PluginId -eq "agy-powertools") {
  throw "Refusing to overwrite agy-powertools directory."
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

# 采用就地覆盖复制，兼容 Sidecar 正在运行时 Windows 锁定工作目录的场景
$RuntimeFiles = @("plugin.json", "package.json", "LICENSE", "README.md")
foreach ($f in $RuntimeFiles) {
  $src = Join-Path $RepoRoot $f
  if (Test-Path $src) {
    Copy-Item -Path $src -Destination (Join-Path $TargetDir $f) -Force
  }
}

$TargetSidecarJson = Join-Path $TargetDir "sidecars\family-usage\sidecar.json"
$HadRunningSidecar = Test-Path $TargetSidecarJson
if ($HadRunningSidecar) {
  # 触发 Antigravity sidecar_manager 监听停止旧 Sidecar 进程，确保升级后自动加载新代码
  Remove-Item -Path $TargetSidecarJson -Force
  Start-Sleep -Milliseconds 1500
}

$RuntimeDirs = @("assets", "lib", "sidecars", "skills")
foreach ($d in $RuntimeDirs) {
  $src = Join-Path $RepoRoot $d
  if (Test-Path $src) {
    $dst = Join-Path $TargetDir $d
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    Copy-Item -Path (Join-Path $src "*") -Destination $dst -Recurse -Force
  }
}

$TargetScripts = Join-Path $TargetDir "scripts"
New-Item -ItemType Directory -Force -Path $TargetScripts | Out-Null
foreach ($s in @("cli.mjs", "apply-update.mjs")) {
  $src = Join-Path $RepoRoot "scripts\$s"
  if (Test-Path $src) {
    Copy-Item -Path $src -Destination (Join-Path $TargetScripts $s) -Force
  }
}

$ManifestPath = Join-Path $TargetDir "plugin.json"
$Manifest = Get-Content -Path $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

Write-Host "[OK] Installed $($Manifest.name) v$($Manifest.version) to:" -ForegroundColor Green
Write-Host "     $TargetDir"
Write-Host "Next steps:"
Write-Host "  1. Restart or refresh Antigravity to surface the Family Usage side pane."
Write-Host "  2. Open Family Usage -> 同步设置 and enter your Hub URL and FAMILY_TOKEN."
