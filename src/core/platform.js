import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function detectOsKind(platform = process.platform) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  if (platform === 'android') return 'android';
  if (
    process.env.TERMUX_VERSION ||
    fs.existsSync('/data/data/com.termux/files/usr') ||
    fs.existsSync('/data/user/0/com.agy/files/usr')
  ) {
    return 'android';
  }
  return 'linux';
}

export function getPlatformInfo() {
  const kind = detectOsKind();
  const labels = {
    windows: 'Windows',
    macos: 'macOS',
    linux: 'Linux',
    android: 'Android (Termux / Native)',
  };
  return {
    os: kind,
    label: labels[kind] || process.platform,
    rawPlatform: process.platform,
    arch: process.arch,
    release: os.release(),
    hostname: os.hostname(),
    defaultCaptureFormat:
      kind === 'windows' ? 'dshow' : kind === 'macos' ? 'avfoundation' : kind === 'linux' ? 'v4l2' : null,
  };
}

export function getInstallHints(info = getPlatformInfo()) {
  if (info.os === 'windows') {
    return {
      ffmpeg: 'winget install Gyan.FFmpeg',
      ytdlp: 'winget install yt-dlp.yt-dlp',
      startCmd: 'scripts\\windows\\start.bat',
    };
  }
  if (info.os === 'macos') {
    return {
      ffmpeg: 'brew install ffmpeg',
      ytdlp: 'brew install yt-dlp',
      startCmd: 'bash scripts/unix/start.sh',
    };
  }
  if (info.os === 'android') {
    return {
      ffmpeg: 'pkg install ffmpeg',
      ytdlp: 'pkg install python-yt-dlp',
      startCmd: 'bash scripts/termux/start.sh',
    };
  }
  return {
    ffmpeg: 'sudo apt update && sudo apt install -y ffmpeg',
    ytdlp: 'pip install -U yt-dlp',
    startCmd: 'bash scripts/unix/start.sh',
  };
}

/**
 * Resolve cross-platform binary paths (supports Windows .exe and common Homebrew/WinGet dirs).
 */
export function resolveBinaryCommand(command, fallbackBins = []) {
  const raw = String(command || '').trim();
  if (!raw) return raw;
  if (path.isAbsolute(raw) && fs.existsSync(raw)) return raw;

  const isWin = process.platform === 'win32';
  const candidates = [raw, ...fallbackBins];
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);

  if (isWin) {
    const localApp = process.env.LOCALAPPDATA || '';
    if (localApp) {
      pathDirs.push(path.join(localApp, 'Microsoft', 'WinGet', 'Links'));
    }
    pathDirs.push('C:\\ffmpeg\\bin', 'C:\\Program Files\\ffmpeg\\bin');
  } else {
    pathDirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  }

  for (const name of candidates) {
    const namesToTry = isWin && !name.toLowerCase().endsWith('.exe') ? [name, `${name}.exe`] : [name];
    for (const dir of pathDirs) {
      for (const n of namesToTry) {
        const full = path.join(dir, n);
        try {
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            return full;
          }
        } catch { /* ignore */ }
      }
    }
  }
  return raw;
}

export function getBrowseRoots(mediaDir) {
  const info = getPlatformInfo();
  const roots = [];
  const seen = new Set();
  const pushRoot = (label, dirPath) => {
    if (!dirPath) return;
    const resolved = path.resolve(dirPath);
    if (seen.has(resolved)) return;
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        seen.add(resolved);
        roots.push({ label, path: resolved });
      }
    } catch { /* ignore */ }
  };

  pushRoot('Kho Media Nexus', mediaDir);

  const home = os.homedir();
  if (info.os === 'android') {
    pushRoot('Bộ nhớ điện thoại (/sdcard)', '/storage/emulated/0');
    pushRoot('Movies', '/storage/emulated/0/Movies');
    pushRoot('Download', '/storage/emulated/0/Download');
  } else {
    pushRoot('Videos', path.join(home, 'Videos'));
    pushRoot('Movies', path.join(home, 'Movies'));
    pushRoot('Downloads', path.join(home, 'Downloads'));
    pushRoot('Desktop', path.join(home, 'Desktop'));
  }

  pushRoot('Home', home);

  if (info.os === 'windows') {
    for (const letter of ['C', 'D', 'E', 'F']) {
      pushRoot(`Ổ ${letter}:`, `${letter}:\\`);
    }
  } else if (info.os === 'macos') {
    pushRoot('Volumes', '/Volumes');
  } else if (info.os === 'linux') {
    pushRoot('Mount (/mnt)', '/mnt');
  }

  return roots;
}
