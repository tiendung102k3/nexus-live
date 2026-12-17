import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function loadNodeSqlite() {
  try {
    return process.getBuiltinModule?.('node:sqlite') || null;
  } catch {
    return null;
  }
}

function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export class Store {
  constructor(dbPath) {
    this.file = dbPath;
    this.db = null;
    this.mode = 'unavailable';
    this.error = null;
    this.fallbackFile = dbPath.replace(/\.db$/i, '') + '.fallback.json';
    this.fallbackState = null;

    const sqlite = loadNodeSqlite();
    if (sqlite?.DatabaseSync) {
      try {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
        this.db = new sqlite.DatabaseSync(dbPath);
        this.db.exec(`
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = NORMAL;
          CREATE TABLE IF NOT EXISTS channels (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            platform TEXT NOT NULL,
            data TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS streams (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'idle',
            data TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS stream_runs (
            id TEXT PRIMARY KEY,
            stream_id TEXT,
            status TEXT NOT NULL,
            data TEXT NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT
          );
          CREATE TABLE IF NOT EXISTS stream_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL,
            ts TEXT NOT NULL,
            level TEXT NOT NULL,
            message TEXT NOT NULL
          );
        `);
        this.mode = 'sqlite';
        return;
      } catch (err) {
        this.error = err.message;
        this.db = null;
      }
    } else {
      this.error = 'Runtime không có node:sqlite; dùng fallback JSON atomic.';
    }

    fs.mkdirSync(path.dirname(this.fallbackFile), { recursive: true });
    if (fs.existsSync(this.fallbackFile)) {
      this.fallbackState = safeJsonParse(fs.readFileSync(this.fallbackFile, 'utf8'), null);
    }
    if (!this.fallbackState) {
      this.fallbackState = { channels: {}, streams: {}, runs: {}, runLogs: [] };
      this._flushFallback();
    }
    this.mode = 'json-fallback';
  }

  _flushFallback() {
    if (!this.fallbackState) return;
    const tmp = `${this.fallbackFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.fallbackState, null, 2));
    fs.renameSync(tmp, this.fallbackFile);
  }

  health() {
    return {
      mode: this.mode,
      file: this.mode === 'sqlite' ? this.file : this.fallbackFile,
      error: this.error,
    };
  }

  close() {
    try {
      this.db?.close();
    } catch { /* ignore */ }
  }

  // ---- Channels (Saved RTMP destinations) ----
  listChannels() {
    if (this.db) {
      return this.db.prepare('SELECT id, name, platform, data, created_at, updated_at FROM channels ORDER BY updated_at DESC')
        .all()
        .map((r) => ({ ...safeJsonParse(r.data, {}), id: r.id, name: r.name, platform: r.platform, createdAt: r.created_at, updatedAt: r.updated_at }));
    }
    return Object.values(this.fallbackState.channels).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  getChannel(id) {
    if (!id) return null;
    if (this.db) {
      const r = this.db.prepare('SELECT id, name, platform, data, created_at, updated_at FROM channels WHERE id = ?').get(id);
      return r ? { ...safeJsonParse(r.data, {}), id: r.id, name: r.name, platform: r.platform, createdAt: r.created_at, updatedAt: r.updated_at } : null;
    }
    return this.fallbackState.channels[id] || null;
  }

  saveChannel(ch) {
    const now = new Date().toISOString();
    const id = ch.id || crypto.randomUUID();
    const existing = this.getChannel(id);
    const record = {
      ...(existing || {}),
      ...ch,
      id,
      name: String(ch.name || existing?.name || 'Kênh RTMP').trim(),
      platform: String(ch.platform || existing?.platform || 'custom').trim(),
      createdAt: existing?.createdAt || ch.createdAt || now,
      updatedAt: now,
    };
    if (this.db) {
      this.db.prepare(`
        INSERT INTO channels (id, name, platform, data, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, platform=excluded.platform, data=excluded.data, updated_at=excluded.updated_at
      `).run(record.id, record.name, record.platform, JSON.stringify(record), record.createdAt, record.updatedAt);
    } else {
      this.fallbackState.channels[id] = record;
      this._flushFallback();
    }
    return record;
  }

  deleteChannel(id) {
    if (this.db) {
      this.db.prepare('DELETE FROM channels WHERE id = ?').run(id);
    } else {
      delete this.fallbackState.channels[id];
      this._flushFallback();
    }
    return true;
  }

  // ---- Streams (Saved Stream Profiles / Configurations) ----
  listStreams() {
    if (this.db) {
      return this.db.prepare('SELECT id, name, status, data, created_at, updated_at FROM streams ORDER BY updated_at DESC')
        .all()
        .map((r) => ({ ...safeJsonParse(r.data, {}), id: r.id, name: r.name, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at }));
    }
    return Object.values(this.fallbackState.streams).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  getStream(id) {
    if (!id) return null;
    if (this.db) {
      const r = this.db.prepare('SELECT id, name, status, data, created_at, updated_at FROM streams WHERE id = ?').get(id);
      return r ? { ...safeJsonParse(r.data, {}), id: r.id, name: r.name, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at } : null;
    }
    return this.fallbackState.streams[id] || null;
  }

  saveStream(stream) {
    const now = new Date().toISOString();
    const id = stream.id || crypto.randomUUID();
    const existing = this.getStream(id);
    const record = {
      ...(existing || {}),
      ...stream,
      id,
      name: String(stream.name || existing?.name || 'Luồng Livestream').trim(),
      status: String(stream.status || existing?.status || 'idle'),
      createdAt: existing?.createdAt || stream.createdAt || now,
      updatedAt: now,
    };
    if (this.db) {
      this.db.prepare(`
        INSERT INTO streams (id, name, status, data, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, status=excluded.status, data=excluded.data, updated_at=excluded.updated_at
      `).run(record.id, record.name, record.status, JSON.stringify(record), record.createdAt, record.updatedAt);
    } else {
      this.fallbackState.streams[id] = record;
      this._flushFallback();
    }
    return record;
  }

  deleteStream(id) {
    if (this.db) {
      this.db.prepare('DELETE FROM streams WHERE id = ?').run(id);
    } else {
      delete this.fallbackState.streams[id];
      this._flushFallback();
    }
    return true;
  }

  resetActiveStatesOnStartup() {
    let count = 0;
    const streams = this.listStreams();
    for (const s of streams) {
      if (['connecting', 'live', 'reconnecting', 'stopping'].includes(s.status)) {
        this.saveStream({ ...s, status: 'interrupted', lastError: 'Server đã khởi động lại khi đang phát.' });
        count += 1;
      }
    }
    const runs = this.listRuns({ limit: 100 });
    for (const r of runs) {
      if (['connecting', 'live', 'reconnecting', 'stopping'].includes(r.status)) {
        this.saveRun({ ...r, status: 'interrupted', endedAt: r.endedAt || new Date().toISOString(), error: 'Server đã khởi động lại.' });
      }
    }
    return count;
  }

  // ---- Stream Runs (History) ----
  listRuns({ streamId = null, limit = 50 } = {}) {
    if (this.db) {
      const sql = streamId
        ? 'SELECT id, stream_id, status, data, started_at, ended_at FROM stream_runs WHERE stream_id = ? ORDER BY started_at DESC LIMIT ?'
        : 'SELECT id, stream_id, status, data, started_at, ended_at FROM stream_runs ORDER BY started_at DESC LIMIT ?';
      const rows = streamId ? this.db.prepare(sql).all(streamId, limit) : this.db.prepare(sql).all(limit);
      return rows.map((r) => ({ ...safeJsonParse(r.data, {}), id: r.id, streamId: r.stream_id, status: r.status, startedAt: r.started_at, endedAt: r.ended_at }));
    }
    let items = Object.values(this.fallbackState.runs);
    if (streamId) items = items.filter((r) => r.streamId === streamId);
    return items.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, limit);
  }

  getRun(id) {
    if (!id) return null;
    if (this.db) {
      const r = this.db.prepare('SELECT id, stream_id, status, data, started_at, ended_at FROM stream_runs WHERE id = ?').get(id);
      return r ? { ...safeJsonParse(r.data, {}), id: r.id, streamId: r.stream_id, status: r.status, startedAt: r.started_at, endedAt: r.ended_at } : null;
    }
    return this.fallbackState.runs[id] || null;
  }

  saveRun(run) {
    const now = new Date().toISOString();
    const id = run.id || crypto.randomUUID();
    const existing = this.getRun(id);
    const record = {
      ...(existing || {}),
      ...run,
      id,
      streamId: run.streamId ?? existing?.streamId ?? null,
      status: String(run.status || existing?.status || 'connecting'),
      startedAt: existing?.startedAt || run.startedAt || now,
      endedAt: run.endedAt !== undefined ? run.endedAt : (existing?.endedAt || null),
    };
    if (this.db) {
      this.db.prepare(`
        INSERT INTO stream_runs (id, stream_id, status, data, started_at, ended_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status, data=excluded.data, ended_at=excluded.ended_at
      `).run(record.id, record.streamId, record.status, JSON.stringify(record), record.startedAt, record.endedAt);
    } else {
      this.fallbackState.runs[id] = record;
      this._flushFallback();
    }
    return record;
  }

  appendRunLog(runId, level, message) {
    const ts = new Date().toISOString();
    if (this.db) {
      this.db.prepare('INSERT INTO stream_logs (run_id, ts, level, message) VALUES (?, ?, ?, ?)').run(runId, ts, level, message);
    } else {
      this.fallbackState.runLogs.push({ runId, ts, level, message });
      if (this.fallbackState.runLogs.length > 2000) {
        this.fallbackState.runLogs.splice(0, this.fallbackState.runLogs.length - 2000);
      }
      this._flushFallback();
    }
  }

  getRunLogs(runId, limit = 200) {
    if (this.db) {
      return this.db.prepare('SELECT ts, level, message FROM stream_logs WHERE run_id = ? ORDER BY id DESC LIMIT ?')
        .all(runId, limit)
        .reverse();
    }
    return this.fallbackState.runLogs.filter((l) => l.runId === runId).slice(-limit);
  }
}
