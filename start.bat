@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

if defined AI_LAB_PORT (set "PORT=%AI_LAB_PORT%") else (set "PORT=8420")
set "OLLAMA_URL=%AI_LAB_OLLAMA_URL%"
if not defined OLLAMA_URL set "OLLAMA_URL=http://127.0.0.1:11434"

set "PYTHON="
if exist "%~dp0.venv\Scripts\python.exe" set "PYTHON=%~dp0.venv\Scripts\python.exe"
if not defined PYTHON if exist "%~dp0venv\Scripts\python.exe" set "PYTHON=%~dp0venv\Scripts\python.exe"
if not defined PYTHON (
    for /f "delims=" %%p in ('py -3 -c "import sys; print(sys.executable)" 2^>NUL') do (
        if not defined PYTHON set "PYTHON=%%p"
    )
)
if not defined PYTHON (
    for /f "delims=" %%p in ('where python.exe 2^>NUL') do (
        if not defined PYTHON set "PYTHON=%%p"
    )
)
if not defined PYTHON (
    echo [ERROR] Python not found. Install Python 3.10+ and retry.
    pause
    exit /b 1
)

"%PYTHON%" --version >NUL 2>NUL
if errorlevel 1 (
    echo [ERROR] Python at "%PYTHON%" cannot run. Check your installation.
    pause
    exit /b 1
)

"%PYTHON%" -c "import sys; assert sys.version_info >= (3, 10)" >NUL 2>NUL
if errorlevel 1 (
    echo [ERROR] Python 3.10+ required, found:
    "%PYTHON%" --version
    pause
    exit /b 1
)

"%PYTHON%" -c "import fastapi, uvicorn, requests, pydantic; assert tuple(map(int, fastapi.__version__.split('.')[:2])) >= (0, 110); assert int(pydantic.VERSION.split('.')[0]) >= 2" >NUL 2>NUL
if errorlevel 1 (
    echo [ERROR] Missing dependencies, or fastapi ^< 0.110 / pydantic ^< 2.
    echo         Run: "%PYTHON%" -m pip install -r requirements.txt
    pause
    exit /b 1
)

where curl >NUL 2>NUL
if errorlevel 1 (
    echo [ERROR] curl not found. Windows 10/11 ships it; add it to PATH.
    pause
    exit /b 1
)

echo Checking Ollama at %OLLAMA_URL% ...
set "OLLAMA_READY=0"
curl -s -f -o NUL -m 2 "%OLLAMA_URL%/api/tags"
if not errorlevel 1 set "OLLAMA_READY=1"

if "!OLLAMA_READY!"=="0" (
    where ollama >NUL 2>NUL
    if errorlevel 1 (
        echo [WARN] Ollama CLI not found. Install it from https://ollama.com/download
    ) else (
        echo Starting Ollama...
        start "" ollama serve
        for /l %%i in (1,1,20) do (
            if "!OLLAMA_READY!"=="0" (
                timeout /t 1 >NUL 2>NUL
                curl -s -f -o NUL -m 2 "%OLLAMA_URL%/api/tags"
                if not errorlevel 1 set "OLLAMA_READY=1"
            )
        )
    )
)
if "!OLLAMA_READY!"=="0" (
    echo [WARN] Ollama is not responding. The UI will show it as offline.
)

echo Starting AI Lab server on port %PORT% ...
start "AI Lab server" /min /D "%~dp0backend" "%PYTHON%" app.py

set "SERVER_READY=0"
for /l %%i in (1,1,30) do (
    if "!SERVER_READY!"=="0" (
        timeout /t 1 >NUL 2>NUL
        curl -s -o NUL -m 2 "http://127.0.0.1:%PORT%/api/models"
        if not errorlevel 1 set "SERVER_READY=1"
    )
)

if "!SERVER_READY!"=="1" (
    start "" "http://127.0.0.1:%PORT%/"
    echo AI Lab is running at http://127.0.0.1:%PORT%/
) else (
    echo [ERROR] Server did not start. Check the "AI Lab server" window for details.
    echo         You can also run: cd backend ^&^& python app.py
)
pause