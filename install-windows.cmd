@echo off
cd /d "%~dp0"
if exist "%TEMP%\opencode\node22\node.exe" set "PATH=%TEMP%\opencode\node22;%PATH%"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\install-windows.ps1
if errorlevel 1 pause
