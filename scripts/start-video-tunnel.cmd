@echo off
setlocal

cd /d "%~dp0.."

where powershell >nul 2>nul
if errorlevel 1 (
  echo.
  echo [WK1995] PowerShell was not found.
  echo.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-video-tunnel.ps1" %*
if errorlevel 1 pause
