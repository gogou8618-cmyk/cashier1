@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0CONFIGURE-MEGA-TEST.ps1"
if errorlevel 1 (
  echo.
  echo Setup did not complete. Read the error above.
  pause
  exit /b 1
)
echo.
pause
