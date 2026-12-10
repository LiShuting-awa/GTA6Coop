@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "PS=powershell"
where pwsh >nul 2>nul && set "PS=pwsh"

echo ================================================
echo   GTA6Coop 伺服器視窗
echo ================================================
echo.

rem 把參數原樣傳給 PowerShell（例如：啟動伺服器視窗.bat -Password abc123）
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0server-window.ps1" %*

if errorlevel 1 pause
endlocal
