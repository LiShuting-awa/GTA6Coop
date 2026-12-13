# ============================================================================
# GTA6Coop 啟動器 — 建置原生 Windows 桌面軟體 (.exe)
#
#   pwsh -ExecutionPolicy Bypass -File .\launcher\build-exe.ps1
#   powershell -ExecutionPolicy Bypass -File .\launcher\build-exe.ps1 -OutFile dist\GTA6CoopLauncher.exe
#
# 產出單檔原生 WPF + WebView2 桌面軟體（約 1 MB）：
#   - 獨立視窗執行（不開啟外部 Edge/Chrome 瀏覽器視窗、無命令列黑框）
#   - 內嵌前端 UI（index.html）、預設設定範本與 WebView2 依賴，免裝 Node.js
# ============================================================================
param(
    [string]$OutFile = ""
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$here = $PSScriptRoot
$root = Split-Path -Parent $here
if (-not $OutFile) {
    $OutFile = Join-Path $root "dist\GTA6CoopLauncher.exe"
} elseif (-not [IO.Path]::IsPathRooted($OutFile)) {
    $OutFile = Join-Path $root $OutFile
}

$csSource = Join-Path $here "native\GTA6CoopLauncher.cs"
$indexHtml = Join-Path $here "public\index.html"
$iniExample = Join-Path $root "plugin\GTA6Coop.ini.example"

foreach ($req in @($csSource, $indexHtml, $iniExample)) {
    if (-not (Test-Path -LiteralPath $req)) {
        throw "缺少建置來源檔案：$req"
    }
}

# 1. 尋找 C# 編譯器（優先 VS Roslyn，退回系統內建 .NET Framework 4.x csc.exe）
$cscCandidates = @(
    "C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Current\Bin\Roslyn\csc.exe",
    "C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\Roslyn\csc.exe",
    "C:\Program Files\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\Roslyn\csc.exe",
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
)
$csc = $cscCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $csc) { throw "找不到 C# 編譯器 (csc.exe)" }

# 2. 尋找 WebView2 組件（專案本地 lib / VS PrivateAssemblies / NuGet 快取）
$wv2Candidates = @(
    (Join-Path $here "native\lib"),
    "C:\Program Files\Microsoft Visual Studio\18\Community\Common7\IDE\PrivateAssemblies",
    "C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\PrivateAssemblies"
)
$wv2Dir = $wv2Candidates | Where-Object {
    (Test-Path -LiteralPath (Join-Path $_ "Microsoft.Web.WebView2.Core.dll")) -and
    (Test-Path -LiteralPath (Join-Path $_ "Microsoft.Web.WebView2.Wpf.dll")) -and
    (Test-Path -LiteralPath (Join-Path $_ "WebView2Loader.dll"))
} | Select-Object -First 1

if (-not $wv2Dir) {
    $nugetRoot = Join-Path $env:USERPROFILE ".nuget\packages\microsoft.web.webview2"
    if (Test-Path -LiteralPath $nugetRoot) {
        $pkg = Get-ChildItem -LiteralPath $nugetRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
        if ($pkg) {
            $libNet = Join-Path $pkg.FullName "lib\net462"
            if (-not (Test-Path -LiteralPath $libNet)) { $libNet = Join-Path $pkg.FullName "lib\net45" }
            $nativeLoader = Join-Path $pkg.FullName "runtimes\win-x64\native\WebView2Loader.dll"
            if ((Test-Path -LiteralPath $libNet) -and (Test-Path -LiteralPath $nativeLoader)) {
                $wv2Dir = $libNet
                $wv2LoaderOverride = $nativeLoader
            }
        }
    }
}
if (-not $wv2Dir) { throw "找不到 WebView2 函式庫 (Microsoft.Web.WebView2.Core.dll / Wpf.dll / WebView2Loader.dll)" }

$wv2Core = Join-Path $wv2Dir "Microsoft.Web.WebView2.Core.dll"
$wv2Wpf = Join-Path $wv2Dir "Microsoft.Web.WebView2.Wpf.dll"
$wv2Loader = if ($wv2LoaderOverride) { $wv2LoaderOverride } else { Join-Path $wv2Dir "WebView2Loader.dll" }

$fxDir = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
$wpfDir = Join-Path $fxDir "WPF"

Write-Host "[i] C# 編譯器：$csc" -ForegroundColor Cyan
Write-Host "[i] WebView2：$wv2Dir" -ForegroundColor Cyan

$outDir = Split-Path -Parent $OutFile
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

$tmp = Join-Path $env:TEMP ("g6coop-native-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null

try {
    # 3. 生成多解析度應用程式圖示 (.ico)
    $icoPath = Join-Path $tmp "app.ico"
    Add-Type -AssemblyName System.Drawing
    Add-Type -ReferencedAssemblies @("System.Drawing") -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

public static class LauncherIconMaker {
    static byte[] RenderPng(int size) {
        using (var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb))
        using (var g = Graphics.FromImage(bmp)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            g.Clear(Color.Transparent);

            float pad = size * 0.06f;
            float w = size - pad * 2f;
            float radius = size * 0.24f;
            using (var path = new GraphicsPath()) {
                float d = radius * 2f;
                path.AddArc(pad, pad, d, d, 180, 90);
                path.AddArc(pad + w - d, pad, d, d, 270, 90);
                path.AddArc(pad + w - d, pad + w - d, d, d, 0, 90);
                path.AddArc(pad, pad + w - d, d, d, 90, 90);
                path.CloseFigure();

                using (var bg = new LinearGradientBrush(
                    new PointF(0, 0), new PointF(size, size),
                    Color.FromArgb(255, 226, 132, 100),
                    Color.FromArgb(255, 198, 96, 62))) {
                    g.FillPath(bg, path);
                }
            }

            using (var font = new Font("Segoe UI", size * 0.44f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var brush = new SolidBrush(Color.White))
            using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center }) {
                g.DrawString("VI", font, brush, new RectangleF(0, size * 0.03f, size, size), sf);
            }

            using (var ms = new MemoryStream()) {
                bmp.Save(ms, ImageFormat.Png);
                return ms.ToArray();
            }
        }
    }

    public static void SaveIco(string path) {
        int[] sizes = new[] { 16, 32, 48, 256 };
        byte[][] pngs = new byte[sizes.Length][];
        for (int i = 0; i < sizes.Length; i++) pngs[i] = RenderPng(sizes[i]);

        using (var fs = new FileStream(path, FileMode.Create, FileAccess.Write))
        using (var bw = new BinaryWriter(fs)) {
            bw.Write((ushort)0);
            bw.Write((ushort)1);
            bw.Write((ushort)sizes.Length);
            int offset = 6 + 16 * sizes.Length;
            for (int i = 0; i < sizes.Length; i++) {
                int s = sizes[i];
                bw.Write((byte)(s >= 256 ? 0 : s));
                bw.Write((byte)(s >= 256 ? 0 : s));
                bw.Write((byte)0);
                bw.Write((byte)0);
                bw.Write((ushort)1);
                bw.Write((ushort)32);
                bw.Write((uint)pngs[i].Length);
                bw.Write((uint)offset);
                offset += pngs[i].Length;
            }
            for (int i = 0; i < pngs.Length; i++) bw.Write(pngs[i]);
        }
    }
}
'@
    [LauncherIconMaker]::SaveIco($icoPath)

    # 4. 編譯原生 WPF + WebView2 單檔 .exe
    $stagingExe = Join-Path $tmp "GTA6CoopLauncher.exe"
    Write-Host "[i] 編譯原生桌面啟動器…" -ForegroundColor Cyan
    & $csc /nologo /optimize+ /target:winexe /platform:x64 `
        "/win32icon:$icoPath" `
        "/out:$stagingExe" `
        "/r:$fxDir\System.dll" `
        "/r:$fxDir\System.Core.dll" `
        "/r:$fxDir\System.Drawing.dll" `
        "/r:$fxDir\System.Web.Extensions.dll" `
        "/r:$fxDir\System.Xaml.dll" `
        "/r:$wpfDir\WindowsBase.dll" `
        "/r:$wpfDir\PresentationCore.dll" `
        "/r:$wpfDir\PresentationFramework.dll" `
        "/r:$wv2Core" `
        "/r:$wv2Wpf" `
        "/resource:$indexHtml,index.html" `
        "/resource:$iniExample,GTA6Coop.ini.example" `
        "/resource:$wv2Core,Microsoft.Web.WebView2.Core.dll" `
        "/resource:$wv2Wpf,Microsoft.Web.WebView2.Wpf.dll" `
        "/resource:$wv2Loader,WebView2Loader.dll" `
        $csSource

    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $stagingExe)) {
        throw "編譯失敗 (exit $LASTEXITCODE)"
    }

    Move-Item -LiteralPath $stagingExe -Destination $OutFile -Force
    $sizeKb = [Math]::Round((Get-Item -LiteralPath $OutFile).Length / 1KB, 0)
    Write-Host "[OK] 已建置原生桌面應用程式：$OutFile ($sizeKb KB)" -ForegroundColor Green
} finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
