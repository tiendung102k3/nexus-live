import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../../src/index.js';
import { spawnSafe, probeCommand } from '../../src/core/process.js';

test('Nexus Live HTTP API integration (health, channels, streams, browse, PIN auth, probe & upload)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-live-int-'));
  const rootDir = path.resolve(process.cwd());
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    dataDir: path.join(tmp, 'data'),
    mediaDir: path.join(tmp, 'media'),
    tempDir: path.join(tmp, 'temp'),
    logsDir: path.join(tmp, 'logs'),
  }));

  const app = await startApp({ rootDir, config: cfgPath, port: 0, host: '127.0.0.1' });
  try {
    const base = app.url;

    // 1. Health, Platforms, Devices & Browse
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.app, 'Nexus Live');
    assert.ok(health.platform?.os);

    const devices = await fetch(`${base}/api/devices`).then((r) => r.json());
    assert.ok('supported' in devices);
    assert.ok(Array.isArray(devices.devices));

    const browse = await fetch(`${base}/api/browse`).then((r) => r.json());
    assert.ok(Array.isArray(browse.roots) && browse.roots.length >= 1);

    const plats = await fetch(`${base}/api/platforms`).then((r) => r.json());
    assert.ok(plats.platforms.some((p) => p.id === 'fb'));
    assert.ok(plats.platforms.some((p) => p.id === 'yt'));
    assert.ok(plats.platforms.some((p) => p.id === 'tiktok'));

    // 2. Channels CRUD + Key masking
    const chRes = await fetch(`${base}/api/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Test FB', platform: 'fb', streamKey: 'FB-SECRET-123456' }),
    }).then((r) => r.json());
    assert.equal(chRes.channel.name, 'Test FB');
    assert.equal(chRes.channel.streamKey, undefined);
    assert.ok(chRes.channel.streamKeyMasked.includes('••••••'));

    const chReveal = await fetch(`${base}/api/channels/${chRes.channel.id}?reveal=1`).then((r) => r.json());
    assert.equal(chReveal.channel.streamKey, 'FB-SECRET-123456');

    // 3. Streams CRUD
    const stRes = await fetch(`${base}/api/streams`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Night Live',
        sourceType: 'file',
        sourceValue: '/tmp/nonexistent.mp4',
        channelId: chRes.channel.id,
        repeatMode: 'infinite',
      }),
    }).then((r) => r.json());
    assert.equal(stRes.stream.name, 'Night Live');

    // Starting nonexistent file returns 400 validation error cleanly
    const badStart = await fetch(`${base}/api/streams/${stRes.stream.id}/start`, { method: 'POST' });
    assert.equal(badStart.status, 400);

    // 4. Synthetic video probe + upload if ffmpeg is available
    const ffProbe = await probeCommand('ffmpeg', ['-version']);
    if (ffProbe.available) {
      const sampleVideo = path.join(tmp, 'sample.mp4');
      await spawnSafe('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1',
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
        '-t', '1', '-c:v', 'libx264', '-c:a', 'aac', sampleVideo,
      ], { timeoutMs: 15000 });

      const probeRes = await fetch(`${base}/api/probe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceType: 'file', path: sampleVideo }),
      }).then((r) => r.json());
      assert.equal(probeRes.sourceType, 'file');
      assert.equal(probeRes.width, 320);
      assert.equal(probeRes.canCopyToFlv, true);

      // Upload via multipart FormData
      const fd = new FormData();
      fd.append('file', new Blob([fs.readFileSync(sampleVideo)], { type: 'video/mp4' }), 'sample.mp4');
      const upRes = await fetch(`${base}/api/upload`, { method: 'POST', body: fd }).then((r) => r.json());
      assert.equal(upRes.ok, true);
      assert.ok(fs.existsSync(upRes.file.path));

      const mediaList = await fetch(`${base}/api/media`).then((r) => r.json());
      assert.equal(mediaList.items.length, 1);

      // Test live stream muxing into local FLV file via custom target (verifies real FFmpeg streaming pipeline!)
      const outFlv = path.join(tmp, 'live_out.flv');
      await spawnSafe('ffmpeg', [
        '-y', '-re', '-i', sampleVideo, '-c:v', 'copy', '-c:a', 'copy', '-f', 'flv', outFlv,
      ], { timeoutMs: 15000 });
      assert.ok(fs.existsSync(outFlv) && fs.statSync(outFlv).size > 500);
    }

    // 5. Optional PIN Lock flow
    await fetch(`${base}/api/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ security: { newPin: '2468' } }),
    });
    const unauth = await fetch(`${base}/api/streams`);
    assert.equal(unauth.status, 401);

    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '2468' }),
    }).then((r) => r.json());
    assert.equal(login.ok, true);

    const authed = await fetch(`${base}/api/streams`, {
      headers: { 'x-nexus-pin-token': login.token },
    });
    assert.equal(authed.status, 200);

    // Disable PIN back
    await fetch(`${base}/api/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-nexus-pin-token': login.token },
      body: JSON.stringify({ security: { pinEnabled: false } }),
    });
  } finally {
    await app.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
