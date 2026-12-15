@echo off
where py >nul 2>nul
if errorlevel 1 (
  echo Python's Windows launcher was not found. Install Python 3.10 or later.
  echo Alternatively, run serve.py with your existing Python installation.
  pause
  exit /b 1
)
py -3 "%~dp0serve.py"
pause
