import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { collectDiagnostics } from '../core/doctor.js';
import { AppError, NotFoundError, SecurityError, ValidationError } from '../core/errors.js';
import { saveConfig } from '../core/config.js';
import { getBrowseRoots, getPlatformInfo } from '../core/platform.js';
import { getDiskStats, getMemoryStats } from '../core/storage_guard.js';
import { listCaptureDevices } from '../stream/devices.js';
import { RTMP_PLATFORMS, maskStreamKey } from '../stream/rtmp.js';
import { probeLocalMedia, probeUrlMedia } from '../stream/probe.js';
import {
  checkOrigin,
  isMediaFile,
  parseMultipartToDisk,
  resolveInside,
  safeFileName,
  validateMediaExtension,
} from './security.js';
import { attachRealtime } from './ws.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.flv': 'video/x-flv',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

const SPA_ROUTES = new Set([
  '/', '/home', '/golive', '/streams', '/channels', '/media', '/history', '/settings', '/diagnostics',
]);

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        return reject(new ValidationError('Payload JSON vượt quá giới hạn.'));
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new ValidationError('Nội dung JSON không hợp lệ.'));
      }
    });
    req.on('error', reject);
  });
}

function streamFile(req, res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return sendJson(res, 404, { error: 'Không tìm thấy file.' });
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const ctype = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'content-type': ctype,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  };

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m) {
      const start = m[1] ? Number(m[1]) : Math.max(0, stat.size - Number(m[2]));
      const end = m[2] && m[1] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
      if (start >= stat.size || end < start) {
        res.writeHead(416, { 'content-range': `bytes */${stat.size}` });
        return res.end();
      }
      res.writeHead(206, {
        ...headers,
        'content-range': `bytes ${start}-${end}/${stat.size}`,
        'content-length': end - start + 1,
      });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(filePath, { start, end }).pipe(res);
    }
  }

  res.writeHead(200, { ...headers, 'content-length': stat.size });
  if (req.method === 'HEAD') return res.end();
  return fs.createReadStream(filePath).pipe(res);
}

function serveStatic(webRoot, pathname, req, res) {
  const rel = pathname === '/' || SPA_ROUTES.has(pathname) ? 'index.html' : pathname.replace(/^\/+/, '');
  let target;
  try {
    target = resolveInside(webRoot, rel);
  } catch {
    return false;
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return false;
  streamFile(req, res, target);
  return true;
}

function sanitizeChannelOut(ch, reveal = false) {
  const out = { ...ch, streamKeyMasked: maskStreamKey(ch.streamKey), hasStreamKey: Boolean(ch.streamKey) };
  if (!reveal) delete out.streamKey;
  return out;
}

function sanitizeStreamOut(s, activeSession = null, reveal = false) {
  const out = {
    ...s,
    streamKeyMasked: maskStreamKey(s.streamKey),
    hasStreamKey: Boolean(s.streamKey),
    active: activeSession,
  };
  if (!reveal) delete out.streamKey;
  return out;
}

function hashPin(pin) {
  return crypto.createHash('sha256').update(`nexus-live:${pin}`).digest('hex');
}

export function createServer({ cfg, store, manager, eventBus, logger }) {
  let liveCfg = cfg;
  const webRoot = path.resolve(liveCfg.rootDir || process.cwd(), 'web');
  const activeTokens = new Set();

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = decodeURIComponent(urlObj.pathname);

      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || '')) {
        checkOrigin(req);
      }

      // Static & SPA routes
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (pathname === '/api/events') {
          return sseHandler.handleSse(req, res);
        }
        if (!pathname.startsWith('/api/')) {
          if (serveStatic(webRoot, pathname, req, res)) return;
        }
      }

      // Optional PIN auth gate when enabled
      if (liveCfg.security?.pinEnabled && liveCfg.security?.pinHash) {
        const openPaths = new Set(['/api/health', '/api/auth/status', '/api/auth/login']);
        if (pathname.startsWith('/api/') && !openPaths.has(pathname)) {
          const authHeader = String(req.headers['x-nexus-pin-token'] || '');
          if (!activeTokens.has(authHeader)) {
            return sendJson(res, 401, { error: 'Cần nhập mã PIN để truy cập Nexus Live.', pinRequired: true });
          }
        }
      }

      // ---- Auth ----
      if (pathname === '/api/auth/status' && req.method === 'GET') {
        const token = String(req.headers['x-nexus-pin-token'] || '');
        const pinEnabled = Boolean(liveCfg.security?.pinEnabled && liveCfg.security?.pinHash);
        return sendJson(res, 200, {
          pinEnabled,
          authenticated: !pinEnabled || activeTokens.has(token),
        });
      }

      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const pin = String(body.pin || '');
        if (!liveCfg.security?.pinEnabled || hashPin(pin) === liveCfg.security?.pinHash) {
          const token = crypto.randomUUID();
          activeTokens.add(token);
          return sendJson(res, 200, { ok: true, token });
        }
        throw new SecurityError('Mã PIN không chính xác.');
      }

      // ---- Health & System ----
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          app: 'Nexus Live',
          version: '1.1.0',
          platform: getPlatformInfo(),
          storage: store.health(),
          activeStreams: manager.getActiveSnapshots().length,
          memory: getMemoryStats(),
          disk: getDiskStats(liveCfg.dataDir),
        });
      }

      if (pathname === '/api/devices' && req.method === 'GET') {
        const result = await listCaptureDevices({ ffmpegCommand: liveCfg.ffmpegCommand });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/diagnostics' && req.method === 'GET') {
        const report = await collectDiagnostics(liveCfg, store);
        return sendJson(res, 200, report);
      }

      if (pathname === '/api/platforms' && req.method === 'GET') {
        return sendJson(res, 200, { platforms: Object.values(RTMP_PLATFORMS) });
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        return sendJson(res, 200, {
          host: liveCfg.host,
          port: liveCfg.port,
          allowLan: liveCfg.allowLan,
          maxConcurrentStreams: liveCfg.maxConcurrentStreams,
          minFreeStorageMb: liveCfg.minFreeStorageMb,
          streamDefaults: liveCfg.streamDefaults,
          security: { pinEnabled: Boolean(liveCfg.security?.pinEnabled && liveCfg.security?.pinHash) },
        });
      }

      if (pathname === '/api/config' && req.method === 'PUT') {
        const body = await readJsonBody(req);
        const updates = {};
        if (body.maxConcurrentStreams !== undefined) {
          updates.maxConcurrentStreams = Math.max(1, Math.min(10, Number(body.maxConcurrentStreams) || 3));
        }
        if (body.streamDefaults && typeof body.streamDefaults === 'object') {
          updates.streamDefaults = body.streamDefaults;
        }
        if (body.security && typeof body.security === 'object') {
          if (body.security.pinEnabled === false) {
            updates.security = { pinEnabled: false, pinHash: '' };
          } else if (body.security.newPin) {
            const pin = String(body.security.newPin).trim();
            if (pin.length < 4) throw new ValidationError('Mã PIN phải từ 4 ký tự trở lên.');
            updates.security = { pinEnabled: true, pinHash: hashPin(pin) };
          }
        }
        liveCfg = saveConfig(liveCfg, updates);
        manager.cfg = liveCfg;
        logger.info('Đã cập nhật cấu hình Nexus Live.');
        return sendJson(res, 200, { ok: true, streamDefaults: liveCfg.streamDefaults });
      }

      if (pathname === '/api/logs' && req.method === 'GET') {
        const limit = Number(urlObj.searchParams.get('limit') || 120);
        return sendJson(res, 200, { logs: logger.recent(limit) });
      }

      // ---- Probe (Local file or URL) ----
      if (pathname === '/api/probe' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const type = body.sourceType || (body.url ? 'url' : 'file');
        if (type === 'url') {
          const info = await probeUrlMedia(body.url || body.sourceValue, { ytDlpCommand: liveCfg.ytDlpCommand });
          return sendJson(res, 200, info);
        }
        const info = await probeLocalMedia(body.path || body.sourceValue, {
          ffprobeCommand: liveCfg.ffprobeCommand,
          ffmpegCommand: liveCfg.ffmpegCommand,
        });
        return sendJson(res, 200, info);
      }

      // ---- Media Library & File Browser ----
      if (pathname === '/api/media' && req.method === 'GET') {
        fs.mkdirSync(liveCfg.mediaDir, { recursive: true });
        const items = [];
        for (const name of fs.readdirSync(liveCfg.mediaDir)) {
          const full = path.join(liveCfg.mediaDir, name);
          try {
            const st = fs.statSync(full);
            if (st.isFile() && isMediaFile(name)) {
              items.push({ name, path: full, sizeBytes: st.size, mtime: st.mtime.toISOString() });
            }
          } catch { /* ignore */ }
        }
        items.sort((a, b) => b.mtime.localeCompare(a.mtime));
        return sendJson(res, 200, { mediaDir: liveCfg.mediaDir, items });
      }

      if (pathname === '/api/upload' && req.method === 'POST') {
        const parsed = await parseMultipartToDisk(req, liveCfg.mediaDir, { maxBytes: liveCfg.maxUploadBytes });
        if (!parsed.files.length) {
          throw new ValidationError('Chưa chọn file video để upload.');
        }
        const f = parsed.files[0];
        try {
          validateMediaExtension(f.filename);
        } catch (err) {
          try { fs.unlinkSync(f.path); } catch { /* ignore */ }
          throw err;
        }
        let probe = null;
        try {
          probe = await probeLocalMedia(f.path, {
            ffprobeCommand: liveCfg.ffprobeCommand,
            ffmpegCommand: liveCfg.ffmpegCommand,
          });
        } catch { /* optional */ }
        logger.info(`Đã upload video: ${f.filename} (${f.size} bytes)`);
        return sendJson(res, 201, {
          ok: true,
          file: {
            name: path.basename(f.path),
            originalName: f.filename,
            path: f.path,
            sizeBytes: f.size,
            probe,
          },
        });
      }

      if (pathname.startsWith('/api/media/') && req.method === 'DELETE') {
        const name = safeFileName(pathname.slice('/api/media/'.length));
        const target = resolveInside(liveCfg.mediaDir, name);
        if (fs.existsSync(target) && fs.statSync(target).isFile()) {
          fs.unlinkSync(target);
        }
        return sendJson(res, 200, { ok: true });
      }

      if (pathname.startsWith('/api/media/preview/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const name = safeFileName(pathname.slice('/api/media/preview/'.length));
        const target = resolveInside(liveCfg.mediaDir, name);
        return streamFile(req, res, target);
      }

      if (pathname === '/api/browse' && req.method === 'GET') {
        const requested = urlObj.searchParams.get('dir') || '';
        const roots = getBrowseRoots(liveCfg.mediaDir);
        const targetDir = requested ? path.resolve(requested) : liveCfg.mediaDir;
        if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
          throw new ValidationError(`Thư mục không tồn tại: ${targetDir}`);
        }
        const entries = [];
        for (const ent of fs.readdirSync(targetDir, { withFileTypes: true })) {
          if (ent.name.startsWith('.')) continue;
          const full = path.join(targetDir, ent.name);
          try {
            if (ent.isDirectory()) {
              entries.push({ type: 'dir', name: ent.name, path: full });
            } else if (ent.isFile() && isMediaFile(ent.name)) {
              const st = fs.statSync(full);
              entries.push({ type: 'file', name: ent.name, path: full, sizeBytes: st.size });
            }
          } catch { /* ignore unreadable entries on Android */ }
        }
        entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
        return sendJson(res, 200, {
          currentDir: targetDir,
          parentDir: path.dirname(targetDir),
          roots,
          entries: entries.slice(0, 250),
        });
      }

      // ---- Channels (Saved RTMP) ----
      if (pathname === '/api/channels' && req.method === 'GET') {
        const reveal = urlObj.searchParams.get('reveal') === '1';
        return sendJson(res, 200, {
          channels: store.listChannels().map((c) => sanitizeChannelOut(c, reveal)),
        });
      }

      if (pathname === '/api/channels' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.name) throw new ValidationError('Tên kênh không được để trống.');
        if (!body.streamKey) throw new ValidationError('Stream Key không được để trống.');
        const saved = store.saveChannel(body);
        return sendJson(res, 201, { channel: sanitizeChannelOut(saved) });
      }

      if (pathname.startsWith('/api/channels/')) {
        const id = pathname.slice('/api/channels/'.length);
        if (req.method === 'GET') {
          const ch = store.getChannel(id);
          if (!ch) throw new NotFoundError('Không tìm thấy kênh RTMP.');
          return sendJson(res, 200, { channel: sanitizeChannelOut(ch, urlObj.searchParams.get('reveal') === '1') });
        }
        if (req.method === 'PUT') {
          const existing = store.getChannel(id);
          if (!existing) throw new NotFoundError('Không tìm thấy kênh RTMP.');
          const body = await readJsonBody(req);
          const next = { ...existing, ...body, id };
          if (!body.streamKey) next.streamKey = existing.streamKey;
          const saved = store.saveChannel(next);
          return sendJson(res, 200, { channel: sanitizeChannelOut(saved) });
        }
        if (req.method === 'DELETE') {
          store.deleteChannel(id);
          return sendJson(res, 200, { ok: true });
        }
      }

      // ---- Streams (Saved Profiles & Live Control) ----
      if (pathname === '/api/streams' && req.method === 'GET') {
        const streams = store.listStreams().map((s) => sanitizeStreamOut(s, manager.getActiveSession(s.id)));
        return sendJson(res, 200, {
          streams,
          active: manager.getActiveSnapshots(),
        });
      }

      if (pathname === '/api/streams' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const saved = store.saveStream(body);
        return sendJson(res, 201, { stream: sanitizeStreamOut(saved, manager.getActiveSession(saved.id)) });
      }

      if (pathname === '/api/quick-start' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const name = String(body.name || body.title || `Live ${new Date().toLocaleTimeString('vi-VN')}`).trim();
        const saved = store.saveStream({
          ...body,
          name,
          status: 'idle',
        });
        const session = await manager.startStream(saved.id);
        return sendJson(res, 200, { ok: true, stream: sanitizeStreamOut(store.getStream(saved.id), session), session });
      }

      if (pathname === '/api/streams/stop-all' && req.method === 'POST') {
        const result = await manager.stopAll();
        return sendJson(res, 200, result);
      }

      const streamActionMatch = pathname.match(/^\/api\/streams\/([^/]+)\/(start|stop|restart)$/);
      if (streamActionMatch && req.method === 'POST') {
        const [, id, action] = streamActionMatch;
        if (action === 'start') {
          const session = await manager.startStream(id);
          return sendJson(res, 200, { ok: true, session });
        }
        if (action === 'stop') {
          const result = await manager.stopStream(id);
          return sendJson(res, 200, result);
        }
        if (action === 'restart') {
          const session = await manager.restartStream(id);
          return sendJson(res, 200, { ok: true, session });
        }
      }

      if (pathname.startsWith('/api/streams/')) {
        const id = pathname.slice('/api/streams/'.length);
        if (req.method === 'GET') {
          const s = store.getStream(id);
          if (!s) throw new NotFoundError('Không tìm thấy cấu hình luồng.');
          return sendJson(res, 200, {
            stream: sanitizeStreamOut(s, manager.getActiveSession(id), urlObj.searchParams.get('reveal') === '1'),
          });
        }
        if (req.method === 'PUT') {
          const existing = store.getStream(id);
          if (!existing) throw new NotFoundError('Không tìm thấy cấu hình luồng.');
          const body = await readJsonBody(req);
          const next = { ...existing, ...body, id };
          if (!body.streamKey) next.streamKey = existing.streamKey;
          const saved = store.saveStream(next);
          return sendJson(res, 200, { stream: sanitizeStreamOut(saved, manager.getActiveSession(id)) });
        }
        if (req.method === 'DELETE') {
          await manager.stopStream(id);
          store.deleteStream(id);
          return sendJson(res, 200, { ok: true });
        }
      }

      // ---- Stream Runs & Logs ----
      if (pathname === '/api/runs' && req.method === 'GET') {
        const streamId = urlObj.searchParams.get('streamId') || null;
        const limit = Math.min(200, Number(urlObj.searchParams.get('limit') || 50));
        return sendJson(res, 200, { runs: store.listRuns({ streamId, limit }) });
      }

      const runLogsMatch = pathname.match(/^\/api\/runs\/([^/]+)\/logs$/);
      if (runLogsMatch && req.method === 'GET') {
        const limit = Math.min(500, Number(urlObj.searchParams.get('limit') || 200));
        return sendJson(res, 200, { logs: store.getRunLogs(runLogsMatch[1], limit) });
      }

      return sendJson(res, 404, { error: `Không tìm thấy route: ${pathname}` });
    } catch (err) {
      const status = err instanceof AppError ? err.status : 500;
      if (status >= 500) logger?.error(`HTTP ${status}: ${err.message}`);
      return sendJson(res, status, {
        error: err.message || 'Lỗi máy chủ nội bộ.',
        code: err.code || 'INTERNAL_ERROR',
      });
    }
  });

  const sseHandler = attachRealtime(server, eventBus);
  return { server };
}
