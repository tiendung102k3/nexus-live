import { ValidationError } from '../core/errors.js';

export const RTMP_PLATFORMS = {
  fb: {
    id: 'fb',
    label: 'Facebook Live',
    url: 'rtmps://live-api-s.facebook.com:443/rtmp/',
    legacyUrl: 'rtmp://live-api-s.facebook.com:443/rtmp/',
    hint: 'Hỗ trợ RTMPS (port 443) từ Live Producer.',
  },
  yt: {
    id: 'yt',
    label: 'YouTube Live',
    url: 'rtmp://a.rtmp.youtube.com/live2/',
    hint: 'Server RTMP chính của YouTube Studio.',
  },
  tiktok: {
    id: 'tiktok',
    label: 'TikTok Live',
    url: 'rtmp://push-rtmp-l1-sg01.tiktokcdn.com/game/',
    hint: 'Lấy URL & Stream Key trong TikTok LIVE Studio / Seller.',
  },
  twitch: {
    id: 'twitch',
    label: 'Twitch',
    url: 'rtmp://live.twitch.tv/app/',
    hint: 'Ingest server mặc định của Twitch.',
  },
  other: {
    id: 'other',
    label: 'RTMP Tùy chỉnh',
    url: '',
    hint: 'Nhập rtmp:// hoặc rtmps:// bất kỳ.',
  },
};

export function resolveRtmpBaseUrl(platform, customUrl = '') {
  const key = String(platform || 'other').toLowerCase();
  if (key !== 'other' && RTMP_PLATFORMS[key]?.url) {
    return customUrl && key === 'fb' && customUrl.startsWith('rtmp')
      ? customUrl.trim()
      : RTMP_PLATFORMS[key].url;
  }
  return String(customUrl || '').trim();
}

export function validateRtmpUrl(url) {
  const clean = String(url || '').trim();
  if (!clean) {
    throw new ValidationError('Thiếu URL máy chủ RTMP.');
  }
  if (!/^rtmps?:\/\/.+/i.test(clean)) {
    throw new ValidationError('URL RTMP phải bắt đầu bằng rtmp:// hoặc rtmps://.');
  }
  if (/[\r\n\0]/.test(clean)) {
    throw new ValidationError('URL RTMP chứa ký tự không hợp lệ.');
  }
  return clean;
}

export function buildRtmpTarget({ platform = 'other', rtmpUrl = '', streamKey = '' } = {}) {
  const base = validateRtmpUrl(resolveRtmpBaseUrl(platform, rtmpUrl));
  const key = String(streamKey || '').trim();
  if (!key) {
    throw new ValidationError('Thiếu Stream Key.');
  }
  if (/[\r\n\0\s]/.test(key)) {
    throw new ValidationError('Stream Key không hợp lệ (chứa khoảng trắng hoặc xuống dòng).');
  }
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${key}`;
}

export function maskStreamKey(key = '') {
  const s = String(key || '');
  if (!s) return '';
  if (s.length <= 6) return '******';
  return `${s.slice(0, 3)}••••••${s.slice(-3)}`;
}
