<#
.SYNOPSIS
  移除「VideoScript」的本機 ant 橋接程式：刪除登錄機碼與安裝資料夾。
  不會動插件、單字庫或 ant 本身（包括 ant 的登入）。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File native-host\uninstall-host.ps1 -DryRun
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'YTTSubtitleTranslator\ant-bridge'),

  [ValidateSet('Chrome', 'Chromium', 'Edge')]
  [string]$Browser = 'Chrome',

  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$HostName = 'com.ytt.ant_bridge'
$RegRoots = @{
  Chrome   = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'
  Chromium = 'HKCU:\Software\Chromium\NativeMessagingHosts'
  Edge     = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'
}
function Step([string]$text) { if ($DryRun) { Write-Host "[DryRun] $text" } else { Write-Host $text } }

$regKey = Join-Path $RegRoots[$Browser] $HostName
if (Test-Path -LiteralPath $regKey) {
  Step "刪除登錄機碼 $regKey"
  if (-not $DryRun) { Remove-Item -LiteralPath $regKey -Recurse -Force }
} else {
  Write-Host "登錄機碼不存在：$regKey"
}

# 安全檢查：只刪除確定是本程式安裝的資料夾（裡面要有 host manifest）
$manifestPath = Join-Path $InstallDir "$HostName.json"
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
  Step "刪除資料夾 $InstallDir"
  if (-not $DryRun) { Remove-Item -LiteralPath $InstallDir -Recurse -Force }
} elseif (Test-Path -LiteralPath $InstallDir) {
  Write-Warning "$InstallDir 裡沒有 $HostName.json，看起來不是本程式的安裝資料夾，未刪除。"
} else {
  Write-Host "安裝資料夾不存在：$InstallDir"
}

if ($DryRun) { Write-Host '以上是預計的動作，沒有做任何變更。' } else { Write-Host '移除完成。' }
