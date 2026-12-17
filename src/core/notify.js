import { spawn } from 'node:child_process';
import { detectOsKind } from './platform.js';

function spawnDetached(cmd, args) {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { stdio: 'ignore', detached: true, shell: false });
      child.unref();
      child.on('error', () => resolve(false));
      child.on('exit', (code) => resolve(code === 0));
    } catch {
      resolve(false);
    }
  });
}

function commandExists(cmd) {
  return new Promise((resolve) => {
    const checker = process.platform === 'win32' ? 'where' : 'sh';
    const args = process.platform === 'win32' ? [cmd] : ['-c', `command -v ${cmd} >/dev/null 2>&1`];
    const child = spawn(checker, args, { stdio: 'ignore' });
    child.on('exit', (code) => resolve(code === 0));
    child.on('error', () => resolve(false));
  });
}

/**
 * Best-effort cross-OS desktop/mobile notification:
 * - Android/Termux: `termux-notification` or `agy-notify`
 * - macOS: `osascript`
 * - Linux: `notify-send`
 * - Windows: PowerShell BalloonTip/Toast
 */
export async function notifyAndroid({ title = 'Nexus Live', content = '', id = 'nexus-live' } = {}) {
  if (
    process.env.NEXUS_DISABLE_TERMUX_NOTIFY === '1' ||
    process.env.NEXUS_DISABLE_NOTIFY === '1' ||
    !content
  ) {
    return false;
  }

  const osKind = detectOsKind();
  const safeTitle = String(title).replace(/[\r\n]+/g, ' ').slice(0, 100);
  const safeBody = String(content).replace(/[\r\n]+/g, ' ').slice(0, 300);

  if (osKind === 'android') {
    if (await commandExists('termux-notification')) {
      return spawnDetached('termux-notification', [
        '--id', String(id).slice(0, 64),
        '--title', safeTitle,
        '--content', safeBody,
      ]);
    }
    if (await commandExists('agy-notify')) {
      return spawnDetached('agy-notify', ['post', '-t', safeTitle, '-m', safeBody]);
    }
    return false;
  }

  if (osKind === 'macos') {
    const esc = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return spawnDetached('osascript', [
      '-e', `display notification "${esc(safeBody)}" with title "${esc(safeTitle)}"`,
    ]);
  }

  if (osKind === 'linux') {
    if (await commandExists('notify-send')) {
      return spawnDetached('notify-send', [safeTitle, safeBody]);
    }
    return false;
  }

  if (osKind === 'windows') {
    const psEsc = (s) => s.replace(/'/g, "''");
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms;',
      '$n = New-Object System.Windows.Forms.NotifyIcon;',
      '$n.Icon = [System.Drawing.SystemIcons]::Information;',
      '$n.Visible = $true;',
      `$n.ShowBalloonTip(4000, '${psEsc(safeTitle)}', '${psEsc(safeBody)}', [System.Windows.Forms.ToolTipIcon]::Info);`,
      'Start-Sleep -Seconds 4; $n.Dispose()',
    ].join(' ');
    return spawnDetached('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', script]);
  }

  return false;
}
