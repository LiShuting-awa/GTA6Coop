# GTA6Coop 部署腳本
#
# 把 ViceHook.dll + GTA6Coop.asi + GTA6Coop.ini 裝進 LARP 的 mods 目錄。
#
# 用法：
#   pwsh -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Server 1.2.3.4 -PlayerName "阿明"
#   pwsh -ExecutionPolicy Bypass -File .\scripts\install.ps1 -LarpDir "C:\Users\me\Desktop\larp" -Port 24888
#   pwsh -ExecutionPolicy Bypass -File .\scripts\install.ps1 -WithViceMenu      # 另外裝 ViceMenu 作弊選單（F4）
param(
    [string]$LarpDir = "",
    [string]$Server  = "127.0.0.1",
    [int]   $Port    = 24888,
    [string]$PlayerName = "玩家",
    [string]$ServerLabel = "我的伺服器",
    [string]$Password = "",
    [switch]$WithViceMenu,
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$projDir  = Split-Path -Parent $PSScriptRoot
$vendor   = Join-Path $projDir "vendor\vicehook"
$distAsi  = Join-Path $projDir "dist\GTA6Coop.asi"
$iniEx    = Join-Path $projDir "plugin\GTA6Coop.ini.example"

function Say($m)  { Write-Host $m }
function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }

function Find-LarpRoot {
    param([string]$Hint)
    $tries = @()
    if ($Hint) { $tries += $Hint }
    $tries += @(
        (Join-Path $env:USERPROFILE "Desktop\larp"),
        (Join-Path $env:USERPROFILE "OneDrive\Desktop\larp"),
        (Join-Path (Split-Path -Parent $projDir) "larp")
    )
    foreach ($t in $tries) {
        if ($t -and (Test-Path -LiteralPath (Join-Path $t "bin\larp.exe"))) { return (Resolve-Path -LiteralPath $t).Path }
    }
    return $null
}

$larp = Find-LarpRoot -Hint $LarpDir
if (-not $larp) {
    Bad "找不到 LARP 安裝（需要包含 bin\larp.exe 的資料夾）。"
    Say "  請用 -LarpDir 指定，例如：-LarpDir `"%USERPROFILE%\Desktop\larp`""
    exit 1
}
$mods = Join-Path $larp "mods"
New-Item -ItemType Directory -Path $mods -Force | Out-Null
Info "LARP 目錄：$larp"
Info "mods 目錄：$mods"

# ---- 卸載 ----------------------------------------------------------------
if ($Uninstall) {
    foreach ($f in @("GTA6Coop.asi", "GTA6Coop.ini", "GTA6Coop.log", "GTA6Coop.loadfail.log")) {
        $p = Join-Path $mods $f
        if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force; Warn "已刪除 $f" }
    }
    Warn "ViceHook.dll 保留（可能還有其他外掛在用）。要一起移除請自己刪。"
    Good "卸載完成（遊戲下次啟動生效）"
    exit 0
}

# ---- 前置檢查 ------------------------------------------------------------
$running = @(Get-Process -Name "larp" -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
    Warn "偵測到 larp.exe 正在執行。建議先完全退出遊戲，否則 DLL 可能被鎖住。"
}

# 遊戲本體版本檢查
$gameDirFile = Join-Path $larp "game-dir.txt"
$gameOk = $false
if (Test-Path -LiteralPath $gameDirFile) {
    $gameDir = (Get-Content -LiteralPath $gameDirFile -TotalCount 1).Trim()
    $exe = Join-Path $gameDir "game_scarlett_master.exe"
    if (Test-Path -LiteralPath $exe) {
        $b = [IO.File]::ReadAllBytes($exe)
        $pe = [BitConverter]::ToInt32($b, 0x3C)
        $ts = [BitConverter]::ToUInt32($b, $pe + 8)
        if ($ts -eq 1794606036) {
            $gameOk = $true
            Good ("遊戲版本符合 v1.0.2.1（PE timestamp 0x{0:X8}）" -f $ts)
        } else {
            Warn ("遊戲版號 0x{0:X8} 與預期的 0x6AF783D4 不同，native 可能對不上，插件會拒絕運作。" -f $ts)
        }
    } else {
        Warn "game-dir.txt 指向的遊戲目錄找不到 game_scarlett_master.exe：$gameDir"
    }
} else {
    Warn "LARP 還沒設定遊戲目錄（找不到 game-dir.txt）。請先跑一次【設置遊戲目錄】。"
}

# ---- 備份 + 複製 ---------------------------------------------------------
function Install-File([string]$src, [string]$name) {
    if (-not (Test-Path -LiteralPath $src)) { Bad "來源不存在：$src"; return $false }
    $dst = Join-Path $mods $name
    if (Test-Path -LiteralPath $dst) {
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        Copy-Item -LiteralPath $dst -Destination "$dst.bak-$stamp" -Force
        Info "已備份舊的 $name -> $name.bak-$stamp"
    }
    Copy-Item -LiteralPath $src -Destination $dst -Force
    $len = (Get-Item -LiteralPath $dst).Length
    Good ("已安裝 {0}（{1:N0} bytes）" -f $name, $len)
    return $true
}

if (-not (Test-Path -LiteralPath $distAsi)) {
    Bad "找不到 $distAsi"
    Say "  請先建置：pwsh -ExecutionPolicy Bypass -File `"$(Join-Path $projDir 'plugin\build\build.ps1')`""
    exit 1
}

$ok = $true
$ok = (Install-File (Join-Path $vendor "ViceHook.dll") "ViceHook.dll") -and $ok
$ok = (Install-File $distAsi "GTA6Coop.asi") -and $ok
if ($WithViceMenu) { $ok = (Install-File (Join-Path $vendor "ViceMenu.asi") "ViceMenu.asi") -and $ok }

# ---- 產生設定檔 ----------------------------------------------------------
$iniDst = Join-Path $mods "GTA6Coop.ini"
if (Test-Path -LiteralPath $iniDst) {
    $existing = Get-Content -LiteralPath $iniDst -Raw
    $updated = $existing
    $updated = [regex]::Replace($updated, '(?m)^\s*host\s*=.*$', "host = $Server")
    $updated = [regex]::Replace($updated, '(?m)^\s*port\s*=.*$', "port = $Port")
    $updated = [regex]::Replace($updated, '(?m)^\s*name\s*=.*$', "name = $PlayerName")
    $updated = [regex]::Replace($updated, '(?m)^\s*password\s*=.*$', "password = $Password")
    [IO.File]::WriteAllText($iniDst, $updated, (New-Object Text.UTF8Encoding($false)))
    Info "已更新現有設定檔（保留其他項目）：$iniDst"
} else {
    $text = Get-Content -LiteralPath $iniEx -Raw
    $text = [regex]::Replace($text, '(?m)^\s*host\s*=.*$', "host = $Server")
    $text = [regex]::Replace($text, '(?m)^\s*port\s*=.*$', "port = $Port")
    $text = [regex]::Replace($text, '(?m)^\s*name\s*=.*$', "name = $PlayerName")
    $text = [regex]::Replace($text, '(?m)^\s*password\s*=.*$', "password = $Password")
    [IO.File]::WriteAllText($iniDst, $text, (New-Object Text.UTF8Encoding($false)))
    Good "已建立設定檔：$iniDst"
}

# ---- 伺服器清單（F7 選單用）----------------------------------------------
$serversDst = Join-Path $mods "GTA6Coop.servers"
$serversSrc = Join-Path $projDir "plugin\GTA6Coop.servers.example"
$entryLine = "$ServerLabel | $Server`:$Port | $Password"
if (-not (Test-Path -LiteralPath $serversDst)) {
    if (Test-Path -LiteralPath $serversSrc) {
        $txt = [IO.File]::ReadAllText($serversSrc, [Text.Encoding]::UTF8)
        $txt = [regex]::Replace($txt, '(?m)^本機伺服器 \|.*$', $entryLine)
        [IO.File]::WriteAllText($serversDst, $txt, (New-Object Text.UTF8Encoding($false)))
        Good "已建立伺服器清單：$serversDst"
    }
} else {
    $cur = [IO.File]::ReadAllText($serversDst, [Text.Encoding]::UTF8)
    if ($cur -notmatch [regex]::Escape("$Server`:$Port")) {
        [IO.File]::WriteAllText($serversDst, $entryLine + "`r`n" + $cur, (New-Object Text.UTF8Encoding($false)))
        Info "已把 $Server`:$Port 加進現有伺服器清單最前面"
    } else {
        Info "伺服器清單已包含 $Server`:$Port"
    }
}

# ---- 提醒衝突 ------------------------------------------------------------
$worldsmith = Join-Path $mods "worldsmith.dll"
if (Test-Path -LiteralPath $worldsmith) {
    Warn "mods 目錄裡有 worldsmith.dll（WorldSmith 修改器）。它和 ViceHook 都是腳本 hook，"
    Warn "  兩者同時載入可能互相干擾。若進遊戲後聯機面板沒出現或遊戲不穩，"
    Warn "  先把 worldsmith.dll 改名（例如 worldsmith.dll.off）再試。"
}

Write-Host ""
Good "================ 部署完成 ================"
Say "  1. 啟動遊戲：雙擊 LARP 的【畫質模式運行遊戲.cmd】或【性能模式運行遊戲.cmd】"
Say "  2. 進到遊戲世界後，左上角應出現 GTA6Coop 狀態面板（F7 開關）"
Say "  3. 遊戲內按鍵：F6 重連 / F7 開關面板 / F3 開關名牌"
Say "  4. 連不上時看日誌：$(Join-Path $mods 'GTA6Coop.log')"
Say "     以及 ViceHook 日誌：$(Join-Path $mods 'ViceHook.log')"
Say "  5. 伺服器端：node server\index.js --port $Port"
if (-not $gameOk) { Warn "注意：遊戲版本檢查未通過，插件可能不會運作。" }
