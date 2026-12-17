import { probeCommand, spawnSafe } from './process.js';
import { getDiskStats, getMemoryStats } from './storage_guard.js';
import { getInstallHints, getPlatformInfo } from './platform.js';

const HW_ENCODERS = [
  'h264_nvenc',
  'h264_qsv',
  'h264_amf',
  'h264_videotoolbox',
  'h264_vaapi',
  'h264_mediacodec',
];

async function detectFfmpegCapabilities(ffmpegCmd) {
  try {
    const [encodersRes, protocolsRes, filtersRes, formatsRes] = await Promise.all([
      spawnSafe(ffmpegCmd, ['-hide_banner', '-encoders'], { timeoutMs: 6000 }),
      spawnSafe(ffmpegCmd, ['-hide_banner', '-protocols'], { timeoutMs: 6000 }),
      spawnSafe(ffmpegCmd, ['-hide_banner', '-filters'], { timeoutMs: 6000 }),
      spawnSafe(ffmpegCmd, ['-hide_banner', '-formats'], { timeoutMs: 6000 }),
    ]);
    const enc = encodersRes.stdout || '';
    const proto = protocolsRes.stdout || '';
    const filt = filtersRes.stdout || '';
    const fmt = formatsRes.stdout || '';

    const availableHardwareEncoders = HW_ENCODERS.filter((name) => new RegExp(`\\b${name}\\b`).test(enc));

    return {
      libx264: /\blibx264\b/.test(enc),
      aac: /\baac\b/.test(enc),
      h264_nvenc: availableHardwareEncoders.includes('h264_nvenc'),
      h264_qsv: availableHardwareEncoders.includes('h264_qsv'),
      h264_amf: availableHardwareEncoders.includes('h264_amf'),
      h264_videotoolbox: availableHardwareEncoders.includes('h264_videotoolbox'),
      h264_vaapi: availableHardwareEncoders.includes('h264_vaapi'),
      h264_mediacodec: availableHardwareEncoders.includes('h264_mediacodec'),
      availableHardwareEncoders,
      rtmp: /\brtmp\b/.test(proto),
      rtmps: /\brtmps\b/.test(proto),
      flv: /\bflv\b/.test(fmt),
      drawtext: /\bdrawtext\b/.test(filt),
      overlay: /\boverlay\b/.test(filt),
      captureFormats: {
        dshow: /\bdshow\b/.test(fmt),
        avfoundation: /\bavfoundation\b/.test(fmt),
        v4l2: /\bvideo4linux2|v4l2\b/.test(fmt),
        x11grab: /\bx11grab\b/.test(fmt),
      },
    };
  } catch {
    return {
      libx264: false,
      aac: false,
      availableHardwareEncoders: [],
      rtmp: false,
      rtmps: false,
      flv: false,
      drawtext: false,
      overlay: false,
      captureFormats: {},
    };
  }
}

export async function collectDiagnostics(cfg, store) {
  const platformInfo = getPlatformInfo();
  const [ffmpegProbe, ffprobeProbe, ytdlpProbe, ffmpegCaps] = await Promise.all([
    probeCommand(cfg.ffmpegCommand, ['-version']),
    probeCommand(cfg.ffprobeCommand, ['-version']),
    probeCommand(cfg.ytDlpCommand, ['--version']),
    detectFfmpegCapabilities(cfg.ffmpegCommand),
  ]);

  return {
    checkedAt: new Date().toISOString(),
    app: {
      name: 'Nexus Live',
      version: '1.1.0',
      nodeVersion: process.version,
      platform: process.platform,
      osKind: platformInfo.os,
      osLabel: platformInfo.label,
      arch: process.arch,
      pid: process.pid,
      bindHost: cfg.host,
      port: cfg.port,
      maxConcurrentStreams: cfg.maxConcurrentStreams,
    },
    installHints: getInstallHints(platformInfo),
    system: {
      memory: getMemoryStats(),
      disk: {
        data: getDiskStats(cfg.dataDir),
        media: getDiskStats(cfg.mediaDir),
        temp: getDiskStats(cfg.tempDir),
      },
    },
    storage: store.health(),
    tools: {
      ffmpeg: { ...ffmpegProbe, capabilities: ffmpegCaps },
      ffprobe: ffprobeProbe,
      ytdlp: ytdlpProbe,
    },
  };
}
