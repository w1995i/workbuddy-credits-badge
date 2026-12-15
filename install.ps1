# 一键安装：拷插件 -> 装依赖 -> 开 CDP 端口 -> 注册登录自启
# 用法：powershell -ExecutionPolicy Bypass -File install.ps1
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dst = Join-Path $env:USERPROFILE '.workbuddy\plugins\marketplaces\workbuddy-plugins-local\credits-overlay'
$scripts = Join-Path $dst 'skills\credits-overlay\scripts'
$data = Join-Path $env:USERPROFILE '.workbuddy-credit-widget'

Write-Host '[1/5] 拷贝插件到' $dst
New-Item -ItemType Directory -Force -Path $dst | Out-Null
robocopy $here $dst /E /NFL /NDL /NJH /NJS /XD node_modules .git docs | Out-Null

Write-Host '[2/5] 安装依赖 (ws, playwright-core)'
Push-Location $scripts
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Pop-Location
    throw 'npm 未找到：先装 Node.js >= 18，或用 WorkBuddy 自带的 node/npm'
}
npm install --no-audit --no-fund
Pop-Location

Write-Host '[3/5] 设置 WORKBUDDY_REMOTE_DEBUGGING_PORT=9333'
[Environment]::SetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT', '9333', 'User')
$env:WORKBUDDY_REMOTE_DEBUGGING_PORT = '9333'

Write-Host '[4/5] 准备运行数据目录' $data
New-Item -ItemType Directory -Force -Path $data | Out-Null

Write-Host '[5/5] 注册计划任务 WorkBuddyCreditsAgent (登录自启)'
$ps = (Get-Command powershell.exe).Source
$loop = Join-Path $scripts 'agent-loop.ps1'
schtasks /Create /TN WorkBuddyCreditsAgent /SC ONLOGON /RL LIMITED /F `
    /TR "`"$ps`" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$loop`"" | Out-Null
schtasks /Run /TN WorkBuddyCreditsAgent | Out-Null

Write-Host ''
Write-Host '完成。还需要一步：'
Write-Host '  重启 WorkBuddy（CDP 只在启动时开）'
Write-Host ''
Write-Host '不需要额外登录：脚本直接复用 WorkBuddy 桌面端的登录态，'
Write-Host '重启后几秒内胶囊就会显示数值。若显示「登录」，重新登录桌面端即可。'
Write-Host "自测：node `"$scripts\live-direct.mjs`" --once"
Write-Host ''
Write-Host '日志：' (Join-Path $data 'agent.log') / (Join-Path $data 'live-direct.log')
Write-Host '停用：schtasks /End /TN WorkBuddyCreditsAgent'
