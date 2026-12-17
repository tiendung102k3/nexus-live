import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SecurityError, ValidationError } from '../core/errors.js';

const ALLOWED_MEDIA_EXT = new Set([
  '.mp4', '.mkv', '.mov', '.webm', '.avi', '.m4v', '.flv', '.ts',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus',
]);

export function safeFileName(name = 'file') {
  return String(name).replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
}

export function resolveInside(baseDir, userRelPath) {
  const root = path.resolve(baseDir);
  const clean = String(userRelPath || '').replace(/^\/+/, '');
  const target = path.resolve(root, clean);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new SecurityError('Phát hiện đường dẫn vượt ngoài thư mục cho phép.');
  }
  return target;
}

export function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let u;
  try {
    u = new URL(origin);
  } catch {
    throw new SecurityError('Origin header không hợp lệ.');
  }
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
  const reqHost = String(req.headers.host || '').split(':')[0];
  if (reqHost) allowedHosts.add(reqHost);
  if (!['http:', 'https:'].includes(u.protocol) || !allowedHosts.has(u.hostname)) {
    throw new SecurityError(`Từ chối Origin không khớp localhost: ${origin}`);
  }
}

export function validateMediaExtension(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (!ALLOWED_MEDIA_EXT.has(ext)) {
    throw new ValidationError(`Định dạng media không được hỗ trợ: ${ext || '(trống)'}`);
  }
  return ext;
}

export function isMediaFile(filename) {
  return ALLOWED_MEDIA_EXT.has(path.extname(String(filename || '')).toLowerCase());
}

/**
 * Streaming multipart/form-data parser that writes file parts directly to disk
 * without buffering large videos in RAM (critical for Android ARM64 devices).
 */
export function parseMultipartToDisk(req, destDir, { maxBytes = 4 * 1024 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '');
    const m = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
    if (!m) {
      return reject(new ValidationError('Thiếu multipart boundary trong Content-Type.'));
    }
    const boundaryStr = m[1] || m[2];
    const boundaryBuf = Buffer.from(`--${boundaryStr}`);
    const crlf = Buffer.from('\r\n\r\n');

    fs.mkdirSync(destDir, { recursive: true });
    let totalRead = 0;
    let buffer = Buffer.alloc(0);
    let state = 'preamble';
    let currentPart = null;
    const fields = {};
    const files = [];
    let aborted = false;

    const cleanupOnError = (err) => {
      if (aborted) return;
      aborted = true;
      if (currentPart?.stream) {
        try { currentPart.stream.destroy(); } catch { /* ignore */ }
      }
      for (const f of files) {
        try { fs.unlinkSync(f.path); } catch { /* ignore */ }
      }
      reject(err);
    };

    const pendingFlushes = [];

    const closeCurrentPart = () => {
      if (!currentPart) return;
      if (currentPart.stream) {
        const part = currentPart;
        pendingFlushes.push(new Promise((res, rej) => {
          part.stream.once('finish', res);
          part.stream.once('error', rej);
        }));
        part.stream.end();
        files.push({
          field: part.name,
          filename: part.filename,
          contentType: part.contentType,
          path: part.filePath,
          size: part.bytesWritten,
        });
      } else {
        fields[currentPart.name] = Buffer.concat(currentPart.chunks).toString('utf8');
      }
      currentPart = null;
    };

    req.on('data', (chunk) => {
      if (aborted) return;
      totalRead += chunk.length;
      if (totalRead > maxBytes) {
        req.destroy();
        return cleanupOnError(new ValidationError(`File upload vượt quá giới hạn ${Math.round(maxBytes / (1024 * 1024))} MB.`));
      }
      buffer = Buffer.concat([buffer, chunk]);

      while (!aborted) {
        if (state === 'preamble') {
          const idx = buffer.indexOf(boundaryBuf);
          if (idx < 0) {
            if (buffer.length > boundaryBuf.length) buffer = buffer.subarray(buffer.length - boundaryBuf.length);
            break;
          }
          const after = idx + boundaryBuf.length;
          if (buffer.length < after + 2) break;
          if (buffer[after] === 0x2d && buffer[after + 1] === 0x2d) {
            state = 'done';
            buffer = Buffer.alloc(0);
            break;
          }
          buffer = buffer.subarray(after + 2);
          state = 'headers';
        }

        if (state === 'headers') {
          const hdrEnd = buffer.indexOf(crlf);
          if (hdrEnd < 0) break;
          const hdrStr = buffer.subarray(0, hdrEnd).toString('utf8');
          buffer = buffer.subarray(hdrEnd + 4);
          const nameMatch = hdrStr.match(/content-disposition:[^\r\n]*?\bname="([^"]+)"/i);
          const fileMatch = hdrStr.match(/content-disposition:[^\r\n]*?\bfilename="([^"]*)"/i);
          const typeMatch = hdrStr.match(/content-type:\s*([^\r\n]+)/i);
          const fieldName = nameMatch?.[1] || 'file';
          const origFilename = fileMatch?.[1] || '';
          const partType = typeMatch?.[1]?.trim() || 'application/octet-stream';

          if (origFilename) {
            const safe = `${crypto.randomUUID().slice(0, 8)}_${safeFileName(origFilename)}`;
            const filePath = path.join(destDir, safe);
            currentPart = {
              name: fieldName,
              filename: origFilename,
              contentType: partType,
              filePath,
              stream: fs.createWriteStream(filePath),
              bytesWritten: 0,
            };
          } else {
            currentPart = { name: fieldName, chunks: [], bytesWritten: 0 };
          }
          state = 'body';
        }

        if (state === 'body') {
          const searchBuf = Buffer.from(`\r\n--${boundaryStr}`);
          const idx = buffer.indexOf(searchBuf);
          if (idx >= 0) {
            const afterBoundary = idx + searchBuf.length;
            if (buffer.length < afterBoundary + 2) break;
            const partEnd = buffer.subarray(0, idx);
            if (currentPart.stream) {
              currentPart.stream.write(partEnd);
              currentPart.bytesWritten += partEnd.length;
            } else {
              currentPart.chunks.push(partEnd);
            }
            closeCurrentPart();
            if (buffer[afterBoundary] === 0x2d && buffer[afterBoundary + 1] === 0x2d) {
              state = 'done';
              buffer = Buffer.alloc(0);
              break;
            }
            buffer = buffer.subarray(afterBoundary + 2);
            state = 'headers';
          } else {
            const safeKeep = searchBuf.length;
            if (buffer.length > safeKeep) {
              const writable = buffer.subarray(0, buffer.length - safeKeep);
              if (currentPart.stream) {
                currentPart.stream.write(writable);
                currentPart.bytesWritten += writable.length;
              } else {
                currentPart.chunks.push(writable);
              }
              buffer = buffer.subarray(buffer.length - safeKeep);
            }
            break;
          }
        }

        if (state === 'done') break;
      }
    });

    req.on('end', () => {
      if (aborted) return;
      Promise.all(pendingFlushes).then(() => resolve({ fields, files })).catch(cleanupOnError);
    });

    req.on('error', cleanupOnError);
  });
}
