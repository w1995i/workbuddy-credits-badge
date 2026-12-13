$ErrorActionPreference = 'Stop'
$mutex = New-Object System.Threading.Mutex($false, 'Global\WorkBuddyCreditsAgentLoop')
$got = $false
try { $got = $mutex.WaitOne(0) } catch { $got = $false }
if (-not $got) { exit 0 }

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$jsAgent = Join-Path $here 'agent.mjs'
$jsLive = Join-Path $here 'live-credits.mjs'

$node = $null
$root = Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions'
if (Test-Path $root) {
    $node = Get-ChildItem -Path $root -Filter 'node.exe' -Recurse -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1 -ExpandProperty FullName
}
if (-not $node) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $node = $cmd.Source }
}
if (-not $node) { throw 'node.exe not found' }

$log = Join-Path $env:USERPROFILE '.workbuddy-credit-widget\agent.log'
function Say($m) { try { Add-Content -Path $log -Value ('[' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') + '] loop ' + $m) -Encoding UTF8 } catch {} }

Say "started (mutex held) node=$node"

# 由计划任务托管，守护两个子进程，任一退出立即拉起：
#   agent.mjs        CDP 注入胶囊
#   live-credits.mjs 常驻无头 Chrome 轮询真实余额（5 秒）
$a = $null
$l = $null
while ($true) {
    try {
        if (-not $a -or $a.HasExited) {
            $a = Start-Process -FilePath $node -ArgumentList @("`"$jsAgent`"") -PassThru -WindowStyle Hidden
            Say "spawn agent pid=$($a.Id)"
        }
        if (-not $l -or $l.HasExited) {
            $l = Start-Process -FilePath $node -ArgumentList @("`"$jsLive`"") -PassThru -WindowStyle Hidden
            Say "spawn live pid=$($l.Id)"
        }
    } catch { Say ('err ' + $_.Exception.Message) }
    Start-Sleep -Seconds 3
}
