# ============================================================================
# 打包「遠端 relay 部署包」→ dist\GTA6CoopRelay-win.zip
#
# 內容：install-relay.ps1 / start-relay.bat / stop-relay.bat / README.md / server\
#
# 用法：pwsh -File .\deploy\windows-remote\pack-remote.ps1
#       pwsh -File .\deploy\windows-remote\pack-remote.ps1 -OutPath D:\share\relay.zip
# ============================================================================
param(
    [string]$OutPath = ""
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$here = $PSScriptRoot
$root = Split-Path -Parent (Split-Path -Parent $here)
$serverDir = Join-Path $root "server"
if (-not (Test-Path $serverDir)) { Write-Host "[X] 找不到 server\ 資料夾：$serverDir" -ForegroundColor Red; exit 1 }

if (-not $OutPath) { $OutPath = Join-Path $root "dist\GTA6CoopRelay-win.zip" }
$outDir = Split-Path -Parent $OutPath
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

$stage = Join-Path $env:TEMP ("gta6coop-relay-pack-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$pkg = Join-Path $stage "GTA6CoopRelay"
New-Item -ItemType Directory -Path $pkg -Force | Out-Null

Write-Host "[i] 打包目錄：$pkg" -ForegroundColor Cyan

# 腳本與說明
foreach ($f in @('install-relay.ps1', 'start-relay.ps1', 'stop-relay.ps1', 'start-relay.bat', 'stop-relay.bat', 'README.md')) {
    $src = Join-Path $here $f
    if (Test-Path $src) { Copy-Item $src (Join-Path $pkg $f) -Force }
    else { Write-Host "[!] 缺少 $f（略過）" -ForegroundColor Yellow }
}

# server（不含 test 與非必要檔案，保留 index/lib/public/package.json/README）
$srvOut = Join-Path $pkg "server"
New-Item -ItemType Directory -Path $srvOut -Force | Out-Null
foreach ($item in @('index.js', 'package.json', 'README.md', 'lib', 'public')) {
    $src = Join-Path $serverDir $item
    if (Test-Path $src) { Copy-Item $src (Join-Path $srvOut $item) -Recurse -Force }
}
# 驗證工具（朋友端/伺服器端都能用）
$checkSrc = Join-Path $root "tools\check-server.ps1"
if (Test-Path $checkSrc) { Copy-Item $checkSrc (Join-Path $pkg "check-server.ps1") -Force }
# 自測工具（方便遠端驗證）
$testDir = Join-Path $serverDir "test"
if (Test-Path $testDir) { Copy-Item $testDir (Join-Path $srvOut "test") -Recurse -Force }

$files = @(Get-ChildItem $pkg -Recurse -File)
$bytes = ($files | Measure-Object Length -Sum).Sum
Write-Host ("[i] 內容 {0} 個檔案，{1:N1} MB" -f $files.Count, ($bytes / 1MB)) -ForegroundColor Cyan

# Windows PowerShell 5.1 只認「有 BOM 的 UTF-8」；沒有 BOM 會把中文讀成亂碼並解析失敗。
# 所以打包時把 .ps1 全部轉成 UTF-8 with BOM。
$utf8bom = New-Object System.Text.UTF8Encoding($true)
Get-ChildItem $pkg -Recurse -File -Filter '*.ps1' | ForEach-Object {
    $text = [IO.File]::ReadAllText($_.FullName, [Text.Encoding]::UTF8)
    [IO.File]::WriteAllText($_.FullName, $text, $utf8bom)
}
Write-Host "[i] 已把 .ps1 轉成 UTF-8 with BOM（PowerShell 5.1 相容）" -ForegroundColor Cyan
if (Test-Path $OutPath) { Remove-Item $OutPath -Force }
Compress-Archive -Path (Join-Path $pkg '*') -DestinationPath $OutPath -CompressionLevel Optimal
$size = (Get-Item $OutPath).Length
$hash = (Get-FileHash $OutPath -Algorithm SHA256).Hash

Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "[OK] 已產出：$OutPath" -ForegroundColor Green
Write-Host ("     {0:N1} MB   SHA-256 {1}" -f ($size / 1MB), $hash.Substring(0, 16)) -ForegroundColor Green
Write-Host ""
Write-Host "  搬到那台 Windows 伺服器 → 解壓 → 以管理員開 PowerShell：" -ForegroundColor Cyan
Write-Host "    powershell -ExecutionPolicy Bypass -File .\install-relay.ps1 -OpenFirewall -CreateTask -Start" -ForegroundColor White
