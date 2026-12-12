@echo off
rem Double-click to install the PMT helper for Chrome and Edge (current user).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
echo.
pause
