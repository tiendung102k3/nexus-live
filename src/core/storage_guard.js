import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageLimitError } from './errors.js';

export function getDiskStats(targetDir) {
  try {
    const dir = fs.existsSync(targetDir) ? targetDir : path.dirname(targetDir);
    const st = fs.statfsSync(dir);
    const bsize = Number(st.bsize || 4096);
    const freeBytes = Number(st.bavail ?? st.bfree ?? 0) * bsize;
    const totalBytes = Number(st.blocks ?? 0) * bsize;
    return {
      ok: true,
      path: targetDir,
      freeBytes,
      totalBytes,
      freeMb: Math.round(freeBytes / (1024 * 1024)),
      totalMb: Math.round(totalBytes / (1024 * 1024)),
    };
  } catch (err) {
    return { ok: false, path: targetDir, error: err.message, freeMb: null, totalMb: null };
  }
}

export function assertEnoughStorage(targetDir, { minFreeMb = 200, estimatedNeedBytes = 0 } = {}) {
  const stats = getDiskStats(targetDir);
  if (!stats.ok || stats.freeBytes == null) return stats;
  const minBytes = Math.max(50, minFreeMb) * 1024 * 1024;
  const required = Math.max(minBytes, Number(estimatedNeedBytes || 0) + minBytes);
  if (stats.freeBytes < required) {
    const needMb = Math.ceil(required / (1024 * 1024));
    throw new StorageLimitError(
      `Dung lượng trống không đủ tại ${targetDir}: còn ${stats.freeMb} MB, cần tối thiểu ~${needMb} MB.`,
      { freeMb: stats.freeMb, requiredMb: needMb, path: targetDir }
    );
  }
  return stats;
}

export function getMemoryStats() {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  let availableBytes = freeBytes;
  try {
    const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
    const getKb = (key) => {
      const m = meminfo.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm'));
      return m ? Number(m[1]) * 1024 : null;
    };
    availableBytes = getKb('MemAvailable') ?? freeBytes;
  } catch {
    // Non-Linux fallback uses os.freemem()
  }
  return {
    totalMb: Math.round(totalBytes / (1024 * 1024)),
    freeMb: Math.round(freeBytes / (1024 * 1024)),
    availableMb: Math.round(availableBytes / (1024 * 1024)),
  };
}
