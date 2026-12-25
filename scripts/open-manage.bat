@echo off
title BederPOS 2027 - Place Management Hub
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = New-Object System.Net.Sockets.TcpClient; try { $c.Connect('127.0.0.1', 8080); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
  start "" "http://127.0.0.1:8080/manage.html"
  exit /b 0
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local-server.ps1" -StartPort 8080 -DefaultPage manage.html
pause

