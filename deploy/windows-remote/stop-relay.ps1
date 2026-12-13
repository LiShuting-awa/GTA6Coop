# 停止 relay
param([string]$Dir = $PSScriptRoot)
$here = $Dir
$procs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($here) })
if ($procs.Count -eq 0) { Write-Host "[i] 沒有找到執行中的 relay" -ForegroundColor Cyan; exit 0 }
foreach ($p in $procs) {
    try { & taskkill.exe /PID $p.ProcessId /T /F 2>&1 | Out-Null; Write-Host ("[OK] 已停止 relay（PID " + $p.ProcessId + "）") -ForegroundColor Green }
    catch { Write-Host ("[!] 停止 PID " + $p.ProcessId + " 失敗：" + $_.Exception.Message) -ForegroundColor Yellow }
}
