# ============================================================================
# 插件切換器 — 在多個聯機插件版本之間 A/B 測試
#
# 目的：ViceHook 一次只該載入一個聯機插件。這個腳本把「當前啟用的 .asi」
# 收進 _disabled\ 並換上指定變體，避免兩個插件同時跑、互相搶玩家實體。
#
# 變體放在：mods\_variants\<變體名>\*.asi（可選 .ini 一起放）
#
# 用法：
#   pwsh -File .\tools\switch-plugin.ps1 -List
#   pwsh -File .\tools\switch-plugin.ps1 -Use gta6coop-v1.1.0
#   pwsh -File .\tools\switch-plugin.ps1 -Restore          # 還原上一次被換下的
#
# 安全規則：永遠不會動 ViceHook.dll / ViceMenu.asi / worldsmith.dll / 日誌。
# ============================================================================
param(
    [switch]$List,
    [string]$Use = "",
    [switch]$Restore,
    [switch]$Disable,
    [string]$ModsDir = ""
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Say($m)  { Write-Host $m }
function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }

if (-not $ModsDir) {
    $candidates = @(
        (Join-Path $env:USERPROFILE 'Desktop\larp\mods'),
        (Join-Path $env:USERPROFILE 'OneDrive\Desktop\larp\mods'),
        'C:\larp\mods'
    )
    $ModsDir = $candidates | Where-Object { Test-Path (Join-Path $_ 'ViceHook.dll') } | Select-Object -First 1
}
if (-not $ModsDir -or -not (Test-Path $ModsDir)) { Bad "找不到 LARP 的 mods 目錄（用 -ModsDir 指定）"; exit 1 }
Info "mods：$ModsDir"

$VariantsDir = Join-Path $ModsDir '_variants'
$DisabledDir = Join-Path $ModsDir '_disabled'
New-Item -ItemType Directory -Path $VariantsDir -Force | Out-Null
New-Item -ItemType Directory -Path $DisabledDir -Force | Out-Null

# 絕不碰的檔案
$Protected = @('ViceHook.dll', 'ViceMenu.asi', 'worldsmith.dll')

function Get-ActivePlugin {
    Get-ChildItem $ModsDir -File -Filter '*.asi' -ErrorAction SilentlyContinue |
        Where-Object { $Protected -notcontains $_.Name }
}

function Get-Variant([string]$name) {
    $dir = Join-Path $VariantsDir $name
    if (-not (Test-Path $dir)) { return $null }
    $asi = @(Get-ChildItem $dir -File -Filter '*.asi' -ErrorAction SilentlyContinue)
    if ($asi.Count -eq 0) { return $null }
    return [pscustomobject]@{ Name = $name; Dir = $dir; Asi = $asi[0]; Ini = (Get-ChildItem $dir -File -Filter '*.ini' -ErrorAction SilentlyContinue | Select-Object -First 1) }
}

function Test-GameRunning {
    @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
        $_.ProcessName -match '^(larp|game_scarlett_master|GTA6|GTAVI)'
    }).Count -gt 0
}

if ($Disable) {
    if (Test-GameRunning) { Bad "遊戲正在執行，請先完全關閉再隔離插件"; exit 1 }
    $active = @(Get-ActivePlugin)
    if ($active.Count -eq 0) { Warn "mods 裡已經沒有聯機插件（目前就是隔離狀態）"; exit 0 }
    $dir = Join-Path $DisabledDir ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-disabled')
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    foreach ($a in $active) {
        Move-Item $a.FullName (Join-Path $dir $a.Name) -Force
        Good ("已隔離：{0}（{1:N1} KB）" -f $a.Name, ($a.Length / 1KB))
    }
    foreach ($cfg in @('GTA6Coop.ini', 'GTA6Coop.servers', 'GTA6Coop.lastserver')) {
        $p = Join-Path $ModsDir $cfg
        if (Test-Path $p) { Copy-Item $p (Join-Path $dir $cfg) -Force }
    }
    Say ""
    Say  "  位置：$dir"
    Say  "  設定檔仍留在 mods\，重新啟用時沿用，不需要重填"
    Say  "  還原：pwsh -File .\tools\switch-plugin.ps1 -Use gta6coop-v1.1.0"
    exit 0
}
if ($List -or (-not $Use -and -not $Restore)) {
    $active = @(Get-ActivePlugin)
    Say ""
    Say "=== 目前啟用 ==="
    if ($active.Count -eq 0) { Warn "  mods 裡沒有任何聯機插件 .asi" }
    foreach ($a in $active) {
        $h = (Get-FileHash $a.FullName -Algorithm SHA256).Hash.Substring(0, 12)
        Say ("  {0,-22} {1,8:N1} KB  {2}" -f $a.Name, ($a.Length / 1KB), $h)
    }
    Say ""
    Say "=== 可用變體（mods\_variants\）==="
    $found = 0
    Get-ChildItem $VariantsDir -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $v = Get-Variant $_.Name
        if ($v) {
            $found++
            $h = (Get-FileHash $v.Asi.FullName -Algorithm SHA256).Hash.Substring(0, 12)
            $mark = if ($active | Where-Object { $_.Name -eq $v.Asi.Name }) { "  ← 啟用中" } else { "" }
            Say ("  {0,-22} {1,8:N1} KB  {2}  {3}{4}" -f $v.Name, ($v.Asi.Length / 1KB), $h, $v.Asi.Name, $mark)
        }
    }
    if ($found -eq 0) { Warn "  還沒有任何變體。把插件的 .asi 放進 mods\_variants\<名稱>\ 就會出現在這裡。" }
    Say ""
    Say "用法：pwsh -File .\tools\switch-plugin.ps1 -Use <變體名>"
    exit 0
}

$timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$lockDir = Join-Path $DisabledDir $timestamp

if ($Restore) {
    $last = Get-ChildItem $DisabledDir -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $last) { Warn "沒有可還原的備份（_disabled 是空的）"; exit 0 }
    Info "還原自：$($last.Name)"
} else {
    $v = Get-Variant $Use
    if (-not $v) {
        Bad "找不到變體：$Use"
        Say "  可用變體請用 -List 查看；或建立資料夾 mods\_variants\$Use\ 並放入 .asi"
        exit 1
    }
    if (Test-GameRunning) { Bad "遊戲正在執行，請先完全關閉再切換插件"; exit 1 }

    New-Item -ItemType Directory -Path $lockDir -Force | Out-Null
    $active = @(Get-ActivePlugin)
    foreach ($a in $active) {
        Move-Item $a.FullName (Join-Path $lockDir $a.Name) -Force
        Info "已收起重啟用中的：$($a.Name)"
    }
    # 保留舊 ini 到備份，再放入變體的 ini
    $modIni = Join-Path $ModsDir 'GTA6Coop.ini'
    if ((Test-Path $modIni) -and -not (Test-Path (Join-Path $lockDir 'GTA6Coop.ini'))) {
        Copy-Item $modIni (Join-Path $lockDir 'GTA6Coop.ini') -Force
    }

    Copy-Item $v.Asi.FullName (Join-Path $ModsDir $v.Asi.Name) -Force
    if ($v.Ini) { Copy-Item $v.Ini.FullName (Join-Path $ModsDir $v.Ini.Name) -Force }
    $h = (Get-FileHash (Join-Path $ModsDir $v.Asi.Name) -Algorithm SHA256).Hash.Substring(0, 12)
    Good ("已切換到：{0}（{1:N1} KB，{2}）" -f $v.Name, ($v.Asi.Length / 1KB), $h)
    if (-not $v.Ini) { Warn "這個變體沒有附 .ini，沿用 mods 裡現有的設定" }
    Say ""
    Say "  下一步：用 LARP 啟動遊戲，按 F7 看選單、F5 看 HUD"
    Say "  要換回：pwsh -File .\tools\switch-plugin.ps1 -Restore"
    exit 0
}

# -Restore 流程
if (Test-GameRunning) { Bad "遊戲正在執行，請先完全關閉再還原"; exit 1 }
foreach ($f in @(Get-ChildItem $last.FullName -File -Filter '*.asi' -ErrorAction SilentlyContinue)) {
    $target = Join-Path $ModsDir $f.Name
    if (Test-Path $target) { Move-Item $target (Join-Path $last.FullName ($f.Name + '.replaced')) -Force }
    Copy-Item $f.FullName $target -Force
    Good "已還原：$($f.Name)"
}
