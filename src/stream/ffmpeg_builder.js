const RESOLUTION_MAP = {
  original: null,
  '1080p': '1920:1080',
  '720p': '1280:720',
  '480p': '854:480',
  '9:16-1080': '1080:1920',
  '9:16-720': '720:1280',
  '1:1-1080': '1080:1080',
};

const CODEC_FLAG_BUILDERS = {
  libx264: (preset) => ['-preset', preset || 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p'],
  h264_nvenc: () => ['-preset', 'p4', '-tune', 'll', '-pix_fmt', 'yuv420p'],
  h264_qsv: () => ['-preset', 'veryfast', '-pix_fmt', 'nv12'],
  h264_amf: () => ['-quality', 'speed', '-pix_fmt', 'yuv420p'],
  h264_videotoolbox: () => ['-realtime', 'true', '-pix_fmt', 'yuv420p'],
  h264_mediacodec: () => ['-pix_fmt', 'yuv420p'],
  h264_vaapi: () => ['-pix_fmt', 'yuv420p'],
};

export function sanitizeStreamTitle(title = '') {
  return String(title || '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, 120);
}

function buildScaleFilter(resolutionKey) {
  const target = RESOLUTION_MAP[resolutionKey];
  if (!target) return null;
  const [w, h] = target.split(':');
  return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
}

/**
 * Build safe FFmpeg argument array (shell: false) supporting:
 * - Copy mode (0% CPU, instant passthrough)
 * - Transcode mode across CPU (libx264) and OS hardware encoders (NVENC, QSV, AMF, VideoToolbox, MediaCodec, VAAPI)
 * - Local file, Concat playlist, Direct URL, Pipe input, and OS Capture Device (dshow/avfoundation/v4l2/x11grab)
 */
export function buildFfmpegArgs({
  inputMode = 'file', // 'file' | 'concat' | 'direct_url' | 'pipe' | 'device'
  inputPath = '',
  deviceFormat = '',
  rtmpTarget = '',
  repeatMode = 'once',
  repeatCount = 1,
  encodeMode = 'copy',
  videoCodec = 'libx264',
  videoPreset = 'veryfast',
  videoBitrate = '2500k',
  maxrate = '2800k',
  bufsize = '5000k',
  audioBitrate = '128k',
  fps = 30,
  resolution = 'original',
  title = '',
  maxDurationSec = 0,
  overlayText = '',
} = {}) {
  const args = ['-hide_banner', '-y'];

  if (inputMode === 'file' || inputMode === 'concat') {
    if (repeatMode === 'infinite') {
      args.push('-stream_loop', '-1');
    } else if (repeatMode === 'count' && Number(repeatCount) > 1) {
      args.push('-stream_loop', String(Math.floor(Number(repeatCount)) - 1));
    }
  }

  // Real-time pacing for pre-recorded files/streams (not for live capture devices)
  if (inputMode !== 'device') {
    args.push('-re');
  }

  if (inputMode === 'pipe') {
    args.push('-fflags', '+nobuffer', '-i', 'pipe:0');
  } else if (inputMode === 'direct_url') {
    args.push(
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '5',
      '-i', inputPath
    );
  } else if (inputMode === 'concat') {
    args.push('-f', 'concat', '-safe', '0', '-i', inputPath);
  } else if (inputMode === 'device') {
    if (deviceFormat) args.push('-f', deviceFormat);
    if (fps) args.push('-framerate', String(Math.max(15, Math.min(60, Number(fps) || 30))));
    args.push('-i', inputPath);
  } else {
    args.push('-i', inputPath);
  }

  const effectiveEncode = inputMode === 'device' ? 'transcode' : encodeMode;
  const cleanOverlay = String(overlayText || '').trim();

  if (effectiveEncode === 'transcode') {
    const vfParts = [];
    const scaleExpr = buildScaleFilter(resolution);
    if (scaleExpr) vfParts.push(scaleExpr);
    if (cleanOverlay) {
      const escaped = cleanOverlay
        .replace(/\\/g, '\\\\')
        .replace(/:/g, '\\:')
        .replace(/'/g, "\\'");
      vfParts.push(
        `drawtext=text='${escaped}':x=24:y=24:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=8`
      );
    }
    if (vfParts.length > 0) {
      args.push('-vf', vfParts.join(','));
    }

    const chosenCodec = CODEC_FLAG_BUILDERS[videoCodec] ? videoCodec : 'libx264';
    const codecFlags = CODEC_FLAG_BUILDERS[chosenCodec](videoPreset);
    const safeFps = Math.max(15, Math.min(60, Number(fps) || 30));
    const gop = safeFps * 2;

    args.push(
      '-c:v', chosenCodec,
      ...codecFlags,
      '-r', String(safeFps),
      '-g', String(gop),
      '-b:v', videoBitrate || '2500k',
      '-maxrate', maxrate || videoBitrate || '2800k',
      '-bufsize', bufsize || '5000k',
      '-c:a', 'aac',
      '-b:a', audioBitrate || '128k',
      '-ar', '44100',
      '-ac', '2'
    );
  } else {
    args.push('-c:v', 'copy', '-c:a', 'copy');
  }

  const cleanTitle = sanitizeStreamTitle(title);
  if (cleanTitle) {
    args.push('-metadata', `title=${cleanTitle}`);
  }

  if (Number(maxDurationSec) > 0) {
    args.push('-t', String(Math.floor(Number(maxDurationSec))));
  }

  args.push(
    '-flush_packets', '1',
    '-loglevel', 'info',
    '-nostats',
    '-progress', 'pipe:1',
    '-f', 'flv',
    rtmpTarget
  );

  return args;
}

export function parseProgressLine(line, current = {}) {
  const s = String(line || '').trim();
  if (!s) return null;

  const eqIdx = s.indexOf('=');
  if (eqIdx > 0 && !s.includes(' ')) {
    const k = s.slice(0, eqIdx).trim();
    const v = s.slice(eqIdx + 1).trim();
    const patch = {};
    if (k === 'frame') patch.frame = Number(v) || 0;
    else if (k === 'fps') patch.fps = Number(v) || 0;
    else if (k === 'bitrate') patch.bitrate = v === 'N/A' ? (current.bitrate || '0kbits/s') : v;
    else if (k === 'total_size') patch.sizeBytes = Number(v) || 0;
    else if (k === 'out_time') patch.time = v.split('.')[0];
    else if (k === 'out_time_us') patch.elapsedSec = Math.max(0, Math.floor((Number(v) || 0) / 1_000_000));
    else if (k === 'speed') patch.speed = v === 'N/A' ? (current.speed || '0x') : v;
    else if (k === 'progress') patch.progressState = v;
    return Object.keys(patch).length ? patch : null;
  }

  if (s.includes('frame=')) {
    const patch = {};
    const frameM = s.match(/frame=\s*(\d+)/);
    const fpsM = s.match(/fps=\s*([\d.]+)/);
    const timeM = s.match(/time=\s*([\d:.]+)/);
    const sizeM = s.match(/size=\s*(\d+)\s*([kKmMgG]?[bB])?/);
    const bitM = s.match(/bitrate=\s*([\d.]+\s*kbits\/s)/i);
    const spdM = s.match(/speed=\s*([\d.]+x)/i);
    if (frameM) patch.frame = Number(frameM[1]);
    if (fpsM) patch.fps = Number(fpsM[1]);
    if (timeM) patch.time = timeM[1].split('.')[0];
    if (sizeM) patch.sizeBytes = Number(sizeM[1]) * 1024;
    if (bitM) patch.bitrate = bitM[1].replace(/\s+/g, '');
    if (spdM) patch.speed = spdM[1];
    return Object.keys(patch).length ? patch : null;
  }

  return null;
}

export function classifyFfmpegLogLine(line) {
  const s = String(line || '');
  if (/Stream mapping:/i.test(s)) {
    return { level: 'info', event: 'connected', message: 'Kết nối máy chủ RTMP thành công' };
  }
  if (/No such file or directory/i.test(s)) {
    return { level: 'error', event: 'fatal', message: 'Lỗi: Không tìm thấy file đầu vào' };
  }
  if (/Connection refused/i.test(s)) {
    return { level: 'error', event: 'fatal', message: 'Lỗi: Kết nối máy chủ RTMP bị từ chối' };
  }
  if (/Error opening output file|Input\/output error|Broken pipe|Server error|RTMP_Connect/i.test(s)) {
    return { level: 'error', event: 'fatal', message: `Lỗi: Không thể kết nối hoặc mất kết nối RTMP (${s.trim().slice(0, 140)})` };
  }
  if (/403 Forbidden|401 Unauthorized/i.test(s)) {
    return { level: 'error', event: 'fatal', message: 'Lỗi: Stream Key hoặc nguồn video bị từ chối (401/403)' };
  }
  return null;
}
