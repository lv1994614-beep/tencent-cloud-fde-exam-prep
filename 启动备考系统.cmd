@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 or newer is required. Install it, then run this file again.
  pause
  exit /b 1
)
node launch.mjs %*
if errorlevel 1 pause
