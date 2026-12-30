@echo off
setlocal
title Content OS - Ali Tech
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
if errorlevel 1 goto nonode

if exist "node_modules\.ready" goto run
echo First run: installing. This needs internet and can take a few minutes.
call npm install --no-fund --no-audit
if errorlevel 1 goto failed
echo ok> "node_modules\.ready"

:run
if not exist ".env" copy ".env.example" ".env" >nul
set OPEN_BROWSER=1
echo Starting. Keep this window open while you use the app.
call npm start
if errorlevel 1 goto failed
goto end

:nonode
echo Node.js 22.18 or newer is required.
echo Install the LTS version from the page that opens now, then run this file again.
start "" "https://nodejs.org/en/download"
goto end

:failed
echo.
echo Something went wrong. Take a screenshot of this window and send it to Claude.

:end
pause
