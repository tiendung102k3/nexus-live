# Nexus Live

Ứng dụng **Node.js ESM + Web UI đa ngôn ngữ (VI / EN)**, chuyển đổi và nâng cấp toàn diện bộ công cụ Python Livestream (`DoLive`, `dostream`, `tool_live`, `modernized_tool`) sang kiến trúc Nexus chạy đa hệ điều hành (**Windows, macOS, Linux, Android Termux & Docker**) với **0 dependency npm ngoài**.

## Tính năng chính

- **Đa hệ điều hành (Cross-Platform):**
  - Tự động nhận diện **Windows**, **macOS**, **Linux**, **Android/Termux**, tự tìm đường dẫn binary (`ffmpeg.exe`, Homebrew, WinGet, Termux).
  - Duyệt file trực quan theo OS (ổ đĩa `C:\`/`D:\`, `Videos`/`Movies`/`Downloads`, `/storage/emulated/0`).
  - Thông báo hoàn tất luồng trên từng OS (Windows PowerShell Balloon, macOS `osascript`, Linux `notify-send`, Android `termux-notification`).
- **Phát Live đa nguồn:**
  - File video trên máy, Upload trực tiếp (streaming ra đĩa), Playlist nhiều video (`concat`), Link URL (`yt-dlp` pipe hoặc direct), và **Camera / Quay màn hình** (`dshow` Windows, `avfoundation` macOS, `v4l2`/`x11grab` Linux).
- **Tăng tốc phần cứng (Hardware Encoder) & Mã hóa:**
  - **Copy gốc (`-c:v copy -c:a copy`)**: 0% CPU.
  - **Transcode H.264**: hỗ trợ tự động chọn GPU hoặc chọn thủ công `h264_nvenc` (NVIDIA), `h264_qsv` (Intel), `h264_amf` (AMD), `h264_videotoolbox` (macOS), `h264_vaapi` (Linux), `h264_mediacodec` (Android), hoặc `libx264` (CPU).
- **Đa nền tảng RTMP & Quản lý Luồng:**
  - Facebook Live (`rtmps`), YouTube Live, TikTok Live, Twitch, RTMP tùy chỉnh; chạy nhiều luồng song song, lặp 24/7, tự kết nối lại (`autoReconnect`), hẹn giờ (`scheduledAt`), ẩn Stream Key trong log, khóa PIN tùy chọn.

## Cài đặt & Khởi chạy

### 1. Windows (PowerShell / CMD)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\install.ps1
scripts\windows\start.bat
```

### 2. macOS / Linux
```bash
bash scripts/unix/install.sh
bash scripts/unix/start.sh
```

### 3. Android (Termux ARM64)
```bash
bash scripts/termux/install.sh
bash scripts/termux/start.sh
```

### 4. Docker
```bash
docker compose up -d --build
```

Mở trình duyệt tại: **`http://127.0.0.1:8788`** (thêm `--lan` nếu muốn truy cập từ thiết bị khác trong mạng nội bộ).
