@echo off
title 5 Star Studio
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download it from https://nodejs.org, install it, then double-click this file again.
  pause
  exit /b 1
)

if not exist "node_modules\electron\dist\electron.exe" (
  echo First run: installing 5 Star Studio. This takes a minute or two...
  call npm install
)
if not exist "node_modules\electron\dist\electron.exe" (
  call node node_modules\electron\install.js
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Install did not finish. Take a picture of this window and send it to Claude.
  pause
  exit /b 1
)

rem Desktop shortcut (re-made every time, so it still works if you move this folder)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$l=Join-Path ([Environment]::GetFolderPath('Desktop')) '5 Star Studio.lnk'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($l); $s.TargetPath='%~dp0node_modules\electron\dist\electron.exe'; $s.Arguments=[char]34+'%~dp0.'+[char]34; $s.WorkingDirectory='%~dp0'; $s.IconLocation='%~dp0icon.ico'; $s.Description='5 Star Studio'; $s.Save()"

start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
exit /b 0
