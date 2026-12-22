@echo off
setlocal
where node >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 24 LTS with npm first. Visit https://nodejs.org/
  pause
  exit /b 1
)
where git >nul 2>&1
if errorlevel 1 (
  echo Install Git for Windows first. Visit https://git-scm.com/
  pause
  exit /b 1
)
node "%~dp0deploy.mjs"
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%
