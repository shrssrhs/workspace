@echo off
cd /d "%~dp0"
if exist "%TEMP%\opencode\node22\node.exe" set "PATH=%TEMP%\opencode\node22;%PATH%"
if not exist node_modules call pnpm install --frozen-lockfile
call pnpm demo
pause
