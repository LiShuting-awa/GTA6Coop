# GTA6Coop 朋友端安裝腳本（放在「一鍵包」裡，由 安裝到LARP.bat 呼叫）
#
# 做什麼：把 ViceHook.dll / GTA6Coop.asi / GTA6Coop.ini 複製到 LARP 的 mods 目錄。
# 不碰遊戲檔案、不碰存檔、不碰著色器快取。
param(
    [string]$LarpDir = "",
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$packDir = Split-Path -Parent $MyInvocation.MyCommand.Path

function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }

function Find-LarpRoot([string]$Hint) {
    $tries = @()
    if ($Hint) { $tries += $Hint }
    $tries += @(
        (Join-Path $env:USERPROFILE "Desktop\larp"),
        (Join-Path $env:USERPROFILE "OneDrive\Desktop\larp"),
        "C:\larp", "D:\larp"
    )
    foreach ($t in $tries) {
        if ($t -and (Test-Path -LiteralPath (Join-Path $t "bin\larp.exe"))) {
            return (Resolve-Path -LiteralPath $t).Path
        }
    }
    return $null
}

$larp = Find-LarpRoot $LarpDir
if (-not $larp) {
    Bad "找不到 LARP 安裝（需要包含 bin\larp.exe 的資料夾）。"
    Write-Host ""
    Write-Host "  請確認你已經能用 LARP 進入遊戲，然後："
    Write-Host "   1. 找到你放 LARP 的資料夾（通常桌面上的 larp）"
    Write-Host "   2. 把該資料夾拖到這個視窗，或執行："
    Write-Host "      powershell -ExecutionPolicy Bypass -File `"$($MyInvocation.MyCommand.Path)`" -LarpDir `"C:\你的\larp`""
    Write-Host ""
    Read-Host "按 Enter 關閉"
    exit 1
}

$mods = Join-Path $larp "mods"
New-Item -ItemType Directory -Path $mods -Force | Out-Null
Info "LARP 目錄：$larp"
Info "mods 目錄：$mods"

if ($Uninstall) {
    foreach ($f in @("GTA6Coop.asi", "GTA6Coop.ini", "GTA6Coop.log", "GTA6Coop.loadfail.log")) {
        $p = Join-Path $mods $f
        if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force; Warn "已刪除 $f" }
    }
    Warn "ViceHook.dll 保留（可能還有其他外掛在用）。"
    Good "卸載完成（下次啟動生效）"
    Read-Host "按 Enter 關閉"
    exit 0
}

# 遊戲版本檢查
$gameDirFile = Join-Path $larp "game-dir.txt"
if (Test-Path -LiteralPath $gameDirFile) {
    $gameDir = (Get-Content -LiteralPath $gameDirFile -TotalCount 1).Trim()
    $exe = Join-Path $gameDir "game_scarlett_master.exe"
    if (Test-Path -LiteralPath $exe) {
        $b = [IO.File]::ReadAllBytes($exe)
        $pe = [BitConverter]::ToInt32($b, 0x3C)
        $ts = [BitConverter]::ToUInt32($b, $pe + 8)
        if ($ts -eq 1794606036) {
            Good ("遊戲版本符合 v1.0.2.1（PE timestamp 0x{0:X8}）" -f $ts)
        } else {
            Bad ("你的遊戲版號是 0x{0:X8}，本插件需要 0x6AF783D4（v1.0.2.1）。" -f $ts)
            Warn "版本不同會導致 native 位移錯誤，插件會拒絕運作。請改用相同版本的遊戲包。"
        }
    }
}

$running = @(Get-Process -Name "larp" -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
    Warn "偵測到遊戲正在執行，建議先完全退出遊戲再安裝。"
}

function Install-One([string]$srcRel, [string]$destName, [switch]$Backup) {
    $src = Join-Path $packDir $srcRel
    if (-not (Test-Path -LiteralPath $src)) { Bad "一鍵包不完整，缺少：$srcRel"; return $false }
    $dst = Join-Path $mods $destName
    if ($Backup -and (Test-Path -LiteralPath $dst)) {
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        Copy-Item -LiteralPath $dst -Destination "$dst.bak-$stamp" -Force
        Info "已備份舊的 $destName"
    }
    Copy-Item -LiteralPath $src -Destination $dst -Force
    Good ("已安裝 {0}（{1:N0} bytes）" -f $destName, (Get-Item -LiteralPath $dst).Length)
    return $true
}

$ok = $true
$ok = (Install-One "files\ViceHook.dll" "ViceHook.dll" -Backup) -and $ok
$ok = (Install-One "files\GTA6Coop.asi" "GTA6Coop.asi" -Backup) -and $ok

# 設定檔：第一次才寫，之後只更新伺服器位址（不覆蓋朋友自己改過的暱稱等設定）
$iniSrc = Join-Path $packDir "files\GTA6Coop.ini"
$iniDst = Join-Path $mods "GTA6Coop.ini"
if (Test-Path -LiteralPath $iniSrc) {
    $serverIni = Get-Content -LiteralPath $iniSrc -Raw
    if (Test-Path -LiteralPath $iniDst) {
        $cur = Get-Content -LiteralPath $iniDst -Raw
        foreach ($key in @("host", "port", "password")) {
            $m = [regex]::Match($serverIni, "(?m)^\s*$key\s*=.*$")
            if ($m.Success) {
                $cur = [regex]::Replace($cur, "(?m)^\s*$key\s*=.*$", { param($mm) $m.Value })
            }
        }
        [IO.File]::WriteAllText($iniDst, $cur, (New-Object Text.UTF8Encoding($false)))
        Info "已更新現有設定的伺服器位址（保留你的暱稱等設定）"
    } else {
        Copy-Item -LiteralPath $iniSrc -Destination $iniDst -Force
        Good "已建立設定檔 GTA6Coop.ini"
    }
} else {
    Warn "一鍵包裡沒有 GTA6Coop.ini，沿用舊設定"
}

# 伺服器清單（F7 選單用）：不存在才複製，避免蓋掉朋友自己加的伺服器
$srvSrc = Join-Path $packDir "files\GTA6Coop.servers"
$srvDst = Join-Path $mods "GTA6Coop.servers"
if (Test-Path -LiteralPath $srvSrc) {
    if (-not (Test-Path -LiteralPath $srvDst)) {
        Copy-Item -LiteralPath $srvSrc -Destination $srvDst -Force
        Good "已建立伺服器清單 GTA6Coop.servers（遊戲內 F7 可選伺服器）"
    } else {
        Info "已保留你自己的伺服器清單 GTA6Coop.servers"
    }
}
$worldsmith = Join-Path $mods "worldsmith.dll"
if (Test-Path -LiteralPath $worldsmith) {
    Warn "你的 mods 裡有 worldsmith.dll（修改器）。它和 ViceHook 都是腳本 hook，"
    Warn "  若進遊戲面板沒出現或遊戲不穩，先把 worldsmith.dll 改名再試。"
}

Write-Host ""
if ($ok) {
    Good "================ 安裝完成 ================"
    Write-Host "  1. 啟動 LARP（畫質模式 / 性能模式 皆可）"
    Write-Host "  2. 進入遊戲世界後，左上角會出現 GTA6Coop 面板"
    Write-Host "  3. 按鍵：F7 伺服器列表 / F6 重連 / F5 面板 / F3 名牌"
    Write-Host "  4. 連不上看日誌：$mods\GTA6Coop.log"
    Write-Host ""
    Write-Host "  進遊戲前想先確認伺服器通不通，可以跑："
    Write-Host "    powershell -ExecutionPolicy Bypass -File `"$packDir\check-server.ps1`" -Server 你的伺服器IP"
} else {
    Bad "安裝未完成，請看上面錯誤訊息。"
}
Read-Host "按 Enter 關閉"
