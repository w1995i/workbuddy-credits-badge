# WorkBuddy credits overlay - always-on-top pill widget.
# ASCII-only source; all UI strings come from labels.json (UTF-8) to avoid encoding issues.
param([switch]$NoRefreshOnStart)

$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if (-not ('W32Win' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class W32Win {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
}
try { [void][W32Win]::SetProcessDPIAware() } catch {}

$ScriptDir = $PSScriptRoot
$DataDir   = Join-Path $env:USERPROFILE '.workbuddy-credit-widget'
$StateFile = Join-Path $DataDir 'state.json'
$CfgFile   = Join-Path $DataDir 'widget.json'
$LogFile   = Join-Path $DataDir 'log.txt'
$PlanUrl   = 'https://www.workbuddy.cn/profile/plan'
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }

# ---------- dpi ----------
$script:S = 1.0
try {
    $g0 = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero)
    $script:S = [double]$g0.DpiX / 96.0
    $g0.Dispose()
} catch {}
if ($script:S -le 0) { $script:S = 1.0 }

# ---------- labels ----------
$L = @{}
$labelsPath = Join-Path $ScriptDir 'labels.json'
if (Test-Path $labelsPath) {
    try {
        $raw = [System.IO.File]::ReadAllText($labelsPath, [System.Text.Encoding]::UTF8)
        $obj = $raw | ConvertFrom-Json
        $obj.PSObject.Properties | ForEach-Object { $L[$_.Name] = [string]$_.Value }
    } catch {}
}
function Txt($k, $fallback) { if ($L.ContainsKey($k) -and $L[$k]) { return $L[$k] } return $fallback }

# ---------- config ----------
$cfg = @{ offsetX = 690; offsetY = 68; follow = $true; placed = $false }
if (Test-Path $CfgFile) {
    try {
        $c = Get-Content -Raw -Encoding UTF8 $CfgFile | ConvertFrom-Json
        if ($null -ne $c.offsetX) { $cfg.offsetX = [int]$c.offsetX }
        if ($null -ne $c.offsetY) { $cfg.offsetY = [int]$c.offsetY }
        if ($null -ne $c.follow)  { $cfg.follow  = [bool]$c.follow }
        if ($null -ne $c.placed)  { $cfg.placed  = [bool]$c.placed }
    } catch {}
}
function Save-Cfg {
    try { ($cfg | ConvertTo-Json -Compress) | Set-Content -Encoding UTF8 -Path $CfgFile } catch {}
}
function Reset-Pos {
    $cfg.offsetX = 690
    $cfg.offsetY = 68
    $cfg.placed = $true
    Save-Cfg
    $rr = Get-WbRect
    if ($rr) { $form.Location = New-Object System.Drawing.Point(($rr.Right - $cfg.offsetX), ($rr.Bottom - $cfg.offsetY)) }
}

# ---------- win32 helpers ----------
function Get-WbHandle {
    foreach ($n in @('WorkBuddy-app', 'WorkBuddy')) {
        $p = Get-Process -Name $n -ErrorAction SilentlyContinue |
             Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
        if ($p) { return $p.MainWindowHandle }
    }
    return [IntPtr]::Zero
}
function Get-WbRect {
    $h = Get-WbHandle
    if ($h -eq [IntPtr]::Zero) { return $null }
    $r = New-Object W32Win+RECT
    if ([W32Win]::GetWindowRect($h, [ref]$r)) {
        if (($r.Right - $r.Left) -gt 200 -and ($r.Bottom - $r.Top) -gt 200) { return $r }
    }
    return $null
}
function Get-NodeExe {
    $hit = Get-ChildItem -Path (Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions') -Filter 'node.exe' -Recurse -ErrorAction SilentlyContinue |
           Sort-Object FullName -Descending | Select-Object -First 1
    if ($hit) { return $hit.FullName }
    return 'node'
}
function Format-Num($v) {
    if ($null -eq $v) { return '-' }
    if ($v -eq [math]::Floor($v)) { return ([double]$v).ToString('N0') }
    return ([double]$v).ToString('N2')
}
function Read-State {
    if (-not (Test-Path $StateFile)) { return $null }
    try { return (Get-Content -Raw -Encoding UTF8 $StateFile | ConvertFrom-Json) } catch { return $null }
}
function Get-RoundedPath($w, $h, $rad) {
    $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $rad * 2
    if ($d -gt $h) { $d = $h }
    $gp.AddArc(0, 0, $d, $d, 180, 90)
    $gp.AddArc(($w - $d - 1), 0, $d, $d, 270, 90)
    $gp.AddArc(($w - $d - 1), ($h - $d - 1), $d, $d, 0, 90)
    $gp.AddArc(0, ($h - $d - 1), $d, $d, 90, 90)
    $gp.CloseFigure()
    return $gp
}
function Open-Url($u) { try { Start-Process $u | Out-Null } catch {} }

# ---------- metrics ----------
$script:H      = [int][math]::Round(28 * $script:S)
$script:Rad    = [int][math]::Round(12 * $script:S)
$script:PadTxt = [int][math]::Round(12 * $script:S)
$script:DotSz  = [int][math]::Round(6 * $script:S)
$script:Pill   = [int][math]::Round(14 * $script:S)

$font = New-Object System.Drawing.Font('Microsoft YaHei UI', [single](9 * $script:S), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)

# ---------- state ----------
$script:refreshing = $false
$script:refreshUntil = [datetime]::MinValue
$script:display = '.'
$script:mode = 'unknown'
$script:tipText = ''

$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.BackColor = [System.Drawing.Color]::White
$form.Text = 'WorkBuddy Credits'
try { [System.Windows.Forms.Control].GetProperty('DoubleBuffered', [System.Reflection.BindingFlags]'Instance,NonPublic').SetValue($form, $true) } catch {}

$script:tip = New-Object System.Windows.Forms.ToolTip
$script:tip.InitialDelay = 300
$script:tip.ReshowDelay = 100

function Recalc-Size {
    $tw = [System.Windows.Forms.TextRenderer]::MeasureText($script:display, $font).Width
    $w = $script:PadTxt + ($script:DotSz + 6 * $script:S) + $tw + $script:PadTxt
    if ($w -lt (60 * $script:S)) { $w = [int](60 * $script:S) }
    $w = [int][math]::Round($w)
    $form.Size = New-Object System.Drawing.Size($w, $script:H)
    $old = $form.Region
    $form.Region = New-Object System.Drawing.Region (Get-RoundedPath $w $script:H $script:Rad)
    if ($old) { try { $old.Dispose() } catch {} }
}
function Set-Display($text, $mode, $tipText) {
    $script:display = $text
    $script:mode = $mode
    $script:tipText = $tipText
    Recalc-Size
    $form.Invalidate()
    try { $script:tip.SetToolTip($form, $tipText) } catch {}
}

$form.Add_Paint({
    param($s, $e)
    $g = $e.Graphics
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
    $w = $form.Width; $h = $form.Height
    if ($w -le 0 -or $h -le 0) { return }
    $path = Get-RoundedPath $w $h $script:Rad
    $fill = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 255, 255, 255))
    $g.FillPath($fill, $path)
    $penColor = [System.Drawing.Color]::FromArgb(255, 228, 231, 237)
    if ($script:mode -eq 'login') { $penColor = [System.Drawing.Color]::FromArgb(255, 244, 206, 160) }
    $pen = New-Object System.Drawing.Pen $penColor, ([single](1 * $script:S))
    $g.DrawPath($pen, $path)
    $dotColor = [System.Drawing.Color]::FromArgb(255, 250, 140, 22)
    if ($script:mode -eq 'login') { $dotColor = [System.Drawing.Color]::FromArgb(255, 217, 119, 6) }
    if ($script:mode -eq 'unknown' -or $script:mode -eq 'stale') { $dotColor = [System.Drawing.Color]::FromArgb(255, 178, 183, 191) }
    $dot = New-Object System.Drawing.SolidBrush $dotColor
    $dotY = [int](($h - $script:DotSz) / 2)
    $dotX = $script:PadTxt
    $g.FillEllipse($dot, $dotX, $dotY, $script:DotSz, $script:DotSz)
    $txtColor = [System.Drawing.Color]::FromArgb(255, 31, 35, 40)
    if ($script:mode -eq 'login') { $txtColor = [System.Drawing.Color]::FromArgb(255, 180, 83, 9) }
    if ($script:mode -eq 'unknown' -or $script:mode -eq 'stale') { $txtColor = [System.Drawing.Color]::FromArgb(255, 130, 136, 145) }
    $txt = New-Object System.Drawing.SolidBrush $txtColor
    $txtX = $dotX + $script:DotSz + [int](6 * $script:S)
    $txtY = [single](($h - [System.Windows.Forms.TextRenderer]::MeasureText('Ag', $font).Height) / 2 - 1 * $script:S)
    $g.DrawString($script:display, $font, $txt, [single]$txtX, $txtY)
    $fill.Dispose(); $pen.Dispose(); $dot.Dispose(); $txt.Dispose(); $path.Dispose()
})

# ---------- refresh ----------
function Invoke-Refresh {
    if ($script:refreshing) { return }
    $script:refreshing = $true
    $script:refreshUntil = (Get-Date).AddSeconds(300)
    Set-Display (Txt 'refreshing' '...') 'unknown' ''
    $node = Get-NodeExe
    $js = Join-Path $ScriptDir 'fetch-credits.mjs'
    try {
        $p = Start-Process -FilePath $node -ArgumentList @("`"$js`"", '--once') -WindowStyle Hidden -PassThru
    } catch { $script:refreshing = $false }
}

function Apply-State {
    $st = Read-State
    if (-not $st) {
        if (-not $script:refreshing) { Set-Display (Txt 'unknown' '-') 'unknown' (Txt 'tipUnknown' '') }
        return
    }
    $unit = Txt 'unit' ''
    if ($st.status -eq 'ok') {
        $script:refreshing = $false
        if ($st.unlimited) {
            $text = (Txt 'remain' '') + ' ' + (Txt 'unlimited' 'UNL')
        } else {
            $text = (Txt 'remain' '') + ' ' + (Format-Num $st.credits) + ' ' + $unit
        }
        $when = ''
        if ($st.updatedAt) { $when = ([datetime]'1970-01-01').AddMilliseconds([double]$st.updatedAt).ToLocalTime().ToString('HH:mm') }
        $ageMin = 0
        if ($st.updatedAt) {
            $ageMin = ([datetime]::UtcNow - [datetime]'1970-01-01').TotalMinutes - ([double]$st.updatedAt / 60000)
        }
        $mode = 'ok'
        $tpl = Txt 'tipOk' ''
        if ($ageMin -gt 30) { $mode = 'stale'; $tpl = Txt 'tipStale' '' }
        $tipOut = $tpl.Replace('{time}', $when)
        if ($st.total -and -not $st.unlimited) {
            $tipOut = $tipOut + '  |  ' + (Txt 'totalOf' 'total {total}').Replace('{total}', (Format-Num $st.total))
        }
        Set-Display $text $mode $tipOut
    } elseif ($st.status -eq 'need_login') {
        $script:refreshing = $false
        Set-Display (Txt 'needLogin' 'LOGIN') 'login' (Txt 'tipNeedLogin' '')
    } else {
        $script:refreshing = $false
        Set-Display ((Txt 'remain' '') + ' -') 'unknown' (Txt 'tipUnknown' '')
    }
}

# ---------- mouse ----------
$script:drag = $false
$script:dragOffset = New-Object System.Drawing.Point 0, 0
$script:downAt = New-Object System.Drawing.Point 0, 0
$script:moved = $false

$form.Add_MouseDown({
    param($s, $e)
    if ($e.Button -eq 'Left') {
        $script:drag = $true
        $script:moved = $false
        $script:downAt = [System.Windows.Forms.Cursor]::Position
        $script:dragOffset = New-Object System.Drawing.Point(($script:downAt.X - $form.Left), ($script:downAt.Y - $form.Top))
    }
})
$form.Add_MouseMove({
    param($s, $e)
    if ($script:drag) {
        $p = [System.Windows.Forms.Cursor]::Position
        if (([math]::Abs($p.X - $script:downAt.X) + [math]::Abs($p.Y - $script:downAt.Y)) -gt 3) { $script:moved = $true }
        $form.Location = New-Object System.Drawing.Point(($p.X - $script:dragOffset.X), ($p.Y - $script:dragOffset.Y))
    }
})
$form.Add_MouseUp({
    param($s, $e)
    if ($e.Button -ne 'Left') { return }
    $script:drag = $false
    if ($script:moved) {
        $r = Get-WbRect
        if ($r) {
            $cfg.offsetX = $r.Right - $form.Left
            $cfg.offsetY = $r.Bottom - $form.Top
            $cfg.placed = $true
            Save-Cfg
        }
        return
    }
    if ($script:mode -eq 'login' -or $script:mode -eq 'unknown' -or $script:mode -eq 'stale') { Invoke-Refresh }
    else { Invoke-Refresh }
})
$form.Add_DoubleClick({ Open-Url $PlanUrl })

# ---------- menu ----------
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$mi1 = $menu.Items.Add((Txt 'menuRefresh' 'Refresh now'))
$mi1.Add_Click({ Invoke-Refresh })
$mi2 = $menu.Items.Add((Txt 'menuOpen' 'Open credits page'))
$mi2.Add_Click({ Open-Url $PlanUrl })
$mi3 = $menu.Items.Add((Txt 'menuFollow' 'Follow WorkBuddy window'))
$mi3.CheckOnClick = $true
$mi3.Checked = [bool]$cfg.follow
$mi3.Add_Click({ $cfg.follow = [bool]$mi3.Checked; Save-Cfg })
$mi6 = $menu.Items.Add((Txt 'menuReset' 'Reset position'))
$mi6.Add_Click({ Reset-Pos })
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$mi4 = $menu.Items.Add((Txt 'menuLog' 'Open log'))
$mi4.Add_Click({ if (Test-Path $LogFile) { Start-Process notepad.exe $LogFile } else { Start-Process $DataDir } })
$mi5 = $menu.Items.Add((Txt 'menuQuit' 'Quit'))
$mi5.Add_Click({ $form.Close() })
$form.ContextMenuStrip = $menu

# ---------- placement ----------
$wbRect = Get-WbRect
if ($wbRect) {
    if (-not $cfg.placed) { $cfg.placed = $true; Save-Cfg }
    $form.Location = New-Object System.Drawing.Point(($wbRect.Right - $cfg.offsetX), ($wbRect.Bottom - $cfg.offsetY))
} else {
    $wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $form.Location = New-Object System.Drawing.Point(($wa.Right - 300), ($wa.Bottom - 260))
}

Set-Display (Txt 'refreshing' '...') 'unknown' ''

# ---------- timers ----------
$followTimer = New-Object System.Windows.Forms.Timer
$followTimer.Interval = 400
$followTimer.Add_Tick({
    if ($script:dbgLast -and ((Get-Date) - $script:dbgLast).TotalSeconds -lt 2) { }
    else {
        $script:dbgLast = Get-Date
        if ($DebugMode) {
            $rr0 = Get-WbRect
            $info = "loc=" + $form.Location.X + "," + $form.Location.Y + " size=" + $form.Width + "x" + $form.Height + " visible=" + $form.Visible + " topmost=" + $form.TopMost + " display='" + $script:display + "' mode=" + $script:mode + " wb=" + $(if ($rr0) { "" + $rr0.Left + "," + $rr0.Top + "," + $rr0.Right + "," + $rr0.Bottom } else { "null" })
            try { $info | Set-Content -Encoding UTF8 (Join-Path $DataDir 'debug-loc.txt') } catch {}
        }
    }
    try {
        if (-not $DebugMode) { throw [System.Exception]'skip' }
        $dg = "loc=" + $form.Location.X + "," + $form.Location.Y + " size=" + $form.Width + "x" + $form.Height + " vis=" + $form.Visible + " top=" + $form.TopMost + " txt='" + $script:display + "' mode=" + $script:mode
        [System.IO.File]::WriteAllText((Join-Path $DataDir 'debug-loc.txt'), $dg)
    } catch {
        if ($_.Exception.Message -ne 'skip') { [System.IO.File]::WriteAllText((Join-Path $DataDir 'debug-loc.txt'), "ERR " + $_.Exception.Message) }
    }
    if (-not $cfg.follow) { return }
    $rr = Get-WbRect
    if (-not $rr) { return }
    $nx = $rr.Right - $cfg.offsetX
    $ny = $rr.Bottom - $cfg.offsetY
    if ($form.Left -ne $nx -or $form.Top -ne $ny) {
        $form.Location = New-Object System.Drawing.Point($nx, $ny)
    }
})
$followTimer.Start()

$stateTimer = New-Object System.Windows.Forms.Timer
$stateTimer.Interval = 1500
$stateTimer.Add_Tick({
    if ($script:refreshing -and (Get-Date) -gt $script:refreshUntil) { $script:refreshing = $false }
    Apply-State
    if (-not $script:refreshing -and $script:lastRefreshCheck -and ((Get-Date) - $script:lastRefreshCheck).TotalSeconds -ge 3) {
        $script:lastRefreshCheck = Get-Date
        $st2 = Read-State
        $ageS = 999999
        if ($st2 -and $st2.updatedAt) { $ageS = ([datetime]::UtcNow - [datetime]'1970-01-01').TotalSeconds - ([double]$st2.updatedAt / 1000) }
        if ($ageS -gt 300) { Invoke-Refresh }
    }
    if (-not $script:lastRefreshCheck) { $script:lastRefreshCheck = Get-Date }
})
$stateTimer.Start()

$bootTimer = New-Object System.Windows.Forms.Timer
$bootTimer.Interval = 600
$bootTimer.Add_Tick({
    $bootTimer.Stop()
    if ($NoRefreshOnStart) { Apply-State; return }
    $st = Read-State
    if ($st -and $st.status -eq 'ok') { Apply-State } else { Invoke-Refresh }
})
$bootTimer.Start()

[void]$form.Show()
[System.Windows.Forms.Application]::Run($form)
