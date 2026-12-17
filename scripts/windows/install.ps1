$ErrorActionPreference = "Stop"
$AppDir = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $AppDir

Write-Host "=== Nexus Live — Cai dat cho Windows ===" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Dang cai Node.js LTS qua winget..." -ForegroundColor Yellow
    winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
}
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Write-Host "Dang cai FFmpeg qua winget..." -ForegroundColor Yellow
    winget install Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
}
if (-not (Get-Command yt-dlp -ErrorAction SilentlyContinue)) {
    Write-Host "[Tuy chon] Dang cai yt-dlp qua winget..." -ForegroundColor Yellow
    winget install yt-dlp.yt-dlp --accept-package-agreements --accept-source-agreements
}

foreach ($dir in @("data", "media", "temp", "logs")) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}
if (-not (Test-Path "config.json")) {
    Copy-Item "config.example.json" "config.json"
    Write-Host "Da tao config.json tu config.example.json"
}

Write-Host ""
node src\index.js --doctor
Write-Host ""
Write-Host "Hoan tat! Khoi chay bang: scripts\windows\start.bat" -ForegroundColor Green
