$ErrorActionPreference = 'SilentlyContinue'
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*agent.mjs*' } |
    ForEach-Object { & taskkill.exe /F /PID $_.ProcessId | Out-Null }
'credits agent stopped'
