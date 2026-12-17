import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../core/errors.js';
import { redactSensitive } from '../core/logger.js';
import { notifyAndroid } from '../core/notify.js';
import { getPlatformInfo } from '../core/platform.js';
import { spawnSafe } from '../core/process.js';
import { buildRtmpTarget, maskStreamKey } from './rtmp.js';
import { assertPublicDns, formatDuration, probeLocalMedia, probeUrlMedia } from './probe.js';
import { buildFfmpegArgs, classifyFfmpegLogLine, parseProgressLine } from './ffmpeg_builder.js';

export class StreamManager {
  constructor({ cfg, store, eventBus, logger }) {
    this.cfg = cfg;
    this.store = store;
    this.eventBus = eventBus;
    this.logger = logger;
    this.sessions = new Map(); // streamId -> session
    this.schedulerTimer = null;
  }

  startScheduler() {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      const now = Date.now();
      for (const stream of this.store.listStreams()) {
        if (stream.status === 'scheduled' && stream.scheduledAt) {
          const ts = Date.parse(stream.scheduledAt);
          if (Number.isFinite(ts) && now >= ts && !this.sessions.has(stream.id)) {
            this.startStream(stream.id).catch((err) => {
              this.logger?.error(`Không thể tự chạy luồng hẹn giờ '${stream.name}': ${err.message}`);
            });
          }
        }
      }
    }, 10000);
    if (this.schedulerTimer.unref) this.schedulerTimer.unref();
  }

  stopScheduler() {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  getActiveSnapshots() {
    const out = [];
    for (const s of this.sessions.values()) {
      out.push(this._publicSessionView(s));
    }
    return out;
  }

  getActiveSession(streamId) {
    const s = this.sessions.get(streamId);
    return s ? this._publicSessionView(s) : null;
  }

  _publicSessionView(s) {
    return {
      streamId: s.streamId,
      runId: s.runId,
      streamName: s.stream.name,
      platform: s.stream.platform,
      sourceType: s.stream.sourceType,
      sourceLabel: s.sourceLabel,
      rtmpMasked: s.rtmpMasked,
      status: s.status,
      startedAt: s.startedAt,
      loopIndex: s.loopIndex,
      loopTarget: s.loopTarget,
      reconnects: s.reconnects,
      telemetry: { ...s.telemetry },
      lastMessage: s.lastMessage,
    };
  }

  _emitState(session) {
    const view = this._publicSessionView(session);
    this.eventBus?.publish('stream:state', view);
  }

  _emitTelemetry(session) {
    const now = Date.now();
    if (now - session.lastTelemetryEmit < 450) return;
    session.lastTelemetryEmit = now;
    this.eventBus?.publish('stream:telemetry', {
      streamId: session.streamId,
      runId: session.runId,
      status: session.status,
      loopIndex: session.loopIndex,
      loopTarget: session.loopTarget,
      reconnects: session.reconnects,
      telemetry: { ...session.telemetry },
    });
  }

  _logRun(session, level, rawMsg) {
    const msg = redactSensitive(rawMsg);
    this.store.appendRunLog(session.runId, level, msg);
    this.eventBus?.publish('stream:log', {
      streamId: session.streamId,
      runId: session.runId,
      ts: new Date().toISOString(),
      level,
      message: msg,
    });
  }

  _resolveStreamConfig(streamInput) {
    let resolved = { ...streamInput };
    if (resolved.channelId) {
      const ch = this.store.getChannel(resolved.channelId);
      if (ch) {
        resolved.platform = resolved.platform || ch.platform;
        resolved.rtmpUrl = resolved.rtmpUrl || ch.rtmpUrl;
        resolved.streamKey = resolved.streamKey || ch.streamKey;
      }
    }
    return resolved;
  }

  async startStream(streamIdOrConfig) {
    const stream = typeof streamIdOrConfig === 'string'
      ? this.store.getStream(streamIdOrConfig)
      : this.store.saveStream(streamIdOrConfig);

    if (!stream) {
      throw new ValidationError('Không tìm thấy cấu hình luồng livestream.');
    }
    if (this.sessions.has(stream.id)) {
      throw new ValidationError(`Luồng '${stream.name}' đang chạy.`);
    }
    const maxConc = Math.max(1, Number(this.cfg.maxConcurrentStreams || 3));
    if (this.sessions.size >= maxConc) {
      throw new ValidationError(`Đang đạt giới hạn ${maxConc} luồng chạy song song.`);
    }

    const effective = this._resolveStreamConfig(stream);
    const rtmpTarget = buildRtmpTarget({
      platform: effective.platform || 'other',
      rtmpUrl: effective.rtmpUrl || '',
      streamKey: effective.streamKey || '',
    });

    const sourceType = effective.sourceType || 'file';
    let sourceLabel = effective.sourceValue || '';
    if (sourceType === 'playlist') {
      const items = Array.isArray(effective.playlistItems) ? effective.playlistItems.filter(Boolean) : [];
      if (!items.length) throw new ValidationError('Danh sách phát (playlist) đang trống.');
      for (const p of items) {
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
          throw new ValidationError(`Không tìm thấy file trong playlist: ${p}`);
        }
      }
      sourceLabel = `Playlist (${items.length} video)`;
    } else if (sourceType === 'url') {
      await assertPublicDns(effective.sourceValue);
      sourceLabel = effective.sourceValue;
    } else if (sourceType === 'device') {
      const info = getPlatformInfo();
      if (!effective.deviceFormat) effective.deviceFormat = info.defaultCaptureFormat || '';
      if (!effective.sourceValue) throw new ValidationError('Thiếu tên/ID thiết bị camera hoặc màn hình.');
      sourceLabel = `Capture (${effective.deviceFormat || 'device'}): ${effective.sourceValue}`;
    } else {
      const resolvedPath = path.resolve(String(effective.sourceValue || '').trim());
      if (!effective.sourceValue || !fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
        throw new ValidationError(`Không tìm thấy file video: ${effective.sourceValue || '(trống)'}`);
      }
      effective.sourceValue = resolvedPath;
      sourceLabel = path.basename(resolvedPath);
    }

    const runId = crypto.randomUUID();
    const repeatMode = effective.repeatMode || 'once';
    const repeatCount = repeatMode === 'infinite'
      ? Infinity
      : (repeatMode === 'count' ? Math.max(1, Number(effective.repeatCount || 1)) : 1);

    const rtmpMasked = `${rtmpTarget.replace(/\/[^/]+$/, '/')}${maskStreamKey(effective.streamKey)}`;
    const session = {
      streamId: stream.id,
      runId,
      stream: effective,
      rtmpTarget,
      rtmpMasked,
      sourceLabel,
      status: 'connecting',
      startedAt: new Date().toISOString(),
      stopRequested: false,
      ffmpegChild: null,
      ytdlpChild: null,
      tempFiles: [],
      loopIndex: 1,
      loopTarget: Number.isFinite(repeatCount) ? repeatCount : '∞',
      reconnects: 0,
      lastTelemetryEmit: 0,
      lastMessage: 'Đang khởi tạo luồng...',
      telemetry: {
        frame: 0,
        fps: 0,
        time: '00:00:00',
        elapsedSec: 0,
        durationSec: Number(effective.durationSec || 0),
        durationFormatted: formatDuration(effective.durationSec || 0),
        progressPct: 0,
        sizeBytes: 0,
        bitrate: '0kbits/s',
        speed: '0x',
      },
    };

    this.sessions.set(stream.id, session);
    this.store.saveStream({ ...stream, status: 'connecting', lastError: null });
    this.store.saveRun({
      id: runId,
      streamId: stream.id,
      streamName: stream.name,
      platform: effective.platform || 'other',
      sourceSummary: sourceLabel,
      status: 'connecting',
      startedAt: session.startedAt,
      loopsDone: 0,
      reconnects: 0,
    });
    this._logRun(session, 'info', `Khởi tạo livestream "${stream.name}" -> ${rtmpMasked}`);
    this._emitState(session);

    // Run supervisor asynchronously in background
    this._runSupervisor(session, repeatCount).catch((err) => {
      this.logger?.error(`Lỗi supervisor luồng ${stream.id}: ${err.message}`);
    });

    return this._publicSessionView(session);
  }

  async stopStream(streamId) {
    const session = this.sessions.get(streamId);
    if (!session) {
      const existing = this.store.getStream(streamId);
      if (existing && ['connecting', 'live', 'reconnecting', 'stopping'].includes(existing.status)) {
        this.store.saveStream({ ...existing, status: 'stopped' });
      }
      return { ok: true, wasActive: false };
    }

    session.stopRequested = true;
    session.status = 'stopping';
    session.lastMessage = 'Đang dừng livestream...';
    this._logRun(session, 'warn', 'Người dùng yêu cầu dừng livestream.');
    this._emitState(session);
    this._killChildren(session);
    return { ok: true, wasActive: true, streamId };
  }

  async restartStream(streamId) {
    await this.stopStream(streamId);
    const deadline = Date.now() + 4000;
    while (this.sessions.has(streamId) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return this.startStream(streamId);
  }

  async stopAll() {
    const ids = [...this.sessions.keys()];
    await Promise.all(ids.map((id) => this.stopStream(id)));
    const deadline = Date.now() + 4000;
    while (this.sessions.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return { stopped: ids.length };
  }

  _killChildren(session) {
    for (const child of [session.ytdlpChild, session.ffmpegChild]) {
      if (!child) continue;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => {
        try {
          if (!child.killed) child.kill('SIGKILL');
        } catch { /* ignore */ }
      }, 1500).unref();
    }
  }

  _cleanupTempFiles(session) {
    for (const f of session.tempFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch { /* ignore */ }
    }
    session.tempFiles = [];
  }

  async _runSupervisor(session, repeatCount) {
    const s = session.stream;
    const defaults = this.cfg.streamDefaults || {};
    const autoReconnect = s.autoReconnect ?? defaults.autoReconnect ?? true;
    const reconnectDelaySec = Math.max(2, Number(s.reconnectDelaySec ?? defaults.reconnectDelaySec ?? 5));
    const maxReconnects = Math.max(0, Number(s.maxReconnects ?? defaults.maxReconnects ?? 10));

    let finalStatus = 'completed';
    let finalError = null;

    try {
      // Probe duration & metadata upfront if missing
      if (s.sourceType === 'url') {
        try {
          const info = await probeUrlMedia(s.sourceValue, { ytDlpCommand: this.cfg.ytDlpCommand });
          if (info.durationSec > 0) {
            session.telemetry.durationSec = info.durationSec;
            session.telemetry.durationFormatted = info.durationFormatted;
          }
          if (!s.title && info.title) {
            s.title = info.title;
          }
          this._logRun(session, 'info', `Đã phân tích URL: "${info.title}" (${info.durationFormatted})`);
        } catch (err) {
          this._logRun(session, 'warn', `Bỏ qua probe URL trước khi live: ${err.message}`);
        }
      } else if (s.sourceType !== 'playlist' && s.sourceType !== 'device') {
        try {
          const info = await probeLocalMedia(s.sourceValue, {
            ffprobeCommand: this.cfg.ffprobeCommand,
            ffmpegCommand: this.cfg.ffmpegCommand,
          });
          if (info.durationSec > 0) {
            session.telemetry.durationSec = info.durationSec;
            session.telemetry.durationFormatted = info.durationFormatted;
          }
          if (!s.title && info.title) {
            s.title = info.title;
          }
        } catch { /* ignore */ }
      }

      if (session.stopRequested) {
        finalStatus = 'stopped';
        return;
      }

      if ((s.encodeMode === 'transcode' || s.sourceType === 'device') && s.videoCodec === 'auto') {
        s.videoCodec = await this._pickBestVideoCodec();
      }

      if (s.sourceType === 'url') {
        // URL loop: run iteration by iteration (yt-dlp pipe or direct_url)
        let iter = 1;
        while (!session.stopRequested && iter <= repeatCount) {
          session.loopIndex = iter;
          session.status = 'connecting';
          this._emitState(session);

          const urlMode = s.urlMode || defaults.urlMode || 'pipe';
          const result = await this._runSingleUrlAttempt(session, urlMode);

          if (session.stopRequested) {
            finalStatus = 'stopped';
            break;
          }
          if (result.ok) {
            session.reconnects = 0;
            iter += 1;
            if (iter <= repeatCount) {
              this._logRun(session, 'info', `Hoàn tất vòng ${iter - 1}, chuẩn bị lặp vòng ${iter}...`);
              await this._cancellableSleep(session, 2000);
            }
          } else if (autoReconnect && session.reconnects < maxReconnects) {
            session.reconnects += 1;
            session.status = 'reconnecting';
            session.lastMessage = `Mất kết nối RTMP. Thử lại lần ${session.reconnects}/${maxReconnects} sau ${reconnectDelaySec}s...`;
            this._logRun(session, 'warn', session.lastMessage);
            this._emitState(session);
            await this._cancellableSleep(session, reconnectDelaySec * 1000);
          } else {
            finalStatus = 'error';
            finalError = result.error || 'Livestream kết thúc với lỗi.';
            break;
          }
        }
      } else {
        // Local file, concat playlist, or capture device
        let inputMode = s.sourceType === 'device' ? 'device' : 'file';
        let inputPath = s.sourceValue;

        if (s.sourceType === 'playlist') {
          inputMode = 'concat';
          const concatFile = path.join(this.cfg.tempDir, `playlist_${session.runId}.txt`);
          const lines = s.playlistItems.map((p) => {
            const norm = String(p).replace(/\\/g, '/').replace(/'/g, "'\\''");
            return `file '${norm}'`;
          });
          fs.writeFileSync(concatFile, lines.join('\n') + '\n', 'utf8');
          session.tempFiles.push(concatFile);
          inputPath = concatFile;
        }

        while (!session.stopRequested) {
          const result = await this._runSingleFfmpegAttempt(session, { inputMode, inputPath });
          if (session.stopRequested) {
            finalStatus = 'stopped';
            break;
          }
          if (result.ok) {
            finalStatus = 'completed';
            break;
          }
          if (autoReconnect && session.reconnects < maxReconnects) {
            session.reconnects += 1;
            session.status = 'reconnecting';
            session.lastMessage = `Mất kết nối (${result.error}). Tự kết nối lại (${session.reconnects}/${maxReconnects}) sau ${reconnectDelaySec}s...`;
            this._logRun(session, 'warn', session.lastMessage);
            this._emitState(session);
            await this._cancellableSleep(session, reconnectDelaySec * 1000);
          } else {
            finalStatus = 'error';
            finalError = result.error || 'FFmpeg thoát với lỗi.';
            break;
          }
        }
      }
    } finally {
      this._killChildren(session);
      this._cleanupTempFiles(session);
      session.status = finalStatus;
      session.lastMessage = finalError || (finalStatus === 'stopped' ? 'Đã dừng livestream.' : 'Livestream hoàn tất.');

      const endedAt = new Date().toISOString();
      this.sessions.delete(session.streamId);
      const latestStream = this.store.getStream(session.streamId);
      if (latestStream) {
        this.store.saveStream({
          ...latestStream,
          status: finalStatus === 'completed' ? 'idle' : finalStatus,
          lastError: finalError,
        });
      }
      this.store.saveRun({
        id: session.runId,
        streamId: session.streamId,
        streamName: session.stream.name,
        platform: session.stream.platform || 'other',
        sourceSummary: session.sourceLabel,
        status: finalStatus,
        startedAt: session.startedAt,
        endedAt,
        durationSec: session.telemetry.elapsedSec,
        lastFrame: session.telemetry.frame,
        lastFps: session.telemetry.fps,
        lastBitrate: session.telemetry.bitrate,
        lastSizeBytes: session.telemetry.sizeBytes,
        loopsDone: session.loopIndex,
        reconnects: session.reconnects,
        error: finalError,
      });

      this._logRun(session, finalError ? 'error' : 'info', session.lastMessage);
      this._emitState(session);

      notifyAndroid({
        title: `Nexus Live — ${session.stream.name}`,
        content: session.lastMessage,
        id: `nexus-live-${session.streamId.slice(0, 8)}`,
      });
    }
  }

  async _cancellableSleep(session, ms) {
    const end = Date.now() + ms;
    while (!session.stopRequested && Date.now() < end) {
      await new Promise((r) => setTimeout(r, Math.min(250, end - Date.now())));
    }
  }

  async _runSingleUrlAttempt(session, urlMode) {
    const s = session.stream;
    if (urlMode === 'direct') {
      try {
        const info = await probeUrlMedia(s.sourceValue, { ytDlpCommand: this.cfg.ytDlpCommand, includeDirectUrl: true });
        if (info.directUrl) {
          return this._runSingleFfmpegAttempt(session, { inputMode: 'direct_url', inputPath: info.directUrl });
        }
      } catch (err) {
        this._logRun(session, 'warn', `Direct URL fallback sang pipe: ${err.message}`);
      }
    }

    // Pipe mode: yt-dlp -f b <url> -o - | ffmpeg ... -i pipe:0 ...
    return this._runPipedYtdlpFfmpeg(session);
  }

  async _pickBestVideoCodec() {
    if (this._cachedAutoCodec) return this._cachedAutoCodec;
    try {
      const res = await spawnSafe(this.cfg.ffmpegCommand, ['-hide_banner', '-encoders'], { timeoutMs: 5000 });
      const out = res.stdout || '';
      const order = ['h264_nvenc', 'h264_videotoolbox', 'h264_qsv', 'h264_amf', 'h264_mediacodec'];
      const found = order.find((c) => new RegExp(`\\b${c}\\b`).test(out));
      this._cachedAutoCodec = found || 'libx264';
    } catch {
      this._cachedAutoCodec = 'libx264';
    }
    return this._cachedAutoCodec;
  }

  _buildFfmpegArgsForSession(session, { inputMode, inputPath }) {
    const s = session.stream;
    const d = this.cfg.streamDefaults || {};
    return buildFfmpegArgs({
      inputMode,
      inputPath,
      deviceFormat: s.deviceFormat || '',
      rtmpTarget: session.rtmpTarget,
      repeatMode: s.repeatMode || 'once',
      repeatCount: s.repeatCount || 1,
      encodeMode: s.encodeMode || d.encodeMode || 'copy',
      videoCodec: (s.videoCodec && s.videoCodec !== 'auto') ? s.videoCodec : (d.videoCodec || 'libx264'),
      videoPreset: s.videoPreset || d.videoPreset || 'veryfast',
      videoBitrate: s.videoBitrate || d.videoBitrate || '2500k',
      maxrate: s.maxrate || d.maxrate || '2800k',
      bufsize: s.bufsize || d.bufsize || '5000k',
      audioBitrate: s.audioBitrate || d.audioBitrate || '128k',
      fps: s.fps || d.fps || 30,
      resolution: s.resolution || d.resolution || 'original',
      title: s.title || s.name || '',
      maxDurationSec: s.maxDurationSec || 0,
      overlayText: s.overlayText || '',
    });
  }

  _attachFfmpegReaders(session, ff, state) {
    let outBuf = '';
    let errBuf = '';

    const handleProgressLine = (line) => {
      const patch = parseProgressLine(line, session.telemetry);
      if (!patch) return;
      Object.assign(session.telemetry, patch);
      if (session.telemetry.durationSec > 0 && session.telemetry.elapsedSec >= 0) {
        const pct = Math.min(100, Math.round((session.telemetry.elapsedSec / session.telemetry.durationSec) * 100));
        session.telemetry.progressPct = pct;
      }
      if (session.status !== 'live' && (patch.frame > 0 || patch.elapsedSec > 0)) {
        session.status = 'live';
        session.lastMessage = 'Đang phát livestream';
        this.store.saveStream({ ...this.store.getStream(session.streamId), status: 'live' });
        this._emitState(session);
      }
      this._emitTelemetry(session);
    };

    ff.stdout.on('data', (chunk) => {
      outBuf += chunk.toString('utf8');
      const lines = outBuf.split(/\r?\n/);
      outBuf = lines.pop() || '';
      for (const line of lines) handleProgressLine(line);
    });

    ff.stderr.on('data', (chunk) => {
      errBuf += chunk.toString('utf8');
      const lines = errBuf.split(/\r?\n/);
      errBuf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const classified = classifyFfmpegLogLine(trimmed);
        if (classified) {
          session.lastMessage = classified.message;
          this._logRun(session, classified.level, classified.message);
          if (classified.event === 'connected' && session.status === 'connecting') {
            session.status = 'live';
            this.store.saveStream({ ...this.store.getStream(session.streamId), status: 'live' });
            this._emitState(session);
          } else if (classified.event === 'fatal') {
            state.fatalMessage = classified.message;
          }
        } else if (/error|failed|invalid|unable/i.test(trimmed)) {
          state.lastStderrError = redactSensitive(trimmed);
          this._logRun(session, 'warn', trimmed);
        }
        handleProgressLine(trimmed);
      }
    });
  }

  _runSingleFfmpegAttempt(session, { inputMode, inputPath }) {
    return new Promise((resolve) => {
      const args = this._buildFfmpegArgsForSession(session, { inputMode, inputPath });
      this._logRun(session, 'debug', `FFmpeg: ${this.cfg.ffmpegCommand} ${args.join(' ')}`);

      const ff = spawn(this.cfg.ffmpegCommand, args, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      session.ffmpegChild = ff;
      const state = { fatalMessage: null, lastStderrError: null };
      this._attachFfmpegReaders(session, ff, state);

      ff.on('error', (err) => {
        session.ffmpegChild = null;
        resolve({ ok: false, error: `Không thể chạy ffmpeg: ${err.message}` });
      });

      ff.on('close', (code, sig) => {
        session.ffmpegChild = null;
        if (session.stopRequested) return resolve({ ok: true });
        if (code === 0 && !state.fatalMessage) return resolve({ ok: true });
        return resolve({
          ok: false,
          error: state.fatalMessage || state.lastStderrError || `FFmpeg thoát (code ${code ?? sig})`,
        });
      });
    });
  }

  _runPipedYtdlpFfmpeg(session) {
    return new Promise((resolve) => {
      const s = session.stream;
      const ytArgs = ['-f', 'b', '--no-warnings', '--no-playlist', s.sourceValue, '-o', '-'];
      const ffArgs = this._buildFfmpegArgsForSession(session, { inputMode: 'pipe', inputPath: 'pipe:0' });
      this._logRun(session, 'debug', `Pipeline: yt-dlp -> ffmpeg (${session.rtmpMasked})`);

      const yt = spawn(this.cfg.ytDlpCommand, ytArgs, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const ff = spawn(this.cfg.ffmpegCommand, ffArgs, {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      session.ytdlpChild = yt;
      session.ffmpegChild = ff;

      const state = { fatalMessage: null, lastStderrError: null, ytError: null };
      this._attachFfmpegReaders(session, ff, state);

      yt.stdout.pipe(ff.stdin);
      ff.stdin.on('error', () => { /* broken pipe when ffmpeg stops */ });

      let ytErrBuf = '';
      yt.stderr.on('data', (chunk) => {
        ytErrBuf += chunk.toString('utf8');
        const lines = ytErrBuf.split(/\r?\n/);
        ytErrBuf = lines.pop() || '';
        for (const line of lines) {
          const t = line.trim();
          if (t && /error/i.test(t)) {
            state.ytError = redactSensitive(t);
            this._logRun(session, 'warn', `yt-dlp: ${t}`);
          }
        }
      });

      yt.on('error', (err) => {
        state.ytError = `Không thể chạy yt-dlp: ${err.message}`;
        try { ff.kill('SIGTERM'); } catch { /* ignore */ }
      });

      ff.on('error', (err) => {
        state.fatalMessage = `Không thể chạy ffmpeg: ${err.message}`;
        try { yt.kill('SIGTERM'); } catch { /* ignore */ }
      });

      ff.on('close', (code, sig) => {
        session.ffmpegChild = null;
        if (session.ytdlpChild) {
          try { session.ytdlpChild.kill('SIGTERM'); } catch { /* ignore */ }
          session.ytdlpChild = null;
        }
        if (session.stopRequested) return resolve({ ok: true });
        if (code === 0 && !state.fatalMessage) return resolve({ ok: true });
        return resolve({
          ok: false,
          error: state.fatalMessage || state.ytError || state.lastStderrError || `Pipeline thoát (code ${code ?? sig})`,
        });
      });
    });
  }
}
