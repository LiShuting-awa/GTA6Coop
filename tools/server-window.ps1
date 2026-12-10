# ============================================================================
# GTA6Coop 伺服器視窗 — 開一個獨立的面板視窗（像遊戲外置 HUD 那樣）
#
# 它做的事：
#   1. 在背景啟動中繼伺服器（如果還沒在跑）並開啟可視化面板
#   2. 用 Edge/Chrome 的 app 模式開一個「沒有網址列、沒有分頁」的獨立視窗
#   3. 你關掉視窗 = 伺服器關閉（本機模式）
#
# 用法：
#   pwsh -File .\tools\server-window.ps1                    # 本機伺服器 + 視窗
#   pwsh -File .\tools\server-window.ps1 -Password abc123   # 有密碼
#   pwsh -File .\tools\server-window.ps1 -RemoteServer 1.2.3.4 -Token xxx
#                                                          # 只看雲主機的面板
#   pwsh -File .\tools\server-window.ps1 -NoWindow          # 只啟動伺服器（背景）
#   pwsh -File .\tools\server-window.ps1 -StopServer        # 停止本機伺服器
# ============================================================================
param(
    [int]$Port = 24888,
    [int]$DashboardPort = 8080,
    [string]$Password = "",
    [int]$MaxPlayers = 8,
    [int]$Hz = 20,
    [string]$RemoteServer = "",
    [string]$Token = "",
    [ValidateSet("auto", "edge", "chrome", "default")]
    [string]$Browser = "auto",
    [int]$Width = 1440,
    [int]$Height = 900,
    [switch]$NoWindow,
    [switch]$StopServer
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projDir = Split-Path -Parent $scriptDir
$serverEntry = Join-Path $projDir "server\index.js"
$logDir = Join-Path $env:LOCALAPPDATA "GTA6Coop"
$logFile = Join-Path $logDir "server.log"
$profileDir = Join-Path $logDir "window-profile"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null

function Say($m)  { Write-Host $m }
function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }

# ------------------------------------------------------------------ 停止伺服器
function Get-LocalServerProcess {
    try {
        Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop |
            Where-Object { $_.CommandLine -and $_.CommandLine -match 'server[\\/]index\.js' } |
            ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
    } catch { @() }
}

# 殺整個行程樹（.cmd 包裝器 → node），單獨 Stop-Process cmd 不會帶走 node
function Stop-Tree([int]$processId) {
    try {
        & taskkill.exe /PID $processId /T /F 2>&1 | Out-Null
    } catch {
        try { Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue } catch { }
    }
}

if ($StopServer) {
    $procs = @(Get-LocalServerProcess)
    if ($procs.Count -eq 0) { Warn "沒有找到正在執行的 GTA6Coop 伺服器"; exit 0 }
    foreach ($p in $procs) {
        try { Stop-Tree $p.Id; Good "已停止伺服器 PID $($p.Id)" } catch { Bad "停止失敗：$($_.Exception.Message)" }
    }
    exit 0
}

# ------------------------------------------------------------------ 開視窗的函式
function Find-BrowserExe([string]$which) {
    $edge = @(
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    $chrome = @(
        "C:\Program Files\Google\Chrome\Application\chrome.exe",
        "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        (Join-Path $env:LOCALAPPDATA "Google\Chrome\Application\chrome.exe")
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1

    switch ($which) {
        "edge"   { return $edge }
        "chrome" { return $chrome }
        "auto"   { if ($edge) { return $edge } elseif ($chrome) { return $chrome } else { return $null } }
        default  { return $null }
    }
}

function Open-PanelWindow([string]$url) {
    $exe = Find-BrowserExe $Browser
    if (-not $exe) {
        Warn "找不到 Edge 或 Chrome，改用預設瀏覽器開分頁（關閉分頁不會停掉伺服器）"
        Start-Process $url
        return $null
    }
    Info "使用 $([IO.Path]::GetFileName($exe)) 的 app 模式開視窗…"
    # 用獨立的 user-data-dir：Edge 會為它開一個獨立行程，視窗關掉我們才等得到結束
    $args = @(
        "--app=$url",
        "--user-data-dir=$profileDir",
        "--window-size=$Width,$Height",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-features=msEdgeSidebarV2"
    )
    return Start-Process -FilePath $exe -ArgumentList $args -PassThru
}

function Wait-Dashboard([string]$url, [int]$timeoutSec = 15) {
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($r.StatusCode -eq 200) { return $true }
        } catch { }
        Start-Sleep -Milliseconds 300
    }
    return $false
}

# ------------------------------------------------------------------ 遠端模式
if ($RemoteServer) {
    $base = $RemoteServer.TrimEnd('/')
    if ($base -notmatch '^https?://') { $base = "http://$base" }
    if ($base -notmatch ':\d+$') { $base = "${base}:$DashboardPort" }
    $url = "$base/"
    if ($Token) { $url = "$base/?token=$([uri]::EscapeDataString($Token))" }
    Info "遠端面板：$url"
    $proc = Open-PanelWindow $url
    if ($proc) { Write-Host ""; Good "視窗已開啟（關掉視窗即可）"; $proc.WaitForExit() | Out-Null }
    exit 0
}

# ------------------------------------------------------------------ 本機模式
$existing = @(Get-LocalServerProcess)
$started = $null
$keepAlive = $false   # true = 結束本腳本時不要把伺服器一起帶走

if ($existing.Count -gt 0) {
    Info "偵測到伺服器已在執行（PID $($existing[0].Id)），直接開視窗"
} else {
    if (-not (Test-Path -LiteralPath $serverEntry)) { Bad "找不到 $serverEntry"; exit 1 }
    $node = (Get-Command node -ErrorAction SilentlyContinue)
    if (-not $node) { Bad "找不到 node，請先安裝 Node.js 18+"; exit 1 }

    $serverArgs = @(
        "`"$serverEntry`"",
        "--bind", "0.0.0.0",
        "--port", "$Port",
        "--max-players", "$MaxPlayers",
        "--hz", "$Hz",
        "--dashboard", "$DashboardPort",
        "--dashboard-bind", "127.0.0.1"
    )
    if ($Password) { $serverArgs += @("--password", "`"$Password`"") }
    if ($Token)    { $serverArgs += @("--dashboard-token", "`"$Token`"") }

    Info "啟動伺服器：UDP $Port、面板 http://127.0.0.1:$DashboardPort/"
    # 用 .cmd 包裝器在 cmd 內部做重導向。
    # 不用 Start-Process -RedirectStandardOutput：那會讓 PowerShell 在結束時
    # 等待子行程的輸出串流（伺服器一直跑 → 腳本永遠不返回）。
    $runner = Join-Path $logDir "run-server.cmd"
    $cmdText = @(
        '@echo off',
        "`"$($node.Source)`" $($serverArgs -join ' ') >> `"$logFile`" 2>&1"
    ) -join "`r`n"
    Set-Content -LiteralPath $runner -Value $cmdText -Encoding OEM
    $started = Start-Process -FilePath $runner -WindowStyle Hidden -PassThru
}


try {
    $tokenQs = if ($Token) { "?token=$([uri]::EscapeDataString($Token))" } else { "" }
    $healthUrl = "http://127.0.0.1:$DashboardPort/healthz$tokenQs"

    if (-not (Wait-Dashboard $healthUrl 15)) {
        Bad "面板沒有回應（http://127.0.0.1:$DashboardPort/healthz）"
        if (Test-Path -LiteralPath $logFile) {
            Warn "伺服器日誌尾巴："
            Get-Content -LiteralPath $logFile -Tail 20
        }
        if ($started -and -not $started.HasExited) { Stop-Tree $started.Id }
        exit 1
    }
    Good "面板已就緒"

    if ($NoWindow) {
        $keepAlive = $true
        Write-Host ""
        Good "伺服器在背景執行中（PID $($started.Id)）"
        Write-Host "  面板：http://127.0.0.1:$DashboardPort/"
        Write-Host "  日誌：$logFile"
        Write-Host "  停止：pwsh -File `"$($MyInvocation.MyCommand.Path)`" -StopServer"
        exit 0
    }

    $panelUrl = "http://127.0.0.1:$DashboardPort/$tokenQs"
    $proc = Open-PanelWindow $panelUrl
    if ($proc) {
        Write-Host ""
        Good "視窗已開啟。關掉視窗 = 關掉伺服器。"
        Write-Host "  UDP $Port  面板 $panelUrl"
        $proc.WaitForExit() | Out-Null
        Info "視窗已關閉，正在停止伺服器…"
    } else {
        # 沒有 Edge/Chrome：伺服器留在背景，等使用者自己去關
        $keepAlive = $true
        Write-Host ""
        Warn "伺服器仍在背景執行（PID $($started.Id)），面板：$panelUrl"
        Write-Host "  停止：pwsh -File `"$($MyInvocation.MyCommand.Path)`" -StopServer"
        exit 0
    }
}
finally {
    if (-not $keepAlive -and $started -and -not $started.HasExited) {
        try { Stop-Tree $started.Id; Good "伺服器已停止" } catch { }
    }
}
