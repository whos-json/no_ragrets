@echo off
rem Starts No Ragrets on http://localhost:8765 and opens it in your browser.
rem Optional settings (see server.py): set CLAUDE_MODEL=sonnet, set LLAMA_URL=http://127.0.0.1:8080
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server.py
) else (
  python server.py
)
pause
