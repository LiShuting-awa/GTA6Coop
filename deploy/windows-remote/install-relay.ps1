# ============================================================================
# GTA6Coop Relay — 遠端 Windows 一鍵安裝
#
# 在「要當伺服器的那台 Windows」上執行。資料夾需包含：
#   install-relay.ps1  start-relay.bat  stop-relay.bat  server\
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File .\install-relay.ps1
#   powershell -ExecutionPolicy Bypass -File .\install-relay.ps1 -Port 24888 -Name "阿明的伺服器"
#   powershell -ExecutionPolicy Bypass -File .\install-relay.ps1 -OpenFirewall -CreateTask -Start
#   powershell -ExecutionPolicy Bypass -File .\install-relay.ps1 -DryRun
#   powershell -ExecutionPolicy Bypass -File .\install-relay.ps1 -Uninstall
# ============================================================================
param(
    [string]$InstallDir = "C:\GTA6CoopRelay",
    [int]$Port = 24888,
    [string]$Name = "GTA6Coop 伺服器",
    [int]$MaxPlayers = 16,
    [switch]$OpenFirewall,
    [switch]$CreateTask,
    [switch]$Start,
    [switch]$DryRun,
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Say($m)  { Write-Host $m }
function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }

$here = $PSScriptRoot
$serverSrc = Join-Path $here "server"
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# ---------------------------------------------------------------- 卸載
if ($Uninstall) {
    Say "=== 卸載 ==="
    & (Join-Path $InstallDir "stop-relay.ps1") -Dir $InstallDir 2>$null | Out-Null
    schtasks /Delete /TN "GTA6CoopRelay" /F 2>$null | Out-Null
    Get-NetFirewallRule -DisplayName "GTA6Coop relay*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    if (Test-Path $InstallDir) { Remove-Item $InstallDir -Recurse -Force; Good "已移除 $InstallDir" }
    Good "卸載完成（Node.js 未移除）"
    exit 0
}

Say "=== GTA6Coop Relay 安裝 ==="
Info "安裝目錄：$InstallDir"
Info "連接埠：UDP $Port"
Info "伺服器名稱：$Name"
Info "管理員權限：$isAdmin"

if (-not (Test-Path $serverSrc)) { Bad "找不到 server\ 資料夾（要跟這支腳本放在一起）"; exit 1 }

# ---------------------------------------------------------------- Node
Say ""
Say "=== 檢查 Node.js ==="
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Bad "沒有安裝 Node.js（需要 18 以上）"
    Say "  安裝方式（任一）："
    Say "    1) winget install OpenJS.NodeJS.LTS"
    Say "    2) 到 https://nodejs.org/ 下載 LTS 安裝檔"
    Say "  裝完後關掉這個視窗、重新開一個再執行本腳本"
    exit 1
}
$ver = (& node --version).Trim()
$major = [int](($ver -replace '^v','') -split '\.')[0]
if ($major -lt 18) { Bad "Node.js 版本太舊：$ver（需要 18+）"; exit 1 }
Good "Node.js $ver"

if ($DryRun) {
    Say ""
    Info "DryRun：以下動作不會執行"
    Say "  · 複製 server\ → $InstallDir"
    Say "  · 寫入 run.cmd / 啟動 $Name（UDP $Port）"
    if ($OpenFirewall) { Say "  · 新增防火牆規則 UDP $Port（需要管理員）" }
    if ($CreateTask)   { Say "  · 建立開機登入自動啟動的工作排程 GTA6CoopRelay" }
    if ($Start)        { Say "  · 立即啟動 relay" }
    Say ""
    Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.InterfaceAlias -match 'Radmin' } |
        ForEach-Object { Info "偵測到 Radmin VPN：$($_.IPAddress)（朋友連這個位址）" }
    exit 0
}

# ---------------------------------------------------------------- 複製
Say ""
Say "=== 安裝檔案 ==="
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
Copy-Item (Join-Path $serverSrc "*") $InstallDir -Recurse -Force
foreach ($sf in @("start-relay.ps1", "stop-relay.ps1", "start-relay.bat", "stop-relay.bat")) {
    $p = Join-Path $here $sf
    if (Test-Path $p) { Copy-Item $p (Join-Path $InstallDir $sf) -Force }
}
Good "已複製 server\ → $InstallDir"

$runCmd = Join-Path $InstallDir "run.cmd"
$logFile = Join-Path $InstallDir "relay.log"
$lines = @(
    '@echo off',
    'chcp 65001 >nul',
    ('cd /d "' + $InstallDir + '"'),
    ('node "' + (Join-Path $InstallDir 'index.js') + '" --bind 0.0.0.0 --port ' + $Port + ' --max-players ' + $MaxPlayers + ' --name "' + $Name + '" --dashboard 8080 >> "' + $logFile + '" 2>&1')
) -join "`r`n"
Set-Content -LiteralPath $runCmd -Value $lines -Encoding OEM
Good "已寫入 run.cmd（面板：http://127.0.0.1:8080/）"

# ---------------------------------------------------------------- 防火牆
if ($OpenFirewall) {
    Say ""
    Say "=== 防火牆 ==="
    if (-not $isAdmin) {
        Warn "需要管理員權限才能加防火牆規則 —— 請用「以系統管理員身分執行」重跑，或手動放行："
        Say  "  控制台 → Windows Defender 防火牆 → 進階設定 → 輸入規則 → 新增 UDP $Port"
    } else {
        try {
            Get-NetFirewallRule -DisplayName "GTA6Coop relay*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
            New-NetFirewallRule -DisplayName "GTA6Coop relay (UDP $Port)" -Direction Inbound -Protocol UDP -LocalPort $Port -Action Allow -Profile Any -ErrorAction Stop | Out-Null
            Good "已放行 UDP $Port（所有網路設定檔，含 Radmin VPN）"
        } catch { Warn ("防火牆規則建立失敗：" + $_.Exception.Message) }
    }
} else {
    Info "未指定 -OpenFirewall（朋友連不上時再加，或手動放行 UDP $Port）"
}

# ---------------------------------------------------------------- 排程
if ($CreateTask) {
    Say ""
    Say "=== 開機自動啟動 ==="
    try {
        schtasks /Create /TN "GTA6CoopRelay" /TR ("`"" + $runCmd + "`"") /SC ONLOGON /RL HIGHEST /F 2>&1 | Out-Null
        Good "已建立工作排程 GTA6CoopRelay（登入時自動啟動）"
    } catch { Warn ("建立排程失敗：" + $_.Exception.Message) }
}

# ---------------------------------------------------------------- 啟動
if ($Start) {
    Say ""
    Say "=== 啟動 ==="
    & (Join-Path $InstallDir "start-relay.ps1") -Dir $InstallDir | Out-Null
    Start-Sleep -Seconds 3
    $udp = @(Get-NetUDPEndpoint -LocalPort $Port -ErrorAction SilentlyContinue)
    if ($udp.Count -gt 0) {
        Good "relay 正在監聽 UDP $Port"
    } else {
        Warn "還沒偵測到 UDP $Port，看日誌：$logFile"
        if (Test-Path $logFile) { Get-Content $logFile -Tail 10 | ForEach-Object { "    $_" } }
    }
}

# ---------------------------------------------------------------- 對外資訊
Say ""
Say "=== 朋友要填的位址 ==="
$radmin = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceAlias -match 'Radmin' } | ForEach-Object { $_.IPAddress })
$lan = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.PrefixOrigin -ne 'WellKnown' -and $_.InterfaceAlias -notmatch 'Radmin|Loopback' } | ForEach-Object { $_.IPAddress })
if ($radmin.Count -gt 0) { foreach ($ip in $radmin) { Say ("  Radmin VPN： " + $ip + ":" + $Port + "   ← 朋友先加入你的 Radmin 網路") } }
if ($lan.Count -gt 0)    { foreach ($ip in $lan)    { Say ("  同一個區網： " + $ip + ":" + $Port) } }
Say ""
Say "  朋友端（GTA6Coop.servers 一行）："
Say ("    " + $Name + " | " + $(if($radmin.Count){$radmin[0]}else{'<你的IP>'}) + ":" + $Port + " |")
Say ""
Say "  驗證：在另一台電腦執行 tools\check-server.ps1 -Server <上面的IP> -Port $Port"
Say "  面板：http://127.0.0.1:8080/（只在本機開；要遠端看用 SSH 通道或 tools\server-window.ps1 -RemoteServer）"
