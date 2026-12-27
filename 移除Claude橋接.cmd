@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0native-host\uninstall-host.ps1" %*
echo.
pause
