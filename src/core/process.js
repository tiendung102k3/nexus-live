import { spawn } from 'node:child_process';
import { CancelledError } from './errors.js';

export function spawnSafe(command, args = [], {
  cwd = undefined,
  env = undefined,
  timeoutMs = 120000,
  signal = undefined,
  onStdoutLine = null,
  onStderrLine = null,
  maxOutputBytes = 4 * 1024 * 1024,
} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new CancelledError());
    }
    const child = spawn(command, args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(result);
    };

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch { /* ignore */ }
      setTimeout(() => {
        try {
          if (!child.killed) child.kill('SIGKILL');
        } catch { /* ignore */ }
      }, 1500).unref();
    };

    const onAbort = () => {
      killChild();
      finish(new CancelledError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const timer = timeoutMs > 0
      ? setTimeout(() => {
        timedOut = true;
        killChild();
      }, timeoutMs)
      : null;
    if (timer?.unref) timer.unref();

    let outTail = '';
    let errTail = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (stdout.length < maxOutputBytes) {
        stdout += text.slice(0, maxOutputBytes - stdout.length);
      }
      if (onStdoutLine) {
        outTail += text;
        const lines = outTail.split(/\r?\n/);
        outTail = lines.pop() || '';
        for (const line of lines) {
          if (line) onStdoutLine(line);
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (stderr.length < maxOutputBytes) {
        stderr += text.slice(0, maxOutputBytes - stderr.length);
      }
      if (onStderrLine) {
        errTail += text;
        const lines = errTail.split(/\r?\n/);
        errTail = lines.pop() || '';
        for (const line of lines) {
          if (line) onStderrLine(line);
        }
      }
    });

    child.on('error', (err) => {
      finish(new Error(`Không thể chạy lệnh '${command}': ${err.message}`));
    });

    child.on('close', (code, sig) => {
      if (onStdoutLine && outTail) onStdoutLine(outTail);
      if (onStderrLine && errTail) onStderrLine(errTail);
      if (signal?.aborted) return finish(new CancelledError());
      if (timedOut) {
        return finish(new Error(`Lệnh '${command}' quá thời gian (${Math.round(timeoutMs / 1000)}s).`));
      }
      if (code === 0) {
        return finish(null, { code, stdout, stderr });
      }
      const errDetail = stderr.trim().split('\n').slice(-6).join('\n');
      return finish(new Error(`Lệnh '${command}' lỗi (exit ${code ?? sig}): ${errDetail || stdout.trim().slice(-300)}`));
    });
  });
}

export async function probeCommand(command, args = ['--version'], timeoutMs = 6000) {
  try {
    const res = await spawnSafe(command, args, { timeoutMs });
    const firstLine = (res.stdout || res.stderr || '').split(/\r?\n/).find(Boolean) || '';
    return { available: true, version: firstLine.trim() };
  } catch (err) {
    return { available: false, error: err.message };
  }
}
