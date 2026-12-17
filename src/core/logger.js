import fs from 'node:fs';
import path from 'node:path';

const SENSITIVE_PARAM_RE = /([?&](?:key|api_key|token|auth|cookie|sig|signature|pass|secret|stream_key|streamKey)=)[^&\s]+/gi;
const BEARER_RE = /(Bearer\s+)[A-Za-z0-9._-]+/gi;
const COOKIE_LINE_RE = /(Cookie:\s*)[^\r\n]+/gi;
const RTMP_KEY_RE = /(rtmps?:\/\/[^\s"'`]+\/)([^\s"'`/]{4,})/gi;

export function redactSensitive(text) {
  return String(text ?? '')
    .replace(SENSITIVE_PARAM_RE, '$1[REDACTED]')
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(COOKIE_LINE_RE, '$1[REDACTED]')
    .replace(RTMP_KEY_RE, (full, prefix, tail) => {
      // Keep common path segments like live2/ or rtmp/ or game/ or app/
      if (/^(?:live2|rtmp|game|app|live|publish)$/i.test(tail)) return full;
      return `${prefix}[STREAM_KEY]`;
    });
}

export class Logger {
  constructor({ logFile = null, maxMemory = 400, eventBus = null } = {}) {
    this.logFile = logFile;
    this.maxMemory = maxMemory;
    this.eventBus = eventBus;
    this.entries = [];
    if (this.logFile) {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
    }
  }

  log(level, message, meta = null) {
    const entry = {
      ts: new Date().toISOString(),
      level: String(level || 'info').toLowerCase(),
      message: redactSensitive(message),
      meta: meta ? JSON.parse(redactSensitive(JSON.stringify(meta))) : null,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxMemory) {
      this.entries.splice(0, this.entries.length - this.maxMemory);
    }
    if (this.logFile) {
      try {
        fs.appendFileSync(this.logFile, JSON.stringify(entry) + '\n', { mode: 0o600 });
      } catch {
        // Ignore append failures on constrained storage
      }
    }
    if (this.eventBus) {
      this.eventBus.publish('system:log', entry);
    }
    return entry;
  }

  info(msg, meta) { return this.log('info', msg, meta); }
  warn(msg, meta) { return this.log('warn', msg, meta); }
  error(msg, meta) { return this.log('error', msg, meta); }
  debug(msg, meta) { return this.log('debug', msg, meta); }

  recent(limit = 120) {
    return this.entries.slice(-Math.max(1, limit));
  }
}
