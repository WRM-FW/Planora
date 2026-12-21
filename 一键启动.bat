@echo off
chcp 65001 >nul
title Planora
cd /d "%~dp0"

rem One-click start for Planora.
rem Release folder: Planora.exe sits next to this file, just launch it (no console window).
rem Source folder: start the local server with Node and open the browser.

if exist "Planora.exe" (
  start "" "Planora.exe"
  exit /b 0
)

where node >nul 2>nul
if errorlevel 1 goto nonode

node launch.mjs %*
if errorlevel 1 goto failed
goto done

:nonode
echo.
echo   Planora.exe was not found next to this file, and Node.js is not installed.
echo   Either download the release zip (it contains Planora.exe, no Node needed),
echo   or install Node 18+ from https://nodejs.org/ and double-click this file again.
echo.
pause
exit /b 1

:failed
echo.
echo   Planora failed to start. The message above says why.
echo.
pause
exit /b 1

:done
