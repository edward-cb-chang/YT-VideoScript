# 「安裝Claude橋接.cmd」呼叫這支：問插件 ID，再交給 install-host.ps1。其他參數（例如 -DryRun、-Browser Edge）原樣傳過去。
$ErrorActionPreference = 'Stop'
Write-Host '安裝 VideoScript 的 Claude 橋接程式'
Write-Host '插件 ID 在 chrome://extensions 的 VideoScript 卡片上（要先開「開發人員模式」），是 32 個英文字母。'
$id = ([string](Read-Host '貼上插件 ID 後按 Enter')) -replace '\s', '' -replace '^ID[:：]', ''
if ($id -notmatch '^[a-p]{32}$') {
  Write-Host '插件 ID 不對：應該是 32 個英文字母。請再執行一次。' -ForegroundColor Red
  exit 1
}
try {
  & (Join-Path $PSScriptRoot 'install-host.ps1') -ExtensionId $id @args
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  Write-Host '沒有裝好。請照「安裝說明.txt」的步驟檢查 Node.js 和 ant，再執行一次。' -ForegroundColor Red
  exit 1
}
