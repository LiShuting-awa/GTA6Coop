# ============================================================================
# 網路代理切換（Windows WinINET + WinHTTP + 環境變數）
#
# 為什麼需要這支：
#   加速器（FLASH-CAT 等）啟動時會把「系統 proxy」指到 127.0.0.1:8086。
#   如果加速器核心沒在跑、或遊戲/反作弊不該走代理，就會出現：
#     Failed to connect to 127.0.0.1 port 8086 ... Connection refused
#   （BattlEye、Escape from Tarkov、部分啟動器都會中）
#
# 用法：
#   pwsh -File .\tools\proxy-mode.ps1 -Status     # 看目前設定
#   pwsh -File .\tools\proxy-mode.ps1 -Off        # 直連（玩遊戲、BattlEye 更新前用）
#   pwsh -File .\tools\proxy-mode.ps1 -On         # 恢復加速器代理（預設 127.0.0.1:8086）
#   pwsh -File .\tools\proxy-mode.ps1 -On -Port 7890
#
# 註：WinHTTP 的修改需要管理員；非管理員會跳過並提示。
# ============================================================================
param(
    [switch]$Status,
    [switch]$Off,
    [switch]$On,
    [int]$Port = 8086,
    [switch]$KeepEnv
)

$ErrorActionPreference = "Continue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Say($m)  { Write-Host $m }
function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }

$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ProxyInet {
  [DllImport("wininet.dll")] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);
}
"@
function Notify-Change {
    [void][ProxyInet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)  # SETTINGS_CHANGED
    [void][ProxyInet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)  # REFRESH
}

function Show-Status {
    $r = Get-ItemProperty $key -ErrorAction SilentlyContinue
    Say ""
    Say "=== 系統 proxy（WinINET）==="
    Say ("  ProxyEnable  : " + $r.ProxyEnable + $(if ($r.ProxyEnable -eq 1) { "  （走代理）" } else { "  （直連）" }))
    Say ("  ProxyServer  : " + $(if ($r.ProxyServer) { $r.ProxyServer } else { '（未設定）' }))
    Say ("  ProxyOverride: " + $(if ($r.ProxyOverride) { $r.ProxyOverride } else { '（未設定）' }))
    Say ""
    Say "=== WinHTTP（服務/反作弊/部分啟動器用）==="
    netsh winhttp show proxy 2>&1 | ForEach-Object { "  $_" }
    Say ""
    Say "=== 環境變數 ==="
    foreach ($v in @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY')) {
        $u = [Environment]::GetEnvironmentVariable($v, 'User')
        $m = [Environment]::GetEnvironmentVariable($v, 'Machine')
        Say ("  {0,-12} User={1}  Machine={2}" -f $v, $(if ($u) { $u } else { '（無）' }), $(if ($m) { $m } else { '（無）' }))
    }
    Say ""
    Say "=== 8086 埠狀態 ==="
    $c = Test-NetConnection 127.0.0.1 -Port 8086 -WarningAction SilentlyContinue
    Say ("  127.0.0.1:8086 → " + $(if ($c.TcpTestSucceeded) { 'LISTENING（加速器有跑）' } else { '沒有聽（若 proxy 指向它會連不上）' }))
    Say ""
}

if ($Status -or (-not $Off -and -not $On)) {
    Show-Status
    Say "用法：-Off（直連） / -On（恢復代理） / -Status"
    exit 0
}

if ($Off) {
    $bak = Join-Path $env:TEMP ('proxy-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.reg')
    reg export "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" $bak /y 2>&1 | Out-Null
    Info "已備份目前設定 → $bak"

    Set-ItemProperty $key -Name ProxyEnable -Value 0 -Type DWord
    Notify-Change
    Good "WinINET：已改為直連（ProxyEnable=0）"

    if ($isAdmin) {
        netsh winhttp reset proxy 2>&1 | Out-Null
        Good "WinHTTP：已重設為 Direct（無代理）"
    } else {
        Warn "WinHTTP 需要管理員：請用管理員執行 netsh winhttp reset proxy"
    }

    if (-not $KeepEnv) {
        foreach ($v in @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY')) {
            $u = [Environment]::GetEnvironmentVariable($v, 'User')
            if ($u) { [Environment]::SetEnvironmentVariable($v, $null, 'User'); Good "$v（User）已清除（原本 $u）" }
        }
    }

    Say ""
    $direct = & curl.exe -sS --max-time 10 -o NUL -w "%{http_code}" https://www.microsoft.com 2>$null
    if ("$direct".Trim() -eq '200') { Good "直連測試：microsoft.com 200" } else { Warn "直連測試：$direct（若失敗，可能是網路本身需要代理）" }
    exit 0
}

if ($On) {
    $r = Get-ItemProperty $key -ErrorAction SilentlyContinue
    if (-not $r.ProxyServer) {
        $srv = "http=127.0.0.1:$Port;https=127.0.0.1:$Port;socks=127.0.0.1:$Port"
        Set-ItemProperty $key -Name ProxyServer -Value $srv -Type String
        Info "ProxyServer 已設為 $srv"
    } else {
        Info "沿用現有 ProxyServer：$($r.ProxyServer)"
    }
    if (-not $r.ProxyOverride) {
        Set-ItemProperty $key -Name ProxyOverride -Value '127.0.0.1;localhost;::1;<local>' -Type String
    }
    Set-ItemProperty $key -Name ProxyEnable -Value 1 -Type DWord
    Notify-Change
    Good "WinINET：已啟用代理（ProxyEnable=1）"

    $c = Test-NetConnection 127.0.0.1 -Port $Port -WarningAction SilentlyContinue
    if (-not $c.TcpTestSucceeded) {
        Warn "127.0.0.1:$Port 沒有在聽 —— 請先把加速器開起來，否則其他程式會連不上"
    } else {
        Good "代理埠 127.0.0.1:$Port 有在聽"
    }
    Say ""
    Info "提醒：遊戲 / BattlEye / Tarkov 這類建議用 -Off 再開"
    exit 0
}
