@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "PS=powershell"
where pwsh >nul 2>nul && set "PS=pwsh"

echo ================================================
echo   檢查 GTA6Coop 伺服器是否連得上
echo ================================================
echo.
set /p SRV=請輸入伺服器 IP 或網域（直接按 Enter 取消）: 
if "%SRV%"=="" goto :end
set /p PRT=連接埠（直接按 Enter = 24888）: 
if "%PRT%"=="" set "PRT=24888"
set /p PWD=密碼（沒有就按 Enter）: 

if "%PWD%"=="" (
    "%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-server.ps1" -Server "%SRV%" -Port %PRT%
) else (
    "%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-server.ps1" -Server "%SRV%" -Port %PRT% -Password "%PWD%"
)

:end
echo.
pause
endlocal
