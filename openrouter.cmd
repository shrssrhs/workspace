@echo off
cd /d "%~dp0"
if exist "%TEMP%\opencode\node22\node.exe" set "PATH=%TEMP%\opencode\node22;%PATH%"
if not exist dist\index.html (
  echo Run pnpm build first.
  pause
  exit /b 1
)
echo Open http://127.0.0.1:8788/openrouter
node --experimental-strip-types scripts/openrouter.ts
pause
