#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$APP_DIR"

uname -a
node -v || true
ffmpeg -version | head -n 2 || true
yt-dlp --version 2>/dev/null || echo "yt-dlp: not installed"
echo ""
node src/index.js --doctor
