@echo off
setlocal
cd /d "%~dp0..\.."
echo === System Info ===
node -v
ffmpeg -version | findstr /B "ffmpeg"
echo.
echo === Nexus Live Doctor ===
node src\index.js --doctor
pause
