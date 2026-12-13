$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$js = Join-Path $here 'agent.mjs'
$data = Join-Path $env:USERPROFILE '.workbuddy-credit-widget'
$pidFile = Join-Path $data 'agent.pid'

# 单实例：先清掉旧 agent（pid 文件 + 命令行双保险；scheduled task 的 /End 不会杀子进程）
$targets = @()
if (Test-Path $pidFile) {
    $old = Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($old -match '^\d+$') { $targets += [int]$old }
}
$stale = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*agent.mjs*' }
foreach ($x in @($stale)) { if ($x) { $targets += [int]$x.ProcessId } }
foreach ($t in ($targets | Select-Object -Unique)) {
    if (-not $t) { continue }
    try { Stop-Process -Id $t -Force -ErrorAction Stop } catch {}
    & cmd.exe /c "taskkill /F /PID $t 2>nul" | Out-Null
}
Start-Sleep -Milliseconds 800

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

Start-Process -FilePath $node -ArgumentList @("`"$js`"") -WindowStyle Hidden
