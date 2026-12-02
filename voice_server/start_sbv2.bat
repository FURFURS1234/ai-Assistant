@echo off
cd /d "%~dp0"
set "ACT="
for %%P in (venv .venv ..\venv ..\.venv) do if not defined ACT if exist "%%P\Scripts\activate.bat" set "ACT=%%P\Scripts\activate.bat"
if not defined ACT (
  echo Cannot find a Python environment ^(venv^). Folders here:
  dir /ad /b
  echo.
  echo Parent folder:
  dir /ad /b ..
  echo.
  echo If the installer window is still open, wait until it finishes. Otherwise send me this list.
  pause
  exit /b 1
)
call "%ACT%"
pip install flask -q
python sbv2_server.py
pause
