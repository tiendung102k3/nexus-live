#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

echo "=== Nexus Live — Cài đặt cho Termux ARM64 ==="
if command -v pkg >/dev/null 2>&1; then
  pkg update || true
  pkg install nodejs-lts ffmpeg || true
fi

cd "$APP_DIR"
mkdir -p data media temp logs
if [ ! -f config.json ]; then
  cp config.example.json config.json
  echo "Đã tạo config.json từ config.example.json"
fi

echo ""
echo "[Tùy chọn] Để livestream từ link YouTube / Facebook / TikTok:"
echo "  pkg install python-yt-dlp"
echo ""
node src/index.js --doctor || true
echo ""
echo "Hoàn tất! Khởi chạy bằng: bash scripts/termux/start.sh"
