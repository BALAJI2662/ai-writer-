@echo off
setlocal
cd /d "%~dp0" || exit /b 1
title AI News Desk

if not exist "web\.next\BUILD_ID" (
  echo Building AI News Desk...
  call npm.cmd run build
  if errorlevel 1 goto failed
)

echo Choose a local port. Port 3000 is the default.
choice /C 01 /N /T 10 /D 0 /M "[0] Port 3000   [1] Port 3001: "
if errorlevel 2 (
  set "DESK_PORT=3001"
) else (
  set "DESK_PORT=3000"
)

echo.
echo When the server says Ready, open http://localhost:%DESK_PORT%/ in Chrome.
echo Keep this window open while using the Desk.
echo Press Ctrl+C when you want to stop the server.
echo.
call npm.cmd run start -- --port %DESK_PORT%
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo AI News Desk could not start. Check the error above.
echo If the port is in use, restart this launcher and select the other port.
pause
exit /b 1
