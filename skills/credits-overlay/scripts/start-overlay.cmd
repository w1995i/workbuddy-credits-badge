@echo off
setlocal
set SCRIPT_DIR=%~dp0
start "" /b powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%SCRIPT_DIR%overlay.ps1"
endlocal
