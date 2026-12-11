# 啟動 relay（若已在執行則略過）
param([string]$Dir = $PSScriptRoot)
$ErrorActionPreference = "Stop"
$here = $Dir
$run = Join-Path $here "run.cmd"
$log = Join-Path $here "relay.log"
if (-not (Test-Path $run)) { Write-Host "[X] 找不到 run.cmd，請先執行 install-relay.ps1" -ForegroundColor Red; exit 1 }

$running = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($here) })
if ($running.Count -gt 0) {
    Write-Host ("[i] relay 已在執行（PID " + (($running | ForEach-Object { $_.ProcessId }) -join ',') + "）") -ForegroundColor Cyan
    exit 0
}

Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', $run) -WorkingDirectory $here -WindowStyle Hidden
Start-Sleep -Seconds 2
$after = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($here) })
if ($after.Count -gt 0) {
    Write-Host ("[OK] relay 已啟動（PID " + (($after | ForEach-Object { $_.ProcessId }) -join ',') + "）") -ForegroundColor Green
    Write-Host ("     日誌：" + $log)
} else {
    Write-Host "[!] 沒有偵測到 relay 程序，看日誌：" -ForegroundColor Yellow
    if (Test-Path $log) { Get-Content $log -Tail 12 | ForEach-Object { "    $_" } }
    exit 1
}
