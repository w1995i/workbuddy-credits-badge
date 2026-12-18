' WorkBuddy credits badge - silent launcher + supervisor
' Runs under wscript.exe; window style 0 = hidden, so no console flash.
' Keeps node alive: exit code 0 means clean shutdown (stop here),
' any other exit code restarts it after 5 seconds.
Option Explicit

Dim fso, shell, here, nodePath, scriptPath, stream, line, cmd, rc

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

here = fso.GetParentFolderName(WScript.ScriptFullName)

' node path comes from node-path.txt written by install.ps1
nodePath = here & "\node.exe"
If fso.FileExists(here & "\node-path.txt") Then
    Set stream = fso.OpenTextFile(here & "\node-path.txt", 1)
    If Not stream.AtEndOfStream Then
        line = Trim(stream.ReadLine())
        If Len(line) > 0 Then nodePath = line
    End If
    stream.Close
End If

scriptPath = here & "\badge.mjs"

If Not fso.FileExists(nodePath) Then
    WScript.Quit 2
End If
If Not fso.FileExists(scriptPath) Then
    WScript.Quit 3
End If

shell.CurrentDirectory = here

' Poll interval in milliseconds. badge.mjs defaults to 20000.
' 1000 = refresh every second. The main loop tick must shrink with it, otherwise
' the 5s tick quantises the interval back up to 5s.
' This file must stay pure ASCII: wscript reads it as ANSI.
shell.Environment("PROCESS")("WB_LIVE_MS") = "1000"
shell.Environment("PROCESS")("WB_TICK_MS") = "1000"

cmd = """" & nodePath & """ """ & scriptPath & """"

Do
    ' window style 0 = hidden, wait = True so we can read the exit code
    rc = shell.Run(cmd, 0, True)
    If rc = 0 Then Exit Do
    WScript.Sleep 5000
Loop
