<#
.SYNOPSIS
  安裝「VideoScript」的本機 SQLite 與 ant 橋接程式（Chrome native messaging host）。

.DESCRIPTION
  1. 把橋接程式（host.js、host-core.js、learning-db.js、lib\learning.js、lib\translate-core.js）複製到 -InstallDir。
  2. 寫入 host-config.json（ant 路徑、允許的插件 ID）與啟動用的 ytt_ant_host.cmd。
  3. 寫入 host manifest（allowed_origins 只列這個插件的 ID）。
  4. 在 HKCU\Software\<瀏覽器>\NativeMessagingHosts\com.ytt.ant_bridge 寫入 manifest 路徑（只動目前使用者，不需要系統管理員）。

  不會修改插件本身，也不會改變插件 ID。不會讀取或複製 ant 的登入憑證。

.PARAMETER LearningOnly
  只用本機 SQLite，略過 ant 路徑檢查。若要保留 ant CLI 翻譯，請省略這個選項。

.PARAMETER ExtensionId
  插件 ID（32 個 a～p 的小寫字母）。到 chrome://extensions 開啟「開發人員模式」，
  在「VideoScript」卡片上看到的「ID」就是；插件設定頁的「Claude（本機 ant CLI）」區塊也會顯示。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File native-host\install-host.ps1 -ExtensionId abcdefghijklmnopabcdefghijklmnop -DryRun
  先用 -DryRun 看會做哪些事，確認後拿掉 -DryRun 再執行一次。
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-p]{32}$')]
  [string]$ExtensionId,

  [string]$AntPath = (Join-Path $env:USERPROFILE '.local\bin\ant-cli\ant.exe'),

  [string]$NodePath = '',

  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'YTTSubtitleTranslator\ant-bridge'),

  [ValidateSet('Chrome', 'Chromium', 'Edge')]
  [string]$Browser = 'Chrome',

  [switch]$LearningOnly,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$HostName = 'com.ytt.ant_bridge'
$RegRoots = @{
  Chrome   = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'
  Chromium = 'HKCU:\Software\Chromium\NativeMessagingHosts'
  Edge     = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'
}
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Step([string]$text) { if ($DryRun) { Write-Host "[DryRun] $text" } else { Write-Host $text } }
function Fail([string]$text) { Write-Error $text; exit 1 }
function Test-SafePath([string]$p) { return ($p -and [IO.Path]::IsPathRooted($p) -and ($p -notmatch '["<>|*?\r\n%]')) }

# ---- 檢查 ----
if ($LearningOnly) { $AntPath = '' }
elseif (-not (Test-SafePath $AntPath) -or -not (Test-Path -LiteralPath $AntPath -PathType Leaf) -or ((Split-Path -Leaf $AntPath) -notmatch '^ant(\.exe)?$')) {
  Fail "找不到 ant CLI：$AntPath（請用 -AntPath 指定 ant.exe 的完整路徑）"
}
if (-not $NodePath) {
  $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { $NodePath = $cmd.Source }
}
if (-not (Test-SafePath $NodePath) -or -not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
  Fail '找不到 Node.js（node.exe）。請先安裝 Node.js 22.13 以上，或用 -NodePath 指定完整路徑。'
}
$nodeVersion = (& $NodePath --version) 2>$null
if ($nodeVersion -notmatch '^v(\d+)\.(\d+)' -or [int]$Matches[1] -lt 22 -or ([int]$Matches[1] -eq 22 -and [int]$Matches[2] -lt 13)) { Fail "Node.js 版本太舊（$nodeVersion），需要 22.13 以上。" }
if (-not (Test-SafePath $InstallDir)) { Fail "安裝位置不合法：$InstallDir" }

& $NodePath --no-warnings -e "require('node:sqlite')"
if ($LASTEXITCODE -ne 0) { Fail '需要內建 node:sqlite 的 Node.js' }
$sources = @(
  @{ From = (Join-Path $PSScriptRoot 'learning-db.js'); To = 'native-host\learning-db.js' },
  @{ From = (Join-Path $RepoRoot 'lib\learning.js'); To = 'lib\learning.js' },
  @{ From = (Join-Path $RepoRoot 'lib\lemma.js');                To = 'lib\lemma.js' },
  @{ From = (Join-Path $RepoRoot 'lib\pattern-core.js');         To = 'lib\pattern-core.js' },
  @{ From = (Join-Path $RepoRoot 'lib\pattern-claude.js');       To = 'lib\pattern-claude.js' },
  @{ From = (Join-Path $PSScriptRoot 'host.js');                 To = 'native-host\host.js' },
  @{ From = (Join-Path $PSScriptRoot 'host-core.js');            To = 'native-host\host-core.js' },
  @{ From = (Join-Path $RepoRoot 'lib\translate-core.js');       To = 'lib\translate-core.js' }
)
foreach ($s in $sources) { if (-not (Test-Path -LiteralPath $s.From -PathType Leaf)) { Fail "缺少檔案：$($s.From)" } }

$hostDir      = Join-Path $InstallDir 'native-host'
$launcher     = Join-Path $hostDir 'ytt_ant_host.cmd'
$configPath   = Join-Path $hostDir 'host-config.json'
$manifestPath = Join-Path $InstallDir "$HostName.json"
$regKey       = Join-Path $RegRoots[$Browser] $HostName

Write-Host "插件 ID     ：$ExtensionId"
Write-Host "ant         ：$AntPath"
Write-Host "Node.js     ：$NodePath ($nodeVersion)"
Write-Host "安裝位置    ：$InstallDir"
Write-Host "登錄機碼    ：$regKey"
Write-Host ''

# ---- 安裝 ----
foreach ($d in @($InstallDir, $hostDir, (Join-Path $InstallDir 'lib'))) {
  Step "建立資料夾 $d"
  if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
}
foreach ($s in $sources) {
  $dest = Join-Path $InstallDir $s.To
  Step "複製 $($s.From) -> $dest"
  if (-not $DryRun) { Copy-Item -LiteralPath $s.From -Destination $dest -Force }
}

$config = [ordered]@{ antPath = $AntPath; extensionId = $ExtensionId } | ConvertTo-Json
Step "寫入 $configPath"
if (-not $DryRun) { [IO.File]::WriteAllText($configPath, $config, $Utf8NoBom) }

# 啟動程式：固定用安裝時找到的 node.exe 絕對路徑（不依賴 PATH），Chrome 傳來的參數原樣交給 host.js
$cmdText = "@echo off`r`n`"$NodePath`" `"%~dp0host.js`" %*`r`n"
Step "寫入 $launcher"
if (-not $DryRun) { [IO.File]::WriteAllText($launcher, $cmdText, (New-Object System.Text.ASCIIEncoding)) }

$manifest = [ordered]@{
  name            = $HostName
  description     = 'VideoScript：本機 ant CLI 橋接程式'
  path            = $launcher
  type            = 'stdio'
  allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json
Step "寫入 $manifestPath"
if (-not $DryRun) { [IO.File]::WriteAllText($manifestPath, $manifest, $Utf8NoBom) }

Step "登錄機碼 $regKey（預設值）= $manifestPath"
if (-not $DryRun) {
  New-Item -Path $regKey -Force | Out-Null
  Set-Item -Path $regKey -Value $manifestPath
}

Write-Host ''
if ($DryRun) {
  Write-Host '以上是預計的動作，沒有做任何變更。確認後拿掉 -DryRun 再執行。'
} elseif ($LearningOnly) {
  Write-Host "安裝完成。請在 $Browser 重新載入插件，在設定頁選「備份並啟用 SQLite」。"
} else {
  Write-Host "安裝完成。請在 $Browser 重新載入插件，在設定頁選「Claude（本機 ant CLI）」並按「測試連線」。"
  Write-Host '若 ant 尚未登入，請先執行：ant auth login'
}
