@echo off
setlocal

set "ROOT=%~dp0"

if not exist "%ROOT%Backend\Cargo.toml" (
  echo [ERROR] Backend\Cargo.toml was not found.
  pause
  exit /b 1
)

if not exist "%ROOT%Frontend\package.json" (
  echo [ERROR] Frontend\package.json was not found.
  pause
  exit /b 1
)

where cargo >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Rust/Cargo is not installed or is not on PATH.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js/npm is not installed or is not on PATH.
  pause
  exit /b 1
)

if not exist "%ROOT%Frontend\node_modules" (
  echo Installing frontend dependencies...
  pushd "%ROOT%Frontend"
  call npm install
  if errorlevel 1 (
    popd
    echo [ERROR] Frontend dependency installation failed.
    pause
    exit /b 1
  )
  popd
)

start "AI_CRM Backend" /D "%ROOT%Backend" cmd /k cargo run
start "AI_CRM Frontend" /D "%ROOT%Frontend" cmd /k npm run dev

echo AI_CRM started. Frontend: http://localhost:4321  Backend: http://127.0.0.1:3001
endlocal
