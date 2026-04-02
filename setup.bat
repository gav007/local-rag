@echo off
title Local RAG - First Time Setup
echo.
echo  ============================================
echo   Local RAG System - First Time Setup
echo  ============================================
echo.

REM --- Check Python ---
python --version >nul 2>&1
if errorlevel 1 (
    echo  [ERROR] Python not found. Install Python 3.10+ from python.org
    pause
    exit /b 1
)
echo  [OK] Python found
python --version

REM --- Create virtual environment ---
echo.
echo  Creating virtual environment...
if not exist "venv" (
    python -m venv venv
    echo  [OK] Virtual environment created
) else (
    echo  [OK] Virtual environment already exists
)

REM --- Activate and install dependencies ---
echo.
echo  Installing Python packages...
call venv\Scripts\activate.bat
pip install --upgrade pip >nul 2>&1
pip install -r requirements.txt
echo  [OK] Python packages installed

REM --- Check Ollama ---
echo.
where ollama >nul 2>&1
if errorlevel 1 (
    echo  ============================================
    echo   Ollama is NOT installed yet.
    echo.
    echo   Please install Ollama:
    echo     1. Go to https://ollama.com/download
    echo     2. Download the Windows installer
    echo     3. Run the installer
    echo     4. Re-run this setup script
    echo  ============================================
    echo.
    pause
    exit /b 1
)
echo  [OK] Ollama found

REM --- Start Ollama if not running ---
echo.
echo  Checking if Ollama is running...
curl -s http://localhost:11434/api/tags >nul 2>&1
if errorlevel 1 (
    echo  Starting Ollama...
    start "" ollama serve
    timeout /t 5 /nobreak >nul
)
echo  [OK] Ollama is running

REM --- Pull models ---
echo.
echo  Pulling chat model (llama3.2:3b)... This may take a few minutes.
ollama pull llama3.2:3b

echo.
echo  Pulling embedding model (nomic-embed-text)... This may take a minute.
ollama pull nomic-embed-text

echo.
echo  ============================================
echo   Setup complete!
echo.
echo   To start the RAG system, double-click:
echo     start.bat
echo  ============================================
echo.
pause
