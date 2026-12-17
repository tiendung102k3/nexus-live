import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../../src/core/store.js';
import { redactSensitive } from '../../src/core/logger.js';
import { checkOrigin, resolveInside } from '../../src/api/security.js';
import { buildRtmpTarget, maskStreamKey } from '../../src/stream/rtmp.js';
import { timeToSeconds, formatDuration, validatePublicUrl } from '../../src/stream/probe.js';
import { buildFfmpegArgs, classifyFfmpegLogLine, parseProgressLine } from '../../src/stream/ffmpeg_builder.js';
import { detectOsKind, getBrowseRoots, getInstallHints } from '../../src/core/platform.js';

test('RTMP target builder, validation, and stream key masking', () => {
  assert.equal(
    buildRtmpTarget({ platform: 'yt', streamKey: 'abcd-1234-efgh' }),
    'rtmp://a.rtmp.youtube.com/live2/abcd-1234-efgh'
  );
  assert.equal(
    buildRtmpTarget({ platform: 'fb', streamKey: 'FB-KEY-999' }),
    'rtmps://live-api-s.facebook.com:443/rtmp/FB-KEY-999'
  );
  assert.equal(
    buildRtmpTarget({ platform: 'tiktok', streamKey: 'TT-123' }),
    'rtmp://push-rtmp-l1-sg01.tiktokcdn.com/game/TT-123'
  );
  assert.equal(
    buildRtmpTarget({ platform: 'other', rtmpUrl: 'rtmp://custom.example/live', streamKey: 'mykey' }),
    'rtmp://custom.example/live/mykey'
  );
  assert.throws(() => buildRtmpTarget({ platform: 'other', rtmpUrl: 'http://bad.example', streamKey: 'k' }));
  assert.throws(() => buildRtmpTarget({ platform: 'yt', streamKey: '' }));
  assert.equal(maskStreamKey('abcd-1234-efgh'), 'abc••••••fgh');
  assert.equal(maskStreamKey('1234'), '******');
});

test('FFmpeg argument builder covers copy, transcode, loop, playlist, pipe, and direct_url', () => {
  const copyArgs = buildFfmpegArgs({
    inputMode: 'file',
    inputPath: '/tmp/test.mp4',
    rtmpTarget: 'rtmp://a.rtmp.youtube.com/live2/key1',
    repeatMode: 'infinite',
    encodeMode: 'copy',
    title: 'Test Live',
  });
  assert.ok(copyArgs.includes('-stream_loop'));
  assert.equal(copyArgs[copyArgs.indexOf('-stream_loop') + 1], '-1');
  assert.ok(copyArgs.includes('-re'));
  assert.ok(copyArgs.includes('copy'));
  assert.ok(copyArgs.includes('title=Test Live'));
  assert.equal(copyArgs[copyArgs.length - 1], 'rtmp://a.rtmp.youtube.com/live2/key1');

  const transcodeArgs = buildFfmpegArgs({
    inputMode: 'concat',
    inputPath: '/tmp/list.txt',
    rtmpTarget: 'rtmp://live.twitch.tv/app/key2',
    repeatMode: 'count',
    repeatCount: 3,
    encodeMode: 'transcode',
    resolution: '9:16-1080',
    videoBitrate: '3000k',
    fps: 30,
    overlayText: 'LIVE 24/7',
    maxDurationSec: 600,
  });
  assert.equal(transcodeArgs[transcodeArgs.indexOf('-stream_loop') + 1], '2');
  assert.ok(transcodeArgs.includes('concat'));
  assert.ok(transcodeArgs.includes('libx264'));
  assert.ok(transcodeArgs.includes('-vf'));
  assert.ok(transcodeArgs[transcodeArgs.indexOf('-vf') + 1].includes('1080:1920'));
  assert.ok(transcodeArgs[transcodeArgs.indexOf('-vf') + 1].includes('drawtext='));
  assert.equal(transcodeArgs[transcodeArgs.indexOf('-t') + 1], '600');

  const pipeArgs = buildFfmpegArgs({
    inputMode: 'pipe',
    rtmpTarget: 'rtmp://a.rtmp.youtube.com/live2/key3',
  });
  assert.ok(pipeArgs.includes('+nobuffer'));
  assert.ok(pipeArgs.includes('pipe:0'));

  // Cross-OS hardware encoder & capture device args
  const devArgs = buildFfmpegArgs({
    inputMode: 'device',
    deviceFormat: 'dshow',
    inputPath: 'video="OBS Virtual Camera"',
    videoCodec: 'h264_nvenc',
    rtmpTarget: 'rtmp://a.rtmp.youtube.com/live2/key4',
  });
  assert.ok(!devArgs.includes('-re'));
  assert.equal(devArgs[devArgs.indexOf('-f') + 1], 'dshow');
  assert.equal(devArgs[devArgs.indexOf('-c:v') + 1], 'h264_nvenc');

  const macArgs = buildFfmpegArgs({
    inputMode: 'file',
    inputPath: '/Users/demo/video.mp4',
    encodeMode: 'transcode',
    videoCodec: 'h264_videotoolbox',
    rtmpTarget: 'rtmp://a.rtmp.youtube.com/live2/key5',
  });
  assert.equal(macArgs[macArgs.indexOf('-c:v') + 1], 'h264_videotoolbox');
  assert.ok(macArgs.includes('-realtime'));
});

test('Cross-OS platform detection, install hints, and browse roots', () => {
  assert.equal(detectOsKind('win32'), 'windows');
  assert.equal(detectOsKind('darwin'), 'macos');
  assert.equal(detectOsKind('android'), 'android');

  assert.ok(getInstallHints({ os: 'windows' }).ffmpeg.includes('winget'));
  assert.ok(getInstallHints({ os: 'macos' }).ffmpeg.includes('brew'));
  assert.ok(getInstallHints({ os: 'linux' }).ffmpeg.includes('apt'));
  assert.ok(getInstallHints({ os: 'android' }).ffmpeg.includes('pkg'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-roots-'));
  const roots = getBrowseRoots(tmp);
  assert.ok(roots.some((r) => r.path === path.resolve(tmp)));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('FFmpeg progress parser & log classifier', () => {
  assert.deepEqual(parseProgressLine('frame=120'), { frame: 120 });
  assert.deepEqual(parseProgressLine('fps=29.97'), { fps: 29.97 });
  assert.deepEqual(parseProgressLine('out_time_us=15000000'), { elapsedSec: 15 });
  assert.deepEqual(parseProgressLine('bitrate=2450.5kbits/s'), { bitrate: '2450.5kbits/s' });
  assert.deepEqual(parseProgressLine('speed=1.00x'), { speed: '1.00x' });

  const stderrParsed = parseProgressLine('frame=  42 fps= 30.0 q=-1.0 size=   512kB time=00:00:01.40 bitrate=2995.1kbits/s speed=1.00x');
  assert.equal(stderrParsed.frame, 42);
  assert.equal(stderrParsed.fps, 30);
  assert.equal(stderrParsed.time, '00:00:01');

  assert.equal(classifyFfmpegLogLine('Stream mapping:')?.event, 'connected');
  assert.equal(classifyFfmpegLogLine('rtmp://x: No such file or directory')?.event, 'fatal');
  assert.equal(classifyFfmpegLogLine('Connection refused')?.event, 'fatal');

  assert.equal(timeToSeconds('01:02:03.5'), 3723.5);
  assert.equal(formatDuration(3723), '01:02:03');
});

test('Store SQLite CRUD, startup recovery, and security guards', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-live-store-'));
  const store = new Store(path.join(tmp, 'nexus-live.db'));
  assert.ok(['sqlite', 'json-fallback'].includes(store.health().mode));

  const ch = store.saveChannel({ name: 'YT Main', platform: 'yt', streamKey: 'secret-yt-key' });
  assert.equal(store.listChannels().length, 1);
  assert.equal(store.getChannel(ch.id).streamKey, 'secret-yt-key');

  const st = store.saveStream({ name: 'Test Live', platform: 'yt', channelId: ch.id, status: 'live' });
  assert.equal(store.listStreams().length, 1);

  const run = store.saveRun({ streamId: st.id, streamName: st.name, status: 'live' });
  store.appendRunLog(run.id, 'info', 'Started');
  assert.equal(store.getRunLogs(run.id).length, 1);

  const recovered = store.resetActiveStatesOnStartup();
  assert.equal(recovered, 1);
  assert.equal(store.getStream(st.id).status, 'interrupted');
  assert.equal(store.getRun(run.id).status, 'interrupted');

  // Security guards
  const redacted = redactSensitive('ffmpeg -i test.mp4 -f flv rtmp://a.rtmp.youtube.com/live2/my_super_secret_key_123 Bearer abc.def');
  assert.ok(!redacted.includes('my_super_secret_key_123'));
  assert.ok(!redacted.includes('abc.def'));

  assert.throws(() => validatePublicUrl('http://127.0.0.1:8788/api/health'));
  assert.throws(() => validatePublicUrl('http://192.168.1.1/test'));
  assert.throws(() => resolveInside('/tmp/safe', '../etc/passwd'));
  assert.throws(() => checkOrigin({ headers: { origin: 'https://evil.test', host: '127.0.0.1:8788' } }));

  store.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
