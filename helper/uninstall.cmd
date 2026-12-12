@echo off
rem Removes the PMT helper registration. Add -All to also delete helper\bin.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
echo.
pause
