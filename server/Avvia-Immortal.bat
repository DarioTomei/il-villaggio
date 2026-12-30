@echo off
title Server di Immortal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Manca Node.js. Installalo da https://nodejs.org e poi riprova.
  pause
  exit /b 1
)
node immortal.cjs
echo.
echo Il server si e' fermato.
pause
