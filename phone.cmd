@echo off
cd /d "%~dp0"
if exist "%TEMP%\opencode\node22\node.exe" set "PATH=%TEMP%\opencode\node22;%PATH%"
if exist "data\windows\node.exe" set "PATH=%CD%\data\windows;%PATH%"
node scripts/phone.mjs
if errorlevel 1 pause
