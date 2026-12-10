@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 優先使用 PowerShell 7（pwsh），沒有就用內建的 Windows PowerShell
set "PS=powershell"
where pwsh >nul 2>nul && set "PS=pwsh"

echo ================================================
echo   GTA6Coop 朋友端一鍵安裝
echo ================================================
echo.
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-client.ps1" %*
endlocal
