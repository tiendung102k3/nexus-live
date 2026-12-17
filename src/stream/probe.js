import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { SecurityError, ValidationError, ProviderUnavailableError } from '../core/errors.js';
import { spawnSafe } from '../core/process.js';

const PRIVATE_HOST_RE = /^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i;

function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    if (low === '::1' || low === '::' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80')) {
      return true;
    }
    if (low.startsWith('::ffff:')) return isPrivateIp(low.slice(7));
    return false;
  }
  return true;
}

export function validatePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new ValidationError('URL video không hợp lệ.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new SecurityError('Chỉ hỗ trợ URL http:// hoặc https://.');
  }
  const host = (parsed.hostname || '').replace(/^\[|\]$/g, '');
  if (!host || PRIVATE_HOST_RE.test(host)) {
    throw new SecurityError('Chặn truy cập localhost hoặc tên miền nội bộ.');
  }
  if (net.isIP(host) && isPrivateIp(host)) {
    throw new SecurityError('Chặn truy cập địa chỉ IP nội bộ.');
  }
  return parsed.toString();
}

export async function assertPublicDns(rawUrl) {
  const safe = validatePublicUrl(rawUrl);
  const parsed = new URL(safe);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new SecurityError('Chặn IP nội bộ.');
    return safe;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    for (const rec of records) {
      if (isPrivateIp(rec.address)) {
        throw new SecurityError(`Tên miền ${host} trỏ về IP nội bộ (${rec.address}); đã chặn SSRF.`);
      }
    }
  } catch (err) {
    if (err instanceof SecurityError) throw err;
  }
  return safe;
}

export function timeToSeconds(timeStr) {
  const raw = String(timeStr || '').trim();
  if (!raw) return 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  const parts = raw.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds || 0)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export async function probeLocalMedia(filePath, { ffprobeCommand = 'ffprobe', ffmpegCommand = 'ffmpeg' } = {}) {
  const resolved = path.resolve(String(filePath || '').trim());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new ValidationError(`Không tìm thấy file video: ${filePath}`);
  }
  const stat = fs.statSync(resolved);

  try {
    const res = await spawnSafe(ffprobeCommand, [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      resolved,
    ], { timeoutMs: 15000 });
    const parsed = JSON.parse(res.stdout || '{}');
    const vStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
    const aStream = (parsed.streams || []).find((s) => s.codec_type === 'audio');
    const durationSec = Number(parsed.format?.duration || vStream?.duration || 0) || 0;
    let fps = 0;
    if (vStream?.r_frame_rate && vStream.r_frame_rate.includes('/')) {
      const [num, den] = vStream.r_frame_rate.split('/').map(Number);
      if (den > 0) fps = Math.round((num / den) * 100) / 100;
    }
    return {
      sourceType: 'file',
      path: resolved,
      title: path.basename(resolved, path.extname(resolved)),
      sizeBytes: stat.size,
      durationSec,
      durationFormatted: formatDuration(durationSec),
      width: vStream?.width || null,
      height: vStream?.height || null,
      videoCodec: vStream?.codec_name || null,
      audioCodec: aStream?.codec_name || null,
      fps: fps || null,
      bitrateKbps: parsed.format?.bit_rate ? Math.round(Number(parsed.format.bit_rate) / 1000) : null,
      canCopyToFlv: (!vStream || ['h264'].includes(vStream.codec_name)) && (!aStream || ['aac', 'mp3'].includes(aStream.codec_name)),
    };
  } catch {
    // Fallback to ffmpeg -i stderr duration parsing (from DoLive/video_handler.py)
    let stderr = '';
    try {
      await spawnSafe(ffmpegCommand, ['-i', resolved], { timeoutMs: 10000 });
    } catch (err) {
      stderr = err.message || '';
    }
    const m = stderr.match(/Duration:\s*(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/);
    const durationSec = m ? timeToSeconds(m[1]) : 0;
    return {
      sourceType: 'file',
      path: resolved,
      title: path.basename(resolved, path.extname(resolved)),
      sizeBytes: stat.size,
      durationSec,
      durationFormatted: formatDuration(durationSec),
      width: null,
      height: null,
      videoCodec: null,
      audioCodec: null,
      fps: null,
      bitrateKbps: null,
      canCopyToFlv: true,
    };
  }
}

export async function probeUrlMedia(rawUrl, { ytDlpCommand = 'yt-dlp', includeDirectUrl = false } = {}) {
  const safeUrl = await assertPublicDns(rawUrl);
  try {
    const args = ['--dump-single-json', '--no-warnings', '--no-playlist', '-f', 'b', safeUrl];
    const res = await spawnSafe(ytDlpCommand, args, { timeoutMs: 35000 });
    const info = JSON.parse(res.stdout || '{}');
    const durationSec = Number(info.duration || 0) || 0;
    return {
      sourceType: 'url',
      url: safeUrl,
      title: info.title || 'Livestream URL',
      uploader: info.uploader || info.channel || null,
      extractor: info.extractor_key || info.extractor || null,
      durationSec,
      durationFormatted: info.is_live ? 'LIVE' : formatDuration(durationSec),
      isLive: Boolean(info.is_live),
      thumbnail: info.thumbnail || null,
      width: info.width || null,
      height: info.height || null,
      directUrl: includeDirectUrl ? (info.url || null) : undefined,
    };
  } catch (err) {
    if (/ENOENT|không thể chạy lệnh/i.test(err.message)) {
      throw new ProviderUnavailableError('Chưa cài yt-dlp. Cài trên Termux: pkg install python-yt-dlp');
    }
    throw new ValidationError(`Không phân tích được URL video: ${err.message}`);
  }
}
