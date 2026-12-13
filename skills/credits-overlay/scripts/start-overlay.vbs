' Silent launcher for the WorkBuddy credits overlay (no console window).
Option Explicit
Dim fso, shell, here, ps
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
ps = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\overlay.ps1"""
shell.Run ps, 0, False
