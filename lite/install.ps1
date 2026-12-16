#Requires -Version 5.1
<#
.SYNOPSIS
    安装 WorkBuddy 积分徽章（单进程版）。

.DESCRIPTION
    做四件事：
      1. 探测可用的 node.exe，写进 node-path.txt；
      2. 确认 WORKBUDDY_REMOTE_DEBUGGING_PORT 存在（CDP 注入的前提）；
      3. 注册登录自启的计划任务，动作是 wscript.exe 跑 start-silent.vbs（无窗口）；
      4. 立刻启动一次并打印状态。

.PARAMETER Port
    CDP 端口，默认 9333。WorkBuddy AI 用 9343。

.PARAMETER NoStart
    只注册任务，不立即启动。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File install.ps1
#>
[CmdletBinding()]
param(
    [int]$Port = 9333,
    [switch]$NoStart,
    [string]$TaskName = 'WorkBuddyBadge'
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs = Join-Path $here 'start-silent.vbs'
$entry = Join-Path $here 'badge.mjs'

if (-not (Test-Path $entry)) { throw "找不到 badge.mjs：$entry" }
if (-not (Test-Path $vbs)) { throw "找不到 start-silent.vbs：$vbs" }

# ---------- 0. 依赖 ----------

$wsPath = Join-Path $here 'node_modules\ws'
if (-not (Test-Path $wsPath)) {
    $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
    if ($npmCmd) {
        Write-Host '缺少 ws 依赖，正在 npm install ...' -ForegroundColor Yellow
        Push-Location $here
        try { & $npmCmd.Source install --omit=dev --no-audit --no-fund } finally { Pop-Location }
    }
    if (-not (Test-Path $wsPath)) {
        throw '缺少 ws 依赖：请在本目录执行 npm install 后重试'
    }
    Write-Host '依赖已就绪' -ForegroundColor DarkGray
}

# ---------- 1. 找 node ----------

$candidates = @()
$candidates += Get-ChildItem "$env:USERPROFILE\.workbuddy*\binaries\node\versions" -Filter node.exe -Recurse -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -ExpandProperty FullName
$cmdNode = Get-Command node.exe -ErrorAction SilentlyContinue
if ($cmdNode) { $candidates += $cmdNode.Source }
$candidates += Join-Path $here 'node.exe'

$node = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $node) { throw '没有找到 node.exe，请安装 Node.js 18+ 或指定 WORKBUDDY 自带运行时。' }

Set-Content -LiteralPath (Join-Path $here 'node-path.txt') -Value $node -Encoding ASCII
Write-Host "node: $node" -ForegroundColor DarkGray

$ver = & $node --version
Write-Host "node 版本: $ver" -ForegroundColor DarkGray

# ---------- 2. CDP 环境变量 ----------

$current = [Environment]::GetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT', 'User')
if (-not $current) {
    [Environment]::SetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT', [string]$Port, 'User')
    Write-Host "已设置 WORKBUDDY_REMOTE_DEBUGGING_PORT=$Port（需要重启 WorkBuddy 才生效）" -ForegroundColor Yellow
} else {
    Write-Host "WORKBUDDY_REMOTE_DEBUGGING_PORT 已存在: $current" -ForegroundColor DarkGray
}

# ---------- 3. 注册计划任务 ----------

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`"" -WorkingDirectory $here
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host "已注册计划任务: $TaskName（登录时静默启动，失败每分钟自动重启）" -ForegroundColor Green

# ---------- 4. 启动 ----------

if (-not $NoStart) {
    Start-ScheduledTask -TaskName $TaskName
    Start-Sleep -Seconds 3

    $proc = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
        Where-Object { $_.CommandLine -like '*badge.mjs*' }
    if ($proc) {
        $mem = [math]::Round($proc.WorkingSetSize / 1MB, 1)
        Write-Host "已启动，PID $($proc.ProcessId)，内存约 $mem MB" -ForegroundColor Green
    } else {
        Write-Host '启动命令已发出，但暂未看到进程，检查 ~/.wb-badge/badge.log' -ForegroundColor Yellow
    }
}

$logPath = Join-Path $env:USERPROFILE '.wb-badge\badge.log'
Write-Host ""
Write-Host "日志: $logPath" -ForegroundColor DarkGray
if (Test-Path $logPath) {
    Get-Content $logPath -Tail 8 | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }
}
