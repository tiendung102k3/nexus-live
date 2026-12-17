import fs from 'node:fs';
import path from 'node:path';
import { resolveBinaryCommand } from './platform.js';

export const DEFAULT_CONFIG = {
  host: '127.0.0.1',
  port: 8788,
  allowLan: false,
  dataDir: './data',
  mediaDir: './media',
  tempDir: './temp',
  logsDir: './logs',
  minFreeStorageMb: 200,
  maxUploadBytes: 4 * 1024 * 1024 * 1024,
  maxConcurrentStreams: 3,
  ffmpegCommand: 'ffmpeg',
  ffprobeCommand: 'ffprobe',
  ytDlpCommand: 'yt-dlp',
  streamDefaults: {
    encodeMode: 'copy',
    videoCodec: 'auto',
    videoPreset: 'veryfast',
    videoBitrate: '2500k',
    maxrate: '2800k',
    bufsize: '5000k',
    audioBitrate: '128k',
    fps: 30,
    resolution: 'original',
    autoReconnect: true,
    reconnectDelaySec: 5,
    maxReconnects: 10,
    urlMode: 'pipe',
  },
  security: {
    pinEnabled: false,
    pinHash: '',
  },
};

function deepMerge(target, source) {
  const out = { ...target };
  for (const [k, v] of Object.entries(source || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') {
      out[k] = deepMerge(out[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function resolveConfigPaths(cfg, rootDir = process.cwd()) {
  const resolveDir = (p) => (path.isAbsolute(p) ? p : path.resolve(rootDir, p));
  return {
    ...cfg,
    rootDir,
    dataDir: resolveDir(cfg.dataDir),
    mediaDir: resolveDir(cfg.mediaDir),
    tempDir: resolveDir(cfg.tempDir),
    logsDir: resolveDir(cfg.logsDir),
  };
}

export function loadConfig({ rootDir = process.cwd(), configPath = null, overrides = {} } = {}) {
  const resolvedPath = configPath
    ? path.resolve(rootDir, configPath)
    : path.join(rootDir, 'config.json');

  let fileCfg = {};
  if (fs.existsSync(resolvedPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
    } catch {
      fileCfg = {};
    }
  }

  let merged = deepMerge(DEFAULT_CONFIG, fileCfg);
  if (process.env.NEXUS_HOST) merged.host = process.env.NEXUS_HOST;
  if (process.env.NEXUS_PORT) merged.port = Number(process.env.NEXUS_PORT) || merged.port;
  if (process.env.NEXUS_ALLOW_LAN === '1') {
    merged.allowLan = true;
    merged.host = '0.0.0.0';
  }
  merged = deepMerge(merged, overrides);
  const finalCfg = resolveConfigPaths(merged, rootDir);
  finalCfg.ffmpegCommand = resolveBinaryCommand(finalCfg.ffmpegCommand, ['ffmpeg']);
  finalCfg.ffprobeCommand = resolveBinaryCommand(finalCfg.ffprobeCommand, ['ffprobe']);
  finalCfg.ytDlpCommand = resolveBinaryCommand(finalCfg.ytDlpCommand, ['yt-dlp']);
  finalCfg.configFile = resolvedPath;
  return finalCfg;
}

export function saveConfig(cfg, updates = {}) {
  const targetPath = cfg.configFile || path.join(cfg.rootDir || process.cwd(), 'config.json');
  let current = {};
  if (fs.existsSync(targetPath)) {
    try {
      current = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    } catch {
      current = {};
    }
  }
  const next = deepMerge(current, updates);
  const tmp = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, targetPath);
  return loadConfig({ rootDir: cfg.rootDir || process.cwd(), configPath: targetPath });
}

export function ensureAppDirs(cfg) {
  for (const dir of [cfg.dataDir, cfg.mediaDir, cfg.tempDir, cfg.logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
