@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not exist "node_modules\electron\dist\electron.exe" goto setup
if not exist "dist-electron\main.js" goto setup
if not exist "dist-electron\preload.cjs" goto setup
if not exist "dist-electron\renderer\index.html" goto setup
set "VITE_DEV_SERVER_URL="
set "ELECTRON_RUN_AS_NODE="
start "" "%~dp0node_modules\electron\dist\electron.exe" .
exit /b 0

:setup
echo Install dependencies with npm ci and run npm run build:electron before starting legacy Electron Synod.
pause
exit /b 1
