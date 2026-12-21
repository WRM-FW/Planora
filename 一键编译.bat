@echo off
chcp 65001 >nul
title Planora build
cd /d "%~dp0"

rem One-click build: compile Planora.exe and assemble the release package.
rem Prefer pwsh (PowerShell 7), fall back to Windows PowerShell 5.1.

where pwsh >nul 2>nul
if errorlevel 1 goto powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0一键编译.ps1" %*
goto done

:powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0一键编译.ps1" %*

:done
exit /b %errorlevel%
