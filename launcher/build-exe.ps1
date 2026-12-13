# ============================================================================
# GTA6Coop 啟動器 — 打包為獨立單檔 .exe（Node.js SEA + Windows GUI）
#
#   pwsh -ExecutionPolicy Bypass -File .\launcher\build-exe.ps1
#   powershell -ExecutionPolicy Bypass -File .\launcher\build-exe.ps1 -OutFile dist\GTA6CoopLauncher.exe
#
# 產出單一自包含可執行檔，使用者不需要安裝 Node.js 也不需要開命令列視窗。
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

$serverJs = Join-Path $here "server.js"
$indexHtml = Join-Path $here "public\index.html"
$iniExample = Join-Path $root "plugin\GTA6Coop.ini.example"

foreach ($req in @($serverJs, $indexHtml, $iniExample)) {
    if (-not (Test-Path -LiteralPath $req)) {
        throw "缺少建置來源檔案：$req"
    }
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    throw "找不到 node，請先安裝 Node.js 20+"
}
$nodeExe = $nodeCmd.Source
$nodeVerRaw = (& $nodeExe -p "process.versions.node").Trim()
$nodeMajor = [int](($nodeVerRaw -split '\.')[0])
if ($nodeMajor -lt 20) {
    throw "Node.js SEA 需要 Node 20+（目前：$nodeVerRaw）"
}
Write-Host "[i] Node.js: $nodeVerRaw ($nodeExe)" -ForegroundColor Cyan

$outDir = Split-Path -Parent $OutFile
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

$tmp = Join-Path $env:TEMP ("g6coop-sea-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null

try {
    $blobPath = Join-Path $tmp "launcher.blob"
    $seaConfigPath = Join-Path $tmp "sea-config.json"
    $stagingExe = Join-Path $tmp "GTA6CoopLauncher.exe"

    $seaConfig = @{
        main = $serverJs
        output = $blobPath
        disableExperimentalSEAWarning = $true
        execArgvExtension = "none"
        useSnapshot = $false
        useCodeCache = $false
        assets = @{
            "index.html" = $indexHtml
            "GTA6Coop.ini.example" = $iniExample
        }
    } | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText($seaConfigPath, $seaConfig, [Text.UTF8Encoding]::new($false))

    Write-Host "[i] 產生 Node SEA blob…" -ForegroundColor Cyan
    & $nodeExe --experimental-sea-config $seaConfigPath
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $blobPath)) {
        throw "產生 SEA blob 失敗 (exit $LASTEXITCODE)"
    }

    Copy-Item -LiteralPath $nodeExe -Destination $stagingExe -Force

    Add-Type -AssemblyName System.Drawing
    Add-Type -ReferencedAssemblies @("System.Drawing") -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class LauncherExeBuilder {
    [DllImport("imagehlp.dll", SetLastError = true)]
    static extern bool ImageRemoveCertificate(IntPtr FileHandle, int Index);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResource(string pFileName, bool bDeleteExistingResources);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool UpdateResource(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool UpdateResource(IntPtr hUpdate, IntPtr lpType, string lpName, ushort wLanguage, byte[] lpData, uint cbData);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EndUpdateResource(IntPtr hUpdate, bool fDiscard);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr LoadLibraryEx(string lpFileName, IntPtr hFile, uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool FreeLibrary(IntPtr hModule);

    delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);
    delegate bool EnumResLangProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, ushort wIDLanguage, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool EnumResourceNames(IntPtr hModule, IntPtr lpType, EnumResNameProc lpEnumFunc, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool EnumResourceLanguages(IntPtr hModule, IntPtr lpType, IntPtr lpName, EnumResLangProc lpEnumFunc, IntPtr lParam);

    const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    static readonly IntPtr RT_ICON = (IntPtr)3;
    static readonly IntPtr RT_GROUP_ICON = (IntPtr)14;
    static readonly IntPtr RT_RCDATA = (IntPtr)10;

    static byte[] RenderIconPng(int size) {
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
            using (var brush = new SolidBrush(Color.FromArgb(255, 26, 13, 8)))
            using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center }) {
                g.DrawString("VI", font, brush, new RectangleF(0, size * 0.03f, size, size), sf);
            }

            using (var ms = new MemoryStream()) {
                bmp.Save(ms, ImageFormat.Png);
                return ms.ToArray();
            }
        }
    }

    static byte[] BuildGroupIconDir(int[] sizes, byte[][] pngs) {
        // GRPICONDIR: 6 bytes header + 14 bytes per GRPICONDIRENTRY
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms)) {
            bw.Write((ushort)0); // reserved
            bw.Write((ushort)1); // type = 1 (icon)
            bw.Write((ushort)sizes.Length);
            for (int i = 0; i < sizes.Length; i++) {
                int s = sizes[i];
                bw.Write((byte)(s >= 256 ? 0 : s)); // bWidth
                bw.Write((byte)(s >= 256 ? 0 : s)); // bHeight
                bw.Write((byte)0);                  // bColorCount
                bw.Write((byte)0);                  // bReserved
                bw.Write((ushort)1);                // wPlanes
                bw.Write((ushort)32);               // wBitCount
                bw.Write((uint)pngs[i].Length);     // dwBytesInRes
                bw.Write((ushort)(i + 1));          // nID (1-based)
            }
            return ms.ToArray();
        }
    }

    static List<KeyValuePair<object, ushort>> CollectResourceIds(IntPtr hMod, IntPtr resType) {
        var list = new List<KeyValuePair<object, ushort>>();
        EnumResourceNames(hMod, resType, (hm, t, namePtr, lp) => {
            object nameKey = ((ulong)namePtr.ToInt64() <= 0xFFFF)
                ? (object)(int)namePtr.ToInt64()
                : (object)Marshal.PtrToStringUni(namePtr);
            EnumResourceLanguages(hm, t, namePtr, (hm2, t2, n2, lang, lp2) => {
                list.Add(new KeyValuePair<object, ushort>(nameKey, lang));
                return true;
            }, IntPtr.Zero);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static void Build(string exePath, string blobPath) {
        using (var fs = new FileStream(exePath, FileMode.Open, FileAccess.ReadWrite)) {
            ImageRemoveCertificate(fs.SafeFileHandle.DangerousGetHandle(), 0);
        }

        var oldIcons = new List<KeyValuePair<object, ushort>>();
        var oldGroups = new List<KeyValuePair<object, ushort>>();
        IntPtr hMod = LoadLibraryEx(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
        if (hMod != IntPtr.Zero) {
            try {
                oldIcons = CollectResourceIds(hMod, RT_ICON);
                oldGroups = CollectResourceIds(hMod, RT_GROUP_ICON);
            } finally {
                FreeLibrary(hMod);
            }
        }

        byte[] blob = File.ReadAllBytes(blobPath);
        int[] iconSizes = new[] { 16, 32, 48, 256 };
        byte[][] iconPngs = new byte[iconSizes.Length][];
        for (int i = 0; i < iconSizes.Length; i++) {
            iconPngs[i] = RenderIconPng(iconSizes[i]);
        }
        byte[] groupDir = BuildGroupIconDir(iconSizes, iconPngs);

        IntPtr hUpd = BeginUpdateResource(exePath, false);
        if (hUpd == IntPtr.Zero) throw new Win32Exception();

        try {
            // 清除 node.exe 預設圖示
            foreach (var item in oldIcons) {
                if (item.Key is int) UpdateResource(hUpd, RT_ICON, (IntPtr)(int)item.Key, item.Value, null, 0);
                else UpdateResource(hUpd, RT_ICON, (string)item.Key, item.Value, null, 0);
            }
            foreach (var item in oldGroups) {
                if (item.Key is int) UpdateResource(hUpd, RT_GROUP_ICON, (IntPtr)(int)item.Key, item.Value, null, 0);
                else UpdateResource(hUpd, RT_GROUP_ICON, (string)item.Key, item.Value, null, 0);
            }

            // 寫入自訂 VI 圖示（ID 1）
            for (int i = 0; i < iconPngs.Length; i++) {
                if (!UpdateResource(hUpd, RT_ICON, (IntPtr)(i + 1), 0, iconPngs[i], (uint)iconPngs[i].Length))
                    throw new Win32Exception();
            }
            if (!UpdateResource(hUpd, RT_GROUP_ICON, (IntPtr)1, 0, groupDir, (uint)groupDir.Length))
                throw new Win32Exception();

            // 寫入 Node SEA blob
            if (!UpdateResource(hUpd, RT_RCDATA, "NODE_SEA_BLOB", 0, blob, (uint)blob.Length))
                throw new Win32Exception();

            if (!EndUpdateResource(hUpd, false))
                throw new Win32Exception();
            hUpd = IntPtr.Zero;
        } finally {
            if (hUpd != IntPtr.Zero) EndUpdateResource(hUpd, true);
        }

        // 啟用 NODE_SEA_FUSE 並切換 PE 子系統為 Windows GUI（2），不閃黑框
        byte[] data = File.ReadAllBytes(exePath);
        byte[] needle = Encoding.ASCII.GetBytes("NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0");
        int idx = -1;
        for (int i = 0; i <= data.Length - needle.Length; i++) {
            bool match = true;
            for (int j = 0; j < needle.Length; j++) {
                if (data[i + j] != needle[j]) { match = false; break; }
            }
            if (match) { idx = i; break; }
        }
        if (idx < 0) throw new Exception("找不到 NODE_SEA_FUSE 標記");
        data[idx + needle.Length - 1] = (byte)'1';

        int peOffset = BitConverter.ToInt32(data, 0x3C);
        int subsystemOffset = peOffset + 4 + 20 + 68;
        data[subsystemOffset] = 2; // IMAGE_SUBSYSTEM_WINDOWS_GUI
        data[subsystemOffset + 1] = 0;

        File.WriteAllBytes(exePath, data);
        byte[] verify = File.ReadAllBytes(exePath);
        if (verify[subsystemOffset] != 2) throw new Exception("無法設定 GUI 子系統 (offset=" + subsystemOffset + ", val=" + verify[subsystemOffset] + ")");
    }
}
'@

    Write-Host "[i] 注入資源、圖示與 GUI 子系統…" -ForegroundColor Cyan
    [LauncherExeBuilder]::Build($stagingExe, $blobPath)

    Move-Item -LiteralPath $stagingExe -Destination $OutFile -Force
    $sizeMb = [Math]::Round((Get-Item -LiteralPath $OutFile).Length / 1MB, 1)
    Write-Host "[OK] 已建置：$OutFile ($sizeMb MB)" -ForegroundColor Green
} finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
