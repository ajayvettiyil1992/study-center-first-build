# Starts the local development stack. Each server runs in its own window, so it keeps running
# until you close that window. Usage (from the project folder):  powershell -ExecutionPolicy Bypass -File .\start-local.ps1
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

# 1. Docker Desktop + PostgreSQL/Redis
docker info *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "Starting Docker Desktop..."
    Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"
    do { Start-Sleep -Seconds 3; docker info *> $null } until ($LASTEXITCODE -eq 0)
}
docker compose -f "$root\docker-compose.dev.yml" up -d

# 2. Database migrations
& "$root\backend\.venv\Scripts\python.exe" "$root\backend\manage.py" migrate --noinput

# 3. Servers, each in its own window
Start-Process powershell -WorkingDirectory "$root\backend" -ArgumentList "-NoExit", "-Command", "`$host.UI.RawUI.WindowTitle='Django :8000'; .\.venv\Scripts\python.exe manage.py runserver 127.0.0.1:8000"
Start-Process powershell -WorkingDirectory "$root\backend" -ArgumentList "-NoExit", "-Command", "`$host.UI.RawUI.WindowTitle='Celery worker'; .\.venv\Scripts\celery.exe -A config worker -l info --pool=solo"
Start-Process powershell -WorkingDirectory "$root\frontend" -ArgumentList "-NoExit", "-Command", "`$host.UI.RawUI.WindowTitle='Vite :5173'; npx vite --port 5173 --strictPort --host 127.0.0.1"

Write-Host ""
Write-Host "Starting... open http://localhost:5173 in a few seconds."
Write-Host "Stop: close the three server windows (and 'docker compose -f docker-compose.dev.yml stop' for the databases)."
