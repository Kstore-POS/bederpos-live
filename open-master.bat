@echo off
chcp 65001 >nul
title BederPOS 2027 - Master Platform Console
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = New-Object System.Net.Sockets.TcpClient; try { $c.Connect('127.0.0.1', 8080); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
  start "" "http://127.0.0.1:8080/master.html"
  exit /b 0
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\local-server.ps1" -StartPort 8080 -DefaultPage master.html
pause
