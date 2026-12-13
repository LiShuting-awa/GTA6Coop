# ============================================================================
# GTA6Coop 啟動器 — 開啟獨立視窗
#
#   pwsh -File .\launcher\window.ps1            # 啟動 launcher + 開視窗
#   pwsh -File .\launcher\window.ps1 -Stop      # 停止背景 launcher
#   pwsh -File .\launcher\window.ps1 -NoWindow  # 只啟動伺服器（背景）
# ============================================================================
param(
    [int]$Port = 8765,
    [switch]$Stop,
    [switch]$NoWindow
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$here = $PSScriptRoot
$root = Split-Path -Parent $here
$entry = Join-Path $here "server.js"
$logDir = Join-Path $env:LOCALAPPDATA "GTA6Coop\launcher"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$logFile = Join-Path $logDir "launcher.log"
$profileDir = Join-Path $logDir "window-profile"

function Say($m)  { Write-Host $m }
function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }

function Get-LauncherProcess {
    try {
        Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop |
            Where-Object { $_.CommandLine -and $_.CommandLine -match 'launcher[\\/]server\.js' } |
            ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
    } catch { @() }
}

function Stop-Tree([int]$processId) {
    try { & taskkill.exe /PID $processId /T /F 2>&1 | Out-Null }
    catch { try { Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue } catch { } }
}

if ($Stop) {
    $procs = @(Get-LauncherProcess)
    if ($procs.Count -eq 0) { Warn "啟動器沒有在執行"; exit 0 }
    foreach ($p in $procs) { Stop-Tree $p.Id; Good "已停止啟動器 PID $($p.Id)" }
    exit 0
}

function Find-Browser {
    $edge = @(
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    $chrome = @(
        "C:\Program Files\Google\Chrome\Application\chrome.exe",
        "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($edge) { return $edge }
    if ($chrome) { return $chrome }
    return $null
}

function Wait-Health([string]$url, [int]$timeoutSec = 15) {
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($r.StatusCode -eq 200) { return $true }
        } catch { }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

$existing = @(Get-LauncherProcess)
$started = $null
$keepAlive = $false

if ($existing.Count -gt 0) {
    Info "啟動器已在執行（PID $($existing[0].Id)）"
} else {
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { Bad "找不到 node，請先安裝 Node.js 18+"; exit 1 }

    # 用 .cmd 包裝器做重導向（避免 PowerShell 等待子行程串流而卡住）
    $runner = Join-Path $logDir "run-launcher.cmd"
    $text = @(
        '@echo off',
        ('"' + $node.Source + '" "' + $entry + '" --port ' + $Port + ' >> "' + $logFile + '" 2>&1')
    ) -join "`r`n"
    Set-Content -LiteralPath $runner -Value $text -Encoding OEM
    $started = Start-Process -FilePath $runner -WindowStyle Hidden -PassThru
    Info "啟動器已啟動（背景，PID $($started.Id)）"
}

try {
    $url = "http://127.0.0.1:$Port/"
    if (-not (Wait-Health ($url + 'healthz') 15)) {
        Bad "啟動器沒有回應，看日誌：$logFile"
        if (Test-Path $logFile) { Get-Content $logFile -Tail 20 }
        if ($started -and -not $started.HasExited) { Stop-Tree $started.Id }
        exit 1
    }
    Good "啟動器就緒：$url"

    if ($NoWindow) {
        $keepAlive = $true
        Say ""
        Good "啟動器在背景執行中"
        Say "  網址：$url"
        Say "  日誌：$logFile"
        Say "  停止：pwsh -File `"$($MyInvocation.MyCommand.Path)`" -Stop"
        exit 0
    }

    $browser = Find-Browser
    if (-not $browser) {
        $keepAlive = $true
        Warn "找不到 Edge/Chrome，請手動開啟：$url"
        exit 0
    }

    Remove-Item $profileDir -Recurse -Force -ErrorAction SilentlyContinue
    $proc = Start-Process -FilePath $browser -PassThru -ArgumentList @(
        "--app=$url", "--user-data-dir=$profileDir", "--window-size=1400,900",
        "--no-first-run", "--no-default-browser-check", "--disable-extensions"
    )
    Say ""
    Good "視窗已開啟。關掉視窗 = 關掉啟動器。"
    $proc.WaitForExit() | Out-Null
    Info "視窗已關閉，停止啟動器…"
}
finally {
    if (-not $keepAlive -and $started -and -not $started.HasExited) {
        Stop-Tree $started.Id
        Good "啟動器已停止"
    }
}
