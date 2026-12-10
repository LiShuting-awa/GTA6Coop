# GTA6Coop 朋友端一鍵包 — 產生腳本
#
# 把「朋友需要的所有東西」打包成一個 zip：ViceHook + 插件 + 已填好伺服器位址的設定 + 安裝/檢查腳本。
# 朋友解壓 → 雙擊【安裝到LARP.bat】→ 開遊戲，不用編輯任何檔案。
#
# 用法：
#   pwsh -ExecutionPolicy Bypass -File .\scripts\pack-client.ps1 -Server 1.2.3.4
#   pwsh -ExecutionPolicy Bypass -File .\scripts\pack-client.ps1 -Server play.example.com -Port 24888 -Password abc123
param(
    [Parameter(Mandatory=$true)][string]$Server,
    [int]$Port = 24888,
    [string]$Password = "",
    [string]$PlayerName = "玩家",
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$projDir = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $projDir "dist" }

function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }

$asi    = Join-Path $projDir "dist\GTA6Coop.asi"
$hook   = Join-Path $projDir "vendor\vicehook\ViceHook.dll"
$iniEx  = Join-Path $projDir "plugin\GTA6Coop.ini.example"
$instPs = Join-Path $projDir "deploy\client-pack\install-client.ps1"
$instBat= Join-Path $projDir "deploy\client-pack\安裝到LARP.bat"
$chkPs  = Join-Path $projDir "tools\check-server.ps1"
$chkBat = Join-Path $projDir "deploy\client-pack\檢查伺服器.bat"

foreach ($f in @($asi, $hook, $iniEx, $instPs, $instBat, $chkPs, $chkBat)) {
    if (-not (Test-Path -LiteralPath $f)) { Bad "缺少必要檔案：$f"; exit 1 }
}

# 暫存目錄
$name = "GTA6Coop-Client"
$stage = Join-Path $env:TEMP "gta6coop-pack-$(Get-Random)"
$root = Join-Path $stage $name
New-Item -ItemType Directory -Path (Join-Path $root "files") -Force | Out-Null

# ---- 二進位 ----
Copy-Item -LiteralPath $asi  -Destination (Join-Path $root "files\GTA6Coop.asi") -Force
Copy-Item -LiteralPath $hook -Destination (Join-Path $root "files\ViceHook.dll") -Force

# ---- 設定檔（把伺服器位址寫死）----
$ini = Get-Content -LiteralPath $iniEx -Raw
$ini = [regex]::Replace($ini, '(?m)^\s*host\s*=.*$',     "host = $Server")
$ini = [regex]::Replace($ini, '(?m)^\s*port\s*=.*$',     "port = $Port")
$ini = [regex]::Replace($ini, '(?m)^\s*name\s*=.*$',     "name = $PlayerName")
$ini = [regex]::Replace($ini, '(?m)^\s*password\s*=.*$', "password = $Password")
[IO.File]::WriteAllText((Join-Path $root "files\GTA6Coop.ini"), $ini, (New-Object Text.UTF8Encoding($false)))

# ---- 伺服器清單（F7 選單）----
$srvEx = Join-Path $projDir "plugin\GTA6Coop.servers.example"
$srvTxt = if (Test-Path -LiteralPath $srvEx) { [IO.File]::ReadAllText($srvEx, [Text.Encoding]::UTF8) } else { "" }
$srvTxt = [regex]::Replace($srvTxt, '(?m)^本機伺服器 \|.*$', "主辦人的伺服器 | $Server`:$Port | $Password")
[IO.File]::WriteAllText((Join-Path $root "files\GTA6Coop.servers"), $srvTxt, (New-Object Text.UTF8Encoding($false)))
# ---- 腳本（轉成 UTF-8 BOM：Windows PowerShell 5.1 讀無 BOM 中文會亂碼）----
function Copy-AsUtf8Bom([string]$src, [string]$dst) {
    $text = [IO.File]::ReadAllText($src, [Text.Encoding]::UTF8)
    [IO.File]::WriteAllText($dst, $text, (New-Object Text.UTF8Encoding($true)))
}
Copy-AsUtf8Bom $instPs (Join-Path $root "install-client.ps1")
Copy-AsUtf8Bom $chkPs  (Join-Path $root "check-server.ps1")
Copy-Item -LiteralPath $instBat -Destination (Join-Path $root "安裝到LARP.bat") -Force
Copy-Item -LiteralPath $chkBat  -Destination (Join-Path $root "檢查伺服器.bat") -Force

# ---- 說明文字 ----
$pwLine = if ($Password) { "有（已寫進設定檔，不用自己填）" } else { "無" }
$readme = @"
==================================================
  GTA6Coop 朋友端一鍵包
==================================================

這是什麼：
  讓你在 PC 上跑 Xbox 版 GTA VI（透過 LARP 相容層）時，
  可以跟朋友在同一個世界裡互相看到對方的位置。
  這不是官方 GTA Online，只在你朋友的私人伺服器上運作。

──────────────────────────────────────────────────
  伺服器：${Server}:${Port}
  密碼  ：${pwLine}
──────────────────────────────────────────────────

【步驟 1】先確認你已經能用 LARP 正常進入遊戲世界。
          （沒有 LARP / 沒有遊戲本體的話，這個包幫不了你）

【步驟 2】雙擊【安裝到LARP.bat】
          它會自動找到桌面上的 larp 資料夾，把檔案複製進 mods\。
          找不到的話，把 larp 資料夾拖到視窗裡即可。

【步驟 3】先確認連得上伺服器（建議，省得白等遊戲載入）
          雙擊【檢查伺服器.bat】，輸入伺服器位址與連接埠。
          看到「伺服器有回應」+ 延遲數字就可以進遊戲了。

【步驟 4】用 LARP 的【畫質模式運行遊戲.cmd】或【性能模式運行遊戲.cmd】開遊戲。
          進入世界後，左上角會出現 GTA6Coop 面板。

【遊戲內按鍵】
  F6  重新連線
  F7  顯示/隱藏狀態面板
  F3  顯示/隱藏別人頭上的名牌
  F4  ViceHook 自帶的作弊選單（不是本插件）

【注意事項】
  · 遊戲版本必須是 Xbox Series v1.0.2.1（PE timestamp 0x6AF783D4）。
    版本不同會導致插件拒絕運作。
  · 你的 mods 資料夾裡如果還有 worldsmith.dll（修改器），
    它和本插件都用腳本 hook，可能互相干擾。若面板沒出現或遊戲不穩，
    先把 worldsmith.dll 改名再試。
  · 目前只同步「位置與朝向」，別人的角色移動時會有點像滑行，
    這是正常的（v1 還不做動作同步）。
  · 連不上時看日誌： 桌面\larp\mods\GTA6Coop.log
                    桌面\larp\mods\ViceHook.log

【移除】
  雙擊【安裝到LARP.bat】後，執行
    powershell -ExecutionPolicy Bypass -File install-client.ps1 -Uninstall
  或直接刪掉 mods\GTA6Coop.asi 與 GTA6Coop.ini。
"@
[IO.File]::WriteAllText((Join-Path $root "安裝說明.txt"), $readme, (New-Object Text.UTF8Encoding($true)))

# ---- 打包 ----
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
$safe = ($Server -replace '[^\w\.\-]', '_')
$zip = Join-Path $OutDir "GTA6Coop-Client-$safe.zip"
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path (Join-Path $stage $name) -DestinationPath $zip -CompressionLevel Optimal
Remove-Item -LiteralPath $stage -Recurse -Force

$fi = Get-Item -LiteralPath $zip
Good ("已產生一鍵包：{0}  ({1:N0} KB)" -f $zip, ($fi.Length / 1KB))
Info "內容："
Get-ChildItem -LiteralPath (Split-Path -Parent $zip) -ErrorAction SilentlyContinue | Out-Null
Write-Host "  $name\"
Write-Host "    安裝到LARP.bat        ← 朋友雙擊這個"
Write-Host "    檢查伺服器.bat        ← 進遊戲前先確認連線"
Write-Host "    install-client.ps1"
Write-Host "    check-server.ps1"
Write-Host "    安裝說明.txt"
Write-Host "    files\ViceHook.dll"
Write-Host "    files\GTA6Coop.asi"
Write-Host "    files\GTA6Coop.ini    ← 伺服器已填好 ${Server}:${Port}
    files\GTA6Coop.servers ← F7 列表（可自己加其他伺服器）"
Write-Host ""
Info "把這個 zip 傳給朋友（Discord / LINE / 雲端硬碟都可以），他解壓後雙擊 bat 即可。"
