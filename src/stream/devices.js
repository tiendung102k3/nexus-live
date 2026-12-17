import fs from 'node:fs';
import { getPlatformInfo } from '../core/platform.js';
import { spawnSafe } from '../core/process.js';

/**
 * Best-effort discovery of camera / screen / audio capture devices per OS.
 */
export async function listCaptureDevices({ ffmpegCommand = 'ffmpeg' } = {}) {
  const info = getPlatformInfo();

  if (info.os === 'android') {
    return {
      os: info.os,
      supported: false,
      format: null,
      devices: [],
      hint: 'Android Termux không cấp quyền truy cập trực tiếp /dev/video* cho app không root. Hãy dùng File, Kho Video, hoặc Link URL.',
    };
  }

  if (info.os === 'linux') {
    const devices = [];
    try {
      for (const name of fs.readdirSync('/dev')) {
        if (/^video\d+$/.test(name)) {
          devices.push({ kind: 'video', id: `/dev/${name}`, label: `/dev/${name} (V4L2)` });
        }
      }
    } catch { /* ignore */ }
    if (process.env.DISPLAY) {
      devices.push({ kind: 'screen', id: process.env.DISPLAY, format: 'x11grab', label: `Màn hình X11 (${process.env.DISPLAY})` });
    }
    return {
      os: info.os,
      supported: true,
      format: 'v4l2',
      devices,
      hint: 'Ví dụ V4L2: /dev/video0 — hoặc x11grab: :0.0',
    };
  }

  if (info.os === 'windows') {
    const devices = [];
    try {
      // ffmpeg -list_devices exits non-zero when no input is provided, printing list on stderr
      await spawnSafe(ffmpegCommand, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { timeoutMs: 6000 });
    } catch (err) {
      const lines = String(err.message || '').split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/"([^"]+)"\s+\((video|audio)\)/i);
        if (m) {
          devices.push({
            kind: m[2].toLowerCase(),
            id: `${m[2].toLowerCase()}="${m[1]}"`,
            label: `${m[1]} (${m[2]})`,
          });
        }
      }
    }
    return {
      os: info.os,
      supported: true,
      format: 'dshow',
      devices,
      hint: 'Ví dụ DirectShow: video="Integrated Camera":audio="Microphone"',
    };
  }

  if (info.os === 'macos') {
    const devices = [];
    try {
      await spawnSafe(ffmpegCommand, ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''], { timeoutMs: 6000 });
    } catch (err) {
      const lines = String(err.message || '').split(/\r?\n/);
      let section = 'video';
      for (const line of lines) {
        if (/audio devices/i.test(line)) section = 'audio';
        const m = line.match(/\[(\d+)\]\s+(.+)$/);
        if (m) {
          devices.push({
            kind: section,
            id: section === 'video' ? `${m[1]}:none` : `none:${m[1]}`,
            label: `[${m[1]}] ${m[2].trim()} (${section})`,
          });
        }
      }
    }
    return {
      os: info.os,
      supported: true,
      format: 'avfoundation',
      devices,
      hint: 'Ví dụ AVFoundation: "0:0" (Camera + Mic) hoặc "1:none" (Quay màn hình)',
    };
  }

  return { os: info.os, supported: false, format: null, devices: [], hint: '' };
}
