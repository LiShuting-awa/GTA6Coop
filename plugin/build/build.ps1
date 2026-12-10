# GTA6Coop 插件建置腳本
#
# 用法：
#   pwsh -ExecutionPolicy Bypass -File .\plugin\build\build.ps1
#   pwsh -ExecutionPolicy Bypass -File .\plugin\build\build.ps1 -Toolchain "C:\mingw64"
#
# 需求：可攜式 MinGW-w64（g++，x86_64, posix-seh, UCRT）。本機沒有 MSVC 也能編。
param(
    [string]$Toolchain = "",
    [string]$Out       = "",
    [switch]$Clean
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$pluginDir = Split-Path -Parent $PSScriptRoot
$projDir   = Split-Path -Parent $pluginDir
$srcDir    = Join-Path $pluginDir "src"
$src       = Join-Path $srcDir "coop.cpp"

if (-not $Out) { $Out = Join-Path $projDir "dist\GTA6Coop.asi" }
$outDir = Split-Path -Parent $Out
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

function Say($m)  { Write-Host $m }
function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }

# ---- 找 g++ ---------------------------------------------------------------
function Find-Gxx {
    param([string]$Hint)
    $cands = @()
    if ($Hint) {
        $cands += (Join-Path $Hint "bin\g++.exe")
        $cands += (Join-Path $Hint "g++.exe")
    }
    if ($env:GTA6COOP_GXX) { $cands += $env:GTA6COOP_GXX }
    $cmd = Get-Command g++ -ErrorAction SilentlyContinue
    if ($cmd) { $cands += $cmd.Source }

    # 工具鏈搜尋順序：-Toolchain 參數 → GTA6COOP_TOOLCHAIN → 專案內 _tools → 常見安裝位置
    $searchRoots = @()
    if ($pluginDir) { $searchRoots += (Join-Path (Split-Path -Parent $pluginDir) "_tools\mingw64") }
    $searchRoots += @(
        (Join-Path (Get-Location) "_tools\mingw64"),
        "C:\msys64\ucrt64", "C:\msys64\mingw64", "C:\msys64\clang64",
        "C:\mingw64", "C:\tools\mingw64",
        (Join-Path $env:USERPROFILE "mingw64"),
        (Join-Path $env:USERPROFILE "scoop\apps\mingw\current")
    )
    foreach ($r in $searchRoots) {
        if (-not (Test-Path -LiteralPath $r)) { continue }
        Get-ChildItem -LiteralPath $r -Recurse -Filter "g++.exe" -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -match "bin\\g\+\+\.exe$" } |
            Select-Object -First 4 | ForEach-Object { $cands += $_.FullName }
    }
    foreach ($c in $cands) {
        if ($c -and (Test-Path -LiteralPath $c)) { return (Resolve-Path -LiteralPath $c).Path }
    }
    return $null
}

$gxx = Find-Gxx -Hint $Toolchain
if (-not $gxx) {
    Bad "找不到 g++。請先安裝可攜式 MinGW-w64（或用 -Toolchain 指定解壓目錄）。"
    Say "  例：pwsh -File build.ps1 -Toolchain `"C:\tools\mingw64`""
    exit 1
}
$gxxDir = Split-Path -Parent $gxx
Info "編譯器：$gxx"
& $gxx --version | Select-Object -First 1 | ForEach-Object { Info $_ }

if ($Clean -and (Test-Path -LiteralPath $Out)) { Remove-Item -LiteralPath $Out -Force }

# ---- 編譯 ----------------------------------------------------------------
# -shared            : 產出 DLL（.asi 就是 DLL）
# -static*           : 不依賴 libstdc++/libgcc/winpthread 的 DLL，避免和遊戲行程的 CRT 撞
# -D_WIN32_WINNT     : 需要 winsock2 / toolhelp 的現代 API
# -lws2_32           : socket
$cflags = @(
    "-shared",
    "-O2",
    "-std=c++20",
    "-Wall", "-Wextra", "-Wno-unused-parameter", "-Wno-cast-function-type",
    "-D_WIN32_WINNT=0x0A00", "-DWINVER=0x0A00", "-DNOMINMAX", "-D_CRT_SECURE_NO_WARNINGS",
    "-static", "-static-libgcc", "-static-libstdc++",
    "-I`"$srcDir`"",
    "-o", "`"$Out`"",
    "`"$src`"",
    "-lws2_32"
)
$cmdLine = "& `"$gxx`" " + ($cflags -join " ")
Info "開始編譯…"
$sw = [Diagnostics.Stopwatch]::StartNew()
Invoke-Expression $cmdLine
$code = $LASTEXITCODE
$sw.Stop()
if ($code -ne 0) { Bad "編譯失敗（exit $code）"; exit $code }
if (-not (Test-Path -LiteralPath $Out)) { Bad "沒有產出檔案：$Out"; exit 1 }

# ---- 檢查產物 ------------------------------------------------------------
$fi = Get-Item -LiteralPath $Out
$bytes = [IO.File]::ReadAllBytes($Out)
$pe = [BitConverter]::ToInt32($bytes, 0x3C)
$machine = [BitConverter]::ToUInt16($bytes, $pe + 4)
$isDll = ([BitConverter]::ToUInt16($bytes, $pe + 22) -band 0x2000) -ne 0
Good ("產出：{0}  ({1:N0} bytes, {2:N1} KB, {3:N2} 秒)" -f $Out, $fi.Length, ($fi.Length/1KB), $sw.Elapsed.TotalSeconds)
Info ("PE Machine = 0x{0:X4}  ({1})" -f $machine, $(if ($machine -eq 0x8664) { "x86-64 正確" } else { "不是 x64！" }))
Info ("DLL 旗標：{0}" -f $(if ($isDll) { "是" } else { "否（有問題）" }))
Info ("SHA-256：{0}" -f (Get-FileHash -LiteralPath $Out -Algorithm SHA256).Hash)

if ($machine -ne 0x8664) { Bad "產物不是 x64，遊戲不會載入"; exit 1 }

# ---- 同步到 mods 的提示 --------------------------------------------------
$larpRoots = @(
    (Join-Path $env:USERPROFILE "Desktop\larp"),
    (Join-Path $env:USERPROFILE "OneDrive\Desktop\larp")
)
$found = $null
foreach ($r in $larpRoots) { if (Test-Path -LiteralPath (Join-Path $r "bin\larp.exe")) { $found = $r; break } }
if ($found) {
    Info "偵測到 LARP 安裝：$found"
    Info "要部署請執行：pwsh -File `"$(Join-Path $projDir 'scripts\install.ps1')`""
} else {
    Info "沒偵測到 LARP 安裝；部署時用 -LarpDir 指定。"
}
Good "建置完成"
