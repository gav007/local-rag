@echo off
title Local RAG System
echo.
echo  Starting Local RAG System...
echo.

REM --- Activate virtual environment ---
if not exist "venv\Scripts\activate.bat" (
    echo  [ERROR] Virtual environment not found. Run setup.bat first.
    pause
    exit /b 1
)
call venv\Scripts\activate.bat

REM --- Start Ollama if not running ---
curl -s http://localhost:11434/api/tags >nul 2>&1
if errorlevel 1 (
    echo  Starting Ollama...
    start "" /min ollama serve
    timeout /t 4 /nobreak >nul
)

REM --- Open browser ---
echo  Opening browser...
timeout /t 2 /nobreak >nul
start http://localhost:5000

REM --- Run the app ---
echo.
echo  Local RAG is running at http://localhost:5000
echo  Press Ctrl+C to stop.
echo.
python app.py
