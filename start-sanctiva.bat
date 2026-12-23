@echo off
title Sanctiva Enterprise AI Platform
echo ========================================================
echo  SANCTIVA - Enterprise AI Platform
echo  Using bundled Node 20 LTS when present...
echo ========================================================
cd /d "%~dp0"
if exist "%~dp0.tools\node\node.exe" (
  set "PATH=%~dp0.tools\node;%PATH%"
)
npm.cmd run dev
pause

