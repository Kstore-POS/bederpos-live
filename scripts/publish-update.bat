@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0\.."

echo ================================================================
echo   BederPOS 2027 — Safe 1-Click GitHub Update Publisher
echo   (Protects cloud-config.json, logs/, clients/ and live DB data)
echo ================================================================
echo.

echo [1/3] Running static codebase health audit...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0audit-codebase.ps1"
if errorlevel 1 (
  echo [ERROR] Codebase audit failed. Fix reported issues before publishing.
  pause
  exit /b 1
)
echo.

echo [2/3] Checking Git repository status...
where git >nul 2>nul
if errorlevel 1 (
  echo [INFO] Git is not installed on this PC yet.
  echo        Install Git from https://git-scm.com/downloads then re-run this script.
  pause
  exit /b 1
)

if not exist ".git" (
  echo [INFO] This folder is not connected to a GitHub repository yet.
  echo        To connect it once:
  echo          1^) git init
  echo          2^) git remote add origin https://github.com/USERNAME/REPO.git
  echo          3^) git branch -M main
  echo        After that, double-click publish-update.bat anytime to publish!
  pause
  exit /b 0
)

git status --short
echo.
echo [NOTE] All store data, menus, themes, and settings stay safely inside Supabase.
echo        cloud-config.json, logs/, and clients/ are never modified by this update.
echo.

set /p MSG="Commit message (Enter for auto timestamp): "
if "%MSG%"=="" (
  for /f "tokens=1-3 delims=/ " %%a in ("%date%") do set D=%%c-%%a-%%b
  set "MSG=BederPOS update %date% %time:~0,5%"
)

echo [3/3] Staging safe source files and pushing to GitHub...
git add index.html manage.html admin.html master.html tests.html manifest.json sw.js assets/ src/ docs/ scripts/ supabase/
git reset -- logs/ clients/ cloud-config.json >nul 2>nul

git diff --cached --quiet
if not errorlevel 1 (
  echo [INFO] No new changes to publish. Everything is already up to date!
  pause
  exit /b 0
)

git commit -m "%MSG%"
git push
if errorlevel 1 (
  echo [WARNING] git push failed. Check your internet connection or GitHub credentials.
  pause
  exit /b 1
)

echo.
echo [SUCCESS] Update published! GitHub Pages will refresh all stores automatically
echo           without changing cloud-config.json or any store data in Supabase.
pause
