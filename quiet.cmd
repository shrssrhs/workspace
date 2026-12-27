@echo off
cd /d "%~dp0"
if exist "%TEMP%\opencode\node22\node.exe" set "PATH=%TEMP%\opencode\node22;%PATH%"
set "TEST_ADAPTERS=1"
if not exist dist\index.html (
  echo Build the web client with pnpm build first.
  pause
  exit /b 1
)
node --experimental-strip-types scripts/quiet.ts
pause
