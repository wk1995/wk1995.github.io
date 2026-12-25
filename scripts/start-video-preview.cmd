@echo off
setlocal

cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [WK1995] Node.js was not found.
  echo This video page needs Node.js to run the local video resolvers (Douyin, Xiaohongshu, WeChat, Channels).
  echo.
  echo Install Node.js LTS, then run this file again:
  echo https://nodejs.org/
  echo.
  start "" "https://nodejs.org/"
  pause
  exit /b 1
)

echo.
echo [WK1995] Starting local video preview...
echo [WK1995] Starting local video resolver handlers: api\douyin, api\xhs, api\wechat
echo [WK1995] Keep this window open while resolving video links.
echo [WK1995] For phone access run: scripts\start-video-preview.cmd lan
echo.

set PORT=8024
if /i "%~1"=="lan" (
  set HOST=0.0.0.0
  echo [WK1995] LAN mode enabled. Only use on a trusted Wi-Fi network.
) else (
  set HOST=127.0.0.1
)
node scripts\video-resolver-server.cjs

echo.
echo [WK1995] Preview server stopped.
pause
