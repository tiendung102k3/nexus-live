#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

echo "=== Nexus Live — Cài đặt cho macOS / Linux ==="
OS="$(uname -s)"
if [ "$OS" = "Darwin" ]; then
  if command -v brew >/dev/null 2>&1; then
    command -v node >/dev/null 2>&1 || brew install node
    command -v ffmpeg >/dev/null 2>&1 || brew install ffmpeg
    command -v yt-dlp >/dev/null 2>&1 || brew install yt-dlp || true
  else
    echo "Hãy cài Homebrew rồi chạy: brew install node ffmpeg yt-dlp"
  fi
elif [ "$OS" = "Linux" ]; then
  if command -v apt-get >/dev/null 2>&1; then
    command -v ffmpeg >/dev/null 2>&1 || { sudo apt-get update && sudo apt-get install -y ffmpeg; }
  elif command -v dnf >/dev/null 2>&1; then
    command -v ffmpeg >/dev/null 2>&1 || sudo dnf install -y ffmpeg
  elif command -v pacman >/dev/null 2>&1; then
    command -v ffmpeg >/dev/null 2>&1 || sudo pacman -Sy --noconfirm ffmpeg
  fi
fi

cd "$APP_DIR"
mkdir -p data media temp logs
if [ ! -f config.json ]; then
  cp config.example.json config.json
  echo "Đã tạo config.json từ config.example.json"
fi

node src/index.js --doctor || true
echo ""
echo "Hoàn tất! Khởi chạy bằng: bash scripts/unix/start.sh"
