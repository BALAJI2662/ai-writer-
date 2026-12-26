@echo off
setlocal
cd /d "%~dp0" || exit /b 1
title AI News Desk

curl.exe -s -o nul -m 3 http://127.0.0.1:3001/login
if not errorlevel 1 (
  echo The desk is already running. Opening it in your browser...
  start "" "http://127.0.0.1:3001/"
  exit /b 0
)

if not exist "web\.next\BUILD_ID" (
  echo Building AI News Desk...
  call npm.cmd run build
  if errorlevel 1 goto failed
)

echo The desk starts on port 3001. Press 0 within 5 seconds to use port 3000 instead.
choice /C 10 /N /T 5 /D 1 /M "[1] Port 3001   [0] Port 3000: "
if errorlevel 2 (
  set "DESK_PORT=3000"
) else (
  set "DESK_PORT=3001"
)

echo.
echo The desk opens in your browser by itself: http://127.0.0.1:%DESK_PORT%/
echo Keep this window open while using the Desk.
echo Press Ctrl+C when you want to stop the server.
echo.
start "" /b cmd /c "ping -n 6 127.0.0.1 >nul & start http://127.0.0.1:%DESK_PORT%/"
call npm.cmd run start -- --port %DESK_PORT%
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo AI News Desk could not start. Check the error above.
echo If the port is in use, close the program that uses it, or start again and press 0.
pause
exit /b 1
