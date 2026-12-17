const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const state = {
  view: 'dashboard',
  sourceTab: 'file',
  lang: localStorage.getItem('nexusLiveLang') || 'vi',
  streams: [],
  active: [],
  channels: [],
  media: [],
  runs: [],
  logs: [],
  health: null,
  config: null,
  currentMonitorId: null,
  browseTarget: 'file', // 'file' | 'playlist'
  pinToken: localStorage.getItem('nexusLivePinToken') || '',
};

const I18N = {
  vi: {
    nav_home: 'Home',
    nav_golive: 'Phát Live',
    nav_streams: 'Luồng Live',
    nav_channels: 'Kênh RTMP',
    nav_media: 'Kho Video',
    nav_history: 'Lịch sử & Log',
    nav_settings: 'Cài đặt',
    nav_diag: 'Chẩn đoán',
    hero_title: 'Phòng phát Livestream đa nền tảng',
    hero_desc: 'Phát video từ file, playlist, camera/màn hình hoặc YouTube/Facebook lên Facebook Live, YouTube, TikTok, Twitch & RTMP tùy chỉnh với giám sát FFmpeg theo thời gian thực.',
    btn_go_live_now: '📡 Phát Live ngay',
    btn_add_channel: '🔑 Thêm Kênh RTMP',
    btn_stop_all: '🛑 Dừng tất cả',
    tab_file: 'File trên máy',
    tab_upload: 'Upload Video',
    tab_url: 'Link URL',
    tab_playlist: 'Playlist',
    tab_device: 'Camera / Màn hình',
  },
  en: {
    nav_home: 'Home',
    nav_golive: 'Go Live',
    nav_streams: 'Streams',
    nav_channels: 'RTMP Channels',
    nav_media: 'Media Library',
    nav_history: 'History & Logs',
    nav_settings: 'Settings',
    nav_diag: 'Diagnostics',
    hero_title: 'Cross-Platform Livestream Studio',
    hero_desc: 'Stream local files, playlists, camera/screen capture, or YouTube/Facebook links to Facebook Live, YouTube, TikTok, Twitch & custom RTMP with live FFmpeg telemetry.',
    btn_go_live_now: '📡 Go Live Now',
    btn_add_channel: '🔑 Add RTMP Channel',
    btn_stop_all: '🛑 Stop All',
    tab_file: 'Local File',
    tab_upload: 'Upload Video',
    tab_url: 'Video URL',
    tab_playlist: 'Playlist',
    tab_device: 'Camera / Screen',
  },
};

function applyLang(lang) {
  state.lang = lang === 'en' ? 'en' : 'vi';
  localStorage.setItem('nexusLiveLang', state.lang);
  const dict = I18N[state.lang];
  $$('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (dict[key]) el.textContent = dict[key];
  });
  if ($('#langToggle')) $('#langToggle').textContent = state.lang.toUpperCase();
}

const ROUTE_BY_VIEW = {
  dashboard: '/home',
  golive: '/golive',
  streams: '/streams',
  channels: '/channels',
  media: '/media',
  history: '/history',
  settings: '/settings',
  diagnostics: '/diagnostics',
};

const VIEW_BY_ROUTE = Object.fromEntries(Object.entries(ROUTE_BY_VIEW).map(([v, r]) => [r, v]));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

function fmtBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = Number(bytes);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('vi-VN');
  } catch {
    return iso;
  }
}

function toast(msg, bad = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${bad ? 'bad' : ''}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = 'toast'; }, 3800);
}

async function api(url, opts = {}) {
  const isForm = opts.body instanceof FormData;
  const headers = {
    ...(isForm ? {} : { 'content-type': 'application/json' }),
    ...(state.pinToken ? { 'x-nexus-pin-token': state.pinToken } : {}),
    ...(opts.headers || {}),
  };
  const res = await fetch(url, { ...opts, headers });
  if (res.status === 401) {
    $('#pinModal').classList.add('open');
    throw new Error('Cần nhập mã PIN.');
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json') ? res.json() : res;
}

function switchView(view, { push = true } = {}) {
  if (!$(`#view-${view}`)) view = 'dashboard';
  state.view = view;
  $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`));
  $$('.nav, .mnav').forEach((el) => el.classList.toggle('active', el.dataset.view === view));
  $('#sidebar').classList.remove('open');
  if (push && ROUTE_BY_VIEW[view]) {
    history.pushState({ view }, '', ROUTE_BY_VIEW[view]);
  }
  if (view === 'diagnostics') loadDiagnostics();
  if (view === 'history') loadHistory();
  if (view === 'media') loadMedia();
  if (view === 'channels') loadChannels();
  if (view === 'streams') loadStreams();
  if (view === 'settings') loadConfig();
}

function switchSourceTab(tab) {
  state.sourceTab = tab;
  $$('#glSourceTabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.srctab === tab));
  $$('[id^="srctab-"]').forEach((p) => p.classList.toggle('active', p.id === `srctab-${tab}`));
}

function renderStreamCardHtml(s, { compact = false } = {}) {
  const active = s.active || (['live', 'connecting', 'reconnecting', 'stopping'].includes(s.status) ? s : null);
  const status = active?.status || s.status || 'idle';
  const isLive = status === 'live';
  const isActive = ['live', 'connecting', 'reconnecting', 'stopping'].includes(status);
  const t = active?.telemetry || {};
  const pct = t.progressPct || 0;

  return `
    <div class="stream-card ${isLive ? 'is-live' : (isActive ? 'is-connecting' : '')}" data-stream-card="${esc(s.id || s.streamId)}">
      <div class="card-head" style="margin-bottom:0">
        <div>
          <strong>${esc(s.name || s.streamName || 'Livestream')}</strong>
          <small class="muted" style="display:block;font-size:12px">
            ${esc((s.platform || 'custom').toUpperCase())} · ${esc(active?.sourceLabel || s.sourceValue || 'Playlist')}
            ${active?.rtmpMasked ? ` → <code>${esc(active.rtmpMasked)}</code>` : ''}
          </small>
        </div>
        <div class="actions">
          <span class="status-tag status-${esc(status)}">${esc(status)}</span>
          ${isActive
            ? `<button class="btn danger sm" data-stop-stream="${esc(s.id || s.streamId)}">🛑 Dừng</button>
               <button class="btn sm" data-restart-stream="${esc(s.id || s.streamId)}">↻</button>`
            : `<button class="btn primary sm" data-start-stream="${esc(s.id || s.streamId)}">🚀 Phát</button>
               ${!compact ? `<button class="btn sm" data-load-stream="${esc(s.id || s.streamId)}">✏️ Sửa</button>
               <button class="btn danger sm" data-del-stream="${esc(s.id || s.streamId)}">🗑</button>` : ''}`
          }
        </div>
      </div>

      ${isActive ? `
        <div class="telemetry-grid">
          <div class="tele-box"><span>Thời gian</span><strong data-tele="time">${esc(t.time || '00:00:00')}</strong></div>
          <div class="tele-box"><span>FPS</span><strong data-tele="fps">${esc(t.fps ?? 0)}</strong></div>
          <div class="tele-box"><span>Bitrate</span><strong data-tele="bitrate">${esc(t.bitrate || '0kbits/s')}</strong></div>
          <div class="tele-box"><span>Speed</span><strong data-tele="speed">${esc(t.speed || '0x')}</strong></div>
          <div class="tele-box"><span>Frame</span><strong data-tele="frame">${esc(t.frame ?? 0)}</strong></div>
          <div class="tele-box"><span>Dung lượng</span><strong data-tele="size">${esc(fmtBytes(t.sizeBytes || 0))}</strong></div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted)">
          <span>Vòng: ${esc(active.loopIndex || 1)} / ${esc(active.loopTarget || 1)} · Reconnect: ${esc(active.reconnects || 0)}</span>
          <span>${t.durationFormatted ? `${esc(t.time || '00:00:00')} / ${esc(t.durationFormatted)} (${pct}%)` : esc(active.lastMessage || '')}</span>
        </div>
        <div class="progress-bar"><div data-tele="bar" style="width:${pct}%"></div></div>
      ` : (s.lastError ? `<small style="color:#fca5a5">${esc(s.lastError)}</small>` : '')}
    </div>
  `;
}

function updateActiveBadges() {
  const count = state.active.length;
  $('#statLive').textContent = String(count);
  $('#statStreams').textContent = String(state.streams.length);
  $('#liveCountPill').textContent = String(count);
  $('#liveCountPill').className = `pill ${count > 0 ? 'live' : ''}`;
  $('#liveTopBadge').textContent = count > 0 ? `● ${count} LIVE` : '0 Live';
  $('#liveTopBadge').className = `badge ${count > 0 ? 'live-on' : ''}`;
}

function renderDashboard() {
  updateActiveBadges();
  const activeBox = $('#dashActiveList');
  if (!state.active.length) {
    activeBox.innerHTML = '<p class="muted">Chưa có luồng livestream nào đang chạy. Bấm "Phát Live ngay" để bắt đầu.</p>';
  } else {
    activeBox.innerHTML = state.active.map((a) => renderStreamCardHtml(a, { compact: true })).join('');
  }
  renderGoLiveMonitor();
}

function renderGoLiveMonitor() {
  const box = $('#glLiveMonitorCard');
  const body = $('#glLiveMonitorBody');
  const target = state.active.find((a) => a.streamId === state.currentMonitorId) || state.active[0];
  if (!target) {
    box.style.display = 'none';
    return;
  }
  state.currentMonitorId = target.streamId;
  box.style.display = 'block';
  body.innerHTML = renderStreamCardHtml(target, { compact: true });
}

function renderStreamsList() {
  updateActiveBadges();
  const el = $('#streamsList');
  if (!state.streams.length) {
    el.innerHTML = '<div class="card"><p class="muted">Chưa có cấu hình luồng nào được lưu.</p></div>';
    return;
  }
  el.innerHTML = state.streams.map((s) => renderStreamCardHtml(s)).join('');
}

function renderChannels() {
  const list = $('#channelsList');
  const sel = $('#glChannelSelect');
  sel.innerHTML = '<option value="">— Nhập thủ công bên dưới —</option>' +
    state.channels.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(c.platform.toUpperCase())})</option>`).join('');

  if (!state.channels.length) {
    list.innerHTML = '<p class="muted">Chưa có kênh RTMP nào được lưu.</p>';
    return;
  }
  list.innerHTML = state.channels.map((c) => `
    <div class="list-item">
      <div>
        <strong>${esc(c.name)}</strong>
        <small>${esc(c.platform.toUpperCase())} · Key: <code>${esc(c.streamKeyMasked)}</code></small>
      </div>
      <div class="actions">
        <button class="btn sm" data-use-channel="${esc(c.id)}">Dùng ngay</button>
        <button class="btn sm" data-edit-channel="${esc(c.id)}">Sửa</button>
        <button class="btn danger sm" data-del-channel="${esc(c.id)}">Xóa</button>
      </div>
    </div>
  `).join('');
}

function renderMedia() {
  const el = $('#mediaList');
  if (!state.media.length) {
    el.innerHTML = '<p class="muted">Kho Media trống. Hãy upload video hoặc duyệt trực tiếp từ bộ nhớ máy.</p>';
    return;
  }
  el.innerHTML = state.media.map((m) => `
    <div class="list-item">
      <div>
        <strong>${esc(m.name)}</strong>
        <small>${fmtBytes(m.sizeBytes)} · <code>${esc(m.path)}</code></small>
      </div>
      <div class="actions">
        <button class="btn primary sm" data-live-media="${esc(m.path)}">📡 Đưa vào Live</button>
        <button class="btn danger sm" data-del-media="${esc(m.name)}">🗑</button>
      </div>
    </div>
  `).join('');
}

function renderRuns() {
  const el = $('#runsList');
  if (!state.runs.length) {
    el.innerHTML = '<p class="muted">Chưa có lịch sử phiên phát nào.</p>';
    return;
  }
  el.innerHTML = state.runs.map((r) => `
    <div class="list-item">
      <div>
        <strong>${esc(r.streamName || 'Livestream')}</strong>
        <small>
          <span class="status-tag status-${esc(r.status)}">${esc(r.status)}</span>
          · ${esc((r.platform || '').toUpperCase())} · ${fmtDate(r.startedAt)}
          ${r.durationSec ? ` · ${r.durationSec}s` : ''}
        </small>
        ${r.error ? `<small style="color:#fca5a5">${esc(r.error)}</small>` : ''}
      </div>
      <button class="btn sm" data-view-runlogs="${esc(r.id)}">Xem log</button>
    </div>
  `).join('');
}

function appendLiveLogLine(ts, level, msg) {
  const box = $('#liveLogBox');
  const time = ts ? new Date(ts).toLocaleTimeString('vi-VN') : '';
  const line = `[${time}] [${String(level || 'info').toUpperCase()}] ${msg}\n`;
  if (box.textContent === 'Đang chờ log...') box.textContent = '';
  box.textContent += line;
  if (box.textContent.length > 35000) {
    box.textContent = box.textContent.slice(-25000);
  }
  box.scrollTop = box.scrollHeight;
}

async function loadHealth() {
  try {
    const h = await api('/api/health');
    state.health = h;
    $('#statRam').textContent = h.memory?.availableMb ? `${h.memory.availableMb} MB` : '—';
    $('#statDisk').textContent = h.disk?.freeMb ? `${(h.disk.freeMb / 1024).toFixed(1)} GB` : '—';

    if (h.platform?.os && $('#osBadge')) {
      $('#osBadge').style.display = 'inline-block';
      $('#osBadge').textContent = `${h.platform.label} · ${h.platform.arch}`;
      if (h.platform.os === 'windows') {
        $('#glFilePath').placeholder = 'C:\\Users\\Name\\Videos\\video.mp4';
      } else if (h.platform.os === 'macos') {
        $('#glFilePath').placeholder = '/Users/name/Movies/video.mp4';
      } else if (h.platform.os === 'linux') {
        $('#glFilePath').placeholder = '/home/user/Videos/video.mp4';
      }
    }

    const diag = await api('/api/diagnostics');
    const ff = diag.tools?.ffmpeg || {};
    const yt = diag.tools?.ytdlp || {};
    const hwList = ff.capabilities?.availableHardwareEncoders || [];
    $('#dashHealthList').innerHTML = `
      <div class="list-item">
        <div><strong>FFmpeg</strong><small>${esc(ff.available ? ff.version : ff.error || 'Chưa cài')}</small></div>
        <span class="status-tag ${ff.available ? 'status-ready' : 'status-unavailable'}">${ff.available ? 'READY' : 'MISSING'}</span>
      </div>
      <div class="list-item">
        <div><strong>RTMP / Encoders</strong><small>libx264: ${ff.capabilities?.libx264 ? 'Có' : 'Không'} · GPU: ${esc(hwList.length ? hwList.join(', ') : 'CPU')}</small></div>
        <span class="status-tag ${ff.capabilities?.rtmp ? 'status-ready' : 'status-unavailable'}">${ff.capabilities?.rtmp ? 'READY' : 'NO RTMP'}</span>
      </div>
      <div class="list-item">
        <div><strong>yt-dlp (YouTube / FB)</strong><small>${esc(yt.available ? yt.version : 'Cần cài nếu live từ URL')}</small></div>
        <span class="status-tag ${yt.available ? 'status-ready' : 'status-unavailable'}">${yt.available ? 'READY' : 'OPTIONAL'}</span>
      </div>
      <div class="list-item">
        <div><strong>Database (${esc(diag.storage?.mode)})</strong><small>${esc(diag.storage?.file || '')}</small></div>
        <span class="status-tag status-ready">OK</span>
      </div>
    `;
  } catch { /* ignore */ }
}

async function loadStreams() {
  const res = await api('/api/streams');
  state.streams = res.streams || [];
  state.active = res.active || [];
  renderDashboard();
  renderStreamsList();
}

async function loadChannels() {
  const res = await api('/api/channels');
  state.channels = res.channels || [];
  renderChannels();
}

async function loadMedia() {
  const res = await api('/api/media');
  state.media = res.items || [];
  renderMedia();
}

async function loadHistory() {
  const [runsRes, logsRes] = await Promise.all([api('/api/runs?limit=40'), api('/api/logs?limit=120')]);
  state.runs = runsRes.runs || [];
  renderRuns();
  const box = $('#liveLogBox');
  box.textContent = '';
  for (const l of (logsRes.logs || [])) {
    appendLiveLogLine(l.ts, l.level, l.message);
  }
  if (!box.textContent) box.textContent = 'Đang chờ log...';
}

async function loadConfig() {
  const cfg = await api('/api/config');
  state.config = cfg;
  $('#cfgMaxConc').value = cfg.maxConcurrentStreams ?? 3;
  const d = cfg.streamDefaults || {};
  $('#cfgEncodeMode').value = d.encodeMode || 'copy';
  $('#cfgBitrate').value = d.videoBitrate || '2500k';
  $('#cfgReconnectDelay').value = d.reconnectDelaySec ?? 5;
  $('#cfgAutoReconnect').checked = d.autoReconnect !== false;
  $('#cfgPinStatus').textContent = cfg.security?.pinEnabled
    ? 'Trạng thái PIN: Đang BẬT khóa truy cập'
    : 'Trạng thái PIN: Đang TẮT (mở tự do trên máy cục bộ)';
}

async function loadDiagnostics() {
  const box = $('#diagBox');
  box.textContent = 'Đang chạy kiểm tra hệ thống...';
  try {
    const diag = await api('/api/diagnostics');
    box.textContent = JSON.stringify(diag, null, 2);
  } catch (err) {
    box.textContent = `Lỗi: ${err.message}`;
  }
}

function collectGoLivePayload() {
  let sourceType = state.sourceTab;
  let sourceValue = '';
  let playlistItems = [];
  let deviceFormat = '';

  if (sourceType === 'upload' || sourceType === 'file') {
    sourceType = 'file';
    sourceValue = $('#glFilePath').value.trim();
  } else if (sourceType === 'url') {
    sourceValue = $('#glUrlInput').value.trim();
  } else if (sourceType === 'playlist') {
    playlistItems = $('#glPlaylistText').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } else if (sourceType === 'device') {
    sourceValue = $('#glDeviceInput').value.trim();
    deviceFormat = $('#glDeviceFormat').value;
  }

  return {
    name: $('#glNameInput').value.trim() || $('#glTitleInput').value.trim() || undefined,
    title: $('#glTitleInput').value.trim(),
    sourceType,
    sourceValue,
    playlistItems,
    deviceFormat,
    urlMode: $('#glUrlMode').value,
    channelId: $('#glChannelSelect').value || undefined,
    platform: $('#glPlatformSelect').value,
    rtmpUrl: $('#glCustomRtmpInput').value.trim(),
    streamKey: $('#glStreamKeyInput').value.trim(),
    repeatMode: $('#glRepeatMode').value,
    repeatCount: Number($('#glRepeatCount').value || 1),
    encodeMode: $('#glEncodeMode').value,
    videoCodec: $('#glVideoCodec')?.value || 'auto',
    resolution: $('#glResolution').value,
    videoBitrate: $('#glBitrate').value.trim() || '2500k',
    maxrate: $('#glBitrate').value.trim() || '2500k',
    fps: Number($('#glFps').value || 30),
    videoPreset: $('#glPreset').value,
    overlayText: $('#glOverlayText').value.trim(),
    scheduledAt: $('#glScheduledAt').value ? new Date($('#glScheduledAt').value).toISOString() : null,
    maxDurationSec: Number($('#glMaxDuration').value || 0),
    autoReconnect: $('#glAutoReconnect').checked,
  };
}

function uploadFileWithProgress(file, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    if (state.pinToken) xhr.setRequestHeader('x-nexus-pin-token', state.pinToken);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data.error || `Upload lỗi (${xhr.status})`));
      } catch {
        reject(new Error(`Upload lỗi (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error('Lỗi kết nối khi upload.'));
    xhr.send(fd);
  });
}

async function openBrowseModal(dir = '', target = 'file') {
  state.browseTarget = target;
  $('#browseModal').classList.add('open');
  try {
    const res = await api(`/api/browse${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`);
    $('#browseCurrentDir').textContent = res.currentDir;
    $('#browseRoots').innerHTML = (res.roots || [])
      .map((r) => `<button class="btn sm" data-browse-dir="${esc(r.path)}">${esc(r.label)}</button>`)
      .concat(res.parentDir && res.parentDir !== res.currentDir
        ? [`<button class="btn sm" data-browse-dir="${esc(res.parentDir)}">⬆ Thư mục cha</button>`]
        : [])
      .join('');

    const items = res.entries || [];
    $('#browseList').innerHTML = items.length
      ? items.map((e) => e.type === 'dir'
        ? `<div class="list-item" style="cursor:pointer" data-browse-dir="${esc(e.path)}">
             <div><strong>📁 ${esc(e.name)}</strong></div>
             <span class="muted">Mở →</span>
           </div>`
        : `<div class="list-item" style="cursor:pointer" data-pick-file="${esc(e.path)}">
             <div><strong>🎬 ${esc(e.name)}</strong><small>${fmtBytes(e.sizeBytes)}</small></div>
             <button class="btn primary sm">Chọn</button>
           </div>`
      ).join('')
      : '<p class="muted">Không có video hoặc thư mục nào ở đây.</p>';
  } catch (err) {
    toast(err.message, true);
  }
}

function connectRealtime() {
  const es = new EventSource('/api/events');
  const badge = $('#connBadge');
  es.onopen = () => {
    badge.textContent = '● SSE';
    badge.style.color = 'var(--accent)';
  };
  es.onerror = () => {
    badge.textContent = '○ Reconnecting';
    badge.style.color = 'var(--warn)';
  };

  es.addEventListener('stream:state', () => {
    loadStreams().catch(() => {});
  });

  es.addEventListener('stream:telemetry', (ev) => {
    try {
      const data = JSON.parse(ev.data).payload;
      const idx = state.active.findIndex((a) => a.streamId === data.streamId);
      if (idx >= 0) {
        state.active[idx] = { ...state.active[idx], ...data };
      }
      $$(`[data-stream-card="${CSS.escape(data.streamId)}"]`).forEach((card) => {
        const t = data.telemetry || {};
        const set = (k, v) => {
          const el = card.querySelector(`[data-tele="${k}"]`);
          if (el) el.textContent = v;
        };
        set('time', t.time || '00:00:00');
        set('fps', t.fps ?? 0);
        set('bitrate', t.bitrate || '0kbits/s');
        set('speed', t.speed || '0x');
        set('frame', t.frame ?? 0);
        set('size', fmtBytes(t.sizeBytes || 0));
        const bar = card.querySelector('[data-tele="bar"]');
        if (bar) bar.style.width = `${t.progressPct || 0}%`;
      });
    } catch { /* ignore */ }
  });

  es.addEventListener('stream:log', (ev) => {
    try {
      const l = JSON.parse(ev.data).payload;
      appendLiveLogLine(l.ts, l.level, l.message);
    } catch { /* ignore */ }
  });
}

function bindEvents() {
  // Navigation
  document.addEventListener('click', async (e) => {
    const viewBtn = e.target.closest('[data-view]');
    if (viewBtn) {
      switchView(viewBtn.dataset.view);
      return;
    }

    const srcTab = e.target.closest('[data-srctab]');
    if (srcTab) {
      switchSourceTab(srcTab.dataset.srctab);
      return;
    }

    const browseDir = e.target.closest('[data-browse-dir]');
    if (browseDir) {
      openBrowseModal(browseDir.dataset.browseDir, state.browseTarget);
      return;
    }

    const pickFile = e.target.closest('[data-pick-file]');
    if (pickFile) {
      const fpath = pickFile.dataset.pickFile;
      if (state.browseTarget === 'playlist') {
        const cur = $('#glPlaylistText').value.trim();
        $('#glPlaylistText').value = cur ? `${cur}\n${fpath}` : fpath;
      } else {
        $('#glFilePath').value = fpath;
        switchSourceTab('file');
      }
      $('#browseModal').classList.remove('open');
      return;
    }

    const startBtn = e.target.closest('[data-start-stream]');
    if (startBtn) {
      try {
        const res = await api(`/api/streams/${startBtn.dataset.startStream}/start`, { method: 'POST' });
        state.currentMonitorId = res.session?.streamId || startBtn.dataset.startStream;
        toast('Đã bắt đầu phát livestream!');
        await loadStreams();
      } catch (err) { toast(err.message, true); }
      return;
    }

    const stopBtn = e.target.closest('[data-stop-stream]');
    if (stopBtn) {
      try {
        await api(`/api/streams/${stopBtn.dataset.stopStream}/stop`, { method: 'POST' });
        toast('Đã gửi lệnh dừng luồng.');
        await loadStreams();
      } catch (err) { toast(err.message, true); }
      return;
    }

    const restartBtn = e.target.closest('[data-restart-stream]');
    if (restartBtn) {
      try {
        await api(`/api/streams/${restartBtn.dataset.restartStream}/restart`, { method: 'POST' });
        toast('Đang khởi động lại luồng...');
        await loadStreams();
      } catch (err) { toast(err.message, true); }
      return;
    }

    const delStreamBtn = e.target.closest('[data-del-stream]');
    if (delStreamBtn) {
      try {
        await api(`/api/streams/${delStreamBtn.dataset.delStream}`, { method: 'DELETE' });
        toast('Đã xóa cấu hình luồng.');
        await loadStreams();
      } catch (err) { toast(err.message, true); }
      return;
    }

    const loadStreamBtn = e.target.closest('[data-load-stream]');
    if (loadStreamBtn) {
      try {
        const { stream: s } = await api(`/api/streams/${loadStreamBtn.dataset.loadStream}?reveal=1`);
        $('#glNameInput').value = s.name || '';
        $('#glTitleInput').value = s.title || '';
        if (s.sourceType === 'url') {
          switchSourceTab('url');
          $('#glUrlInput').value = s.sourceValue || '';
          $('#glUrlMode').value = s.urlMode || 'pipe';
        } else if (s.sourceType === 'playlist') {
          switchSourceTab('playlist');
          $('#glPlaylistText').value = (s.playlistItems || []).join('\n');
        } else if (s.sourceType === 'device') {
          switchSourceTab('device');
          $('#glDeviceFormat').value = s.deviceFormat || '';
          $('#glDeviceInput').value = s.sourceValue || '';
        } else {
          switchSourceTab('file');
          $('#glFilePath').value = s.sourceValue || '';
        }
        $('#glChannelSelect').value = s.channelId || '';
        $('#glPlatformSelect').value = s.platform || 'fb';
        $('#glPlatformSelect').dispatchEvent(new Event('change'));
        $('#glCustomRtmpInput').value = s.rtmpUrl || '';
        $('#glStreamKeyInput').value = s.streamKey || '';
        $('#glRepeatMode').value = s.repeatMode || 'once';
        $('#glRepeatMode').dispatchEvent(new Event('change'));
        $('#glRepeatCount').value = s.repeatCount || 3;
        $('#glEncodeMode').value = s.encodeMode || 'copy';
        $('#glEncodeMode').dispatchEvent(new Event('change'));
        if ($('#glVideoCodec')) $('#glVideoCodec').value = s.videoCodec || 'auto';
        $('#glResolution').value = s.resolution || 'original';
        $('#glBitrate').value = s.videoBitrate || '2500k';
        $('#glFps').value = s.fps || 30;
        $('#glPreset').value = s.videoPreset || 'veryfast';
        $('#glOverlayText').value = s.overlayText || '';
        $('#glAutoReconnect').checked = s.autoReconnect !== false;
        switchView('golive');
      } catch (err) { toast(err.message, true); }
      return;
    }

    const useChBtn = e.target.closest('[data-use-channel]');
    if (useChBtn) {
      $('#glChannelSelect').value = useChBtn.dataset.useChannel;
      $('#glChannelSelect').dispatchEvent(new Event('change'));
      switchView('golive');
      return;
    }

    const editChBtn = e.target.closest('[data-edit-channel]');
    if (editChBtn) {
      try {
        const { channel: c } = await api(`/api/channels/${editChBtn.dataset.editChannel}?reveal=1`);
        $('#chEditId').value = c.id;
        $('#chName').value = c.name || '';
        $('#chPlatform').value = c.platform || 'fb';
        $('#chRtmpUrl').value = c.rtmpUrl || '';
        $('#chStreamKey').value = c.streamKey || '';
      } catch (err) { toast(err.message, true); }
      return;
    }

    const delChBtn = e.target.closest('[data-del-channel]');
    if (delChBtn) {
      try {
        await api(`/api/channels/${delChBtn.dataset.delChannel}`, { method: 'DELETE' });
        toast('Đã xóa kênh RTMP.');
        await loadChannels();
      } catch (err) { toast(err.message, true); }
      return;
    }

    const liveMediaBtn = e.target.closest('[data-live-media]');
    if (liveMediaBtn) {
      $('#glFilePath').value = liveMediaBtn.dataset.liveMedia;
      switchSourceTab('file');
      switchView('golive');
      return;
    }

    const delMediaBtn = e.target.closest('[data-del-media]');
    if (delMediaBtn) {
      try {
        await api(`/api/media/${encodeURIComponent(delMediaBtn.dataset.delMedia)}`, { method: 'DELETE' });
        toast('Đã xóa file khỏi Kho Media.');
        await loadMedia();
      } catch (err) { toast(err.message, true); }
      return;
    }

    const viewRunLogsBtn = e.target.closest('[data-view-runlogs]');
    if (viewRunLogsBtn) {
      try {
        const res = await api(`/api/runs/${viewRunLogsBtn.dataset.viewRunlogs}/logs`);
        const box = $('#liveLogBox');
        box.textContent = (res.logs || []).map((l) => `[${new Date(l.ts).toLocaleTimeString('vi-VN')}] [${l.level.toUpperCase()}] ${l.message}`).join('\n') || '(Không có log)';
      } catch (err) { toast(err.message, true); }
    }
  });

  $('#menuToggle').onclick = () => $('#sidebar').classList.toggle('open');
  $('#langToggle').onclick = () => applyLang(state.lang === 'vi' ? 'en' : 'vi');
  $('#themeToggle').onclick = () => {
    document.body.classList.toggle('light');
    localStorage.setItem('nexusLiveTheme', document.body.classList.contains('light') ? 'light' : 'dark');
  };

  $('#glPlatformSelect').onchange = () => {
    $('#glCustomRtmpWrap').style.display = $('#glPlatformSelect').value === 'other' ? 'flex' : 'none';
  };
  $('#glRepeatMode').onchange = () => {
    $('#glRepeatCountWrap').style.display = $('#glRepeatMode').value === 'count' ? 'flex' : 'none';
  };
  $('#glEncodeMode').onchange = () => {
    $('#glTranscodeOpts').style.display = $('#glEncodeMode').value === 'transcode' ? 'grid' : 'none';
  };
  $('#glChannelSelect').onchange = async () => {
    const id = $('#glChannelSelect').value;
    if (!id) return;
    try {
      const { channel: c } = await api(`/api/channels/${id}?reveal=1`);
      $('#glPlatformSelect').value = c.platform || 'fb';
      $('#glPlatformSelect').dispatchEvent(new Event('change'));
      $('#glCustomRtmpInput').value = c.rtmpUrl || '';
      $('#glStreamKeyInput').value = c.streamKey || '';
    } catch { /* ignore */ }
  };
  $('#glToggleKeyBtn').onclick = () => {
    const inp = $('#glStreamKeyInput');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  };

  $('#glBrowseBtn').onclick = () => openBrowseModal('', 'file');
  $('#glAddPlaylistFileBtn').onclick = () => openBrowseModal('', 'playlist');
  $('#mediaBrowseSdcardBtn').onclick = () => openBrowseModal('', 'file');
  $('#browseCloseBtn').onclick = () => $('#browseModal').classList.remove('open');

  $('#glScanDevicesBtn').onclick = async () => {
    try {
      const res = await api('/api/devices');
      $('#glDevicesHint').textContent = res.hint || '';
      const box = $('#glDevicesQuick');
      if (!res.devices?.length) {
        box.innerHTML = `<span class="muted">${esc(res.supported ? 'Không tìm thấy camera/màn hình nào.' : 'Không hỗ trợ trên hệ điều hành này.')}</span>`;
        return;
      }
      box.innerHTML = res.devices.map((d) =>
        `<button type="button" class="btn sm" data-pick-device="${esc(d.id)}" data-pick-fmt="${esc(d.format || res.format || '')}">${esc(d.label)}</button>`
      ).join('');
    } catch (err) { toast(err.message, true); }
  };

  document.addEventListener('click', (e) => {
    const devBtn = e.target.closest('[data-pick-device]');
    if (!devBtn) return;
    $('#glDeviceInput').value = devBtn.dataset.pickDevice;
    if (devBtn.dataset.pickFmt) $('#glDeviceFormat').value = devBtn.dataset.pickFmt;
  });

  $('#glProbeFileBtn').onclick = async () => {
    const p = $('#glFilePath').value.trim();
    if (!p) return toast('Nhập đường dẫn file trước.', true);
    try {
      const info = await api('/api/probe', { method: 'POST', body: JSON.stringify({ sourceType: 'file', path: p }) });
      const box = $('#glProbeSummary');
      box.style.display = 'block';
      box.textContent = `🎬 ${info.title} · Thời lượng: ${info.durationFormatted} · ${info.width || '?'}x${info.height || '?'} · Video: ${info.videoCodec || '?'} / Audio: ${info.audioCodec || '?'} · Copy FLV: ${info.canCopyToFlv ? 'Tương thích' : 'Nên Transcode H.264'}`;
      if (!$('#glTitleInput').value.trim()) $('#glTitleInput').value = info.title || '';
    } catch (err) { toast(err.message, true); }
  };

  $('#glProbeUrlBtn').onclick = async () => {
    const u = $('#glUrlInput').value.trim();
    if (!u) return toast('Nhập URL video trước.', true);
    try {
      toast('Đang phân tích URL qua yt-dlp...');
      const info = await api('/api/probe', { method: 'POST', body: JSON.stringify({ sourceType: 'url', url: u }) });
      const box = $('#glProbeSummary');
      box.style.display = 'block';
      box.textContent = `🌐 ${info.title} (${info.extractor || 'URL'}) · Thời lượng: ${info.durationFormatted}`;
      if (!$('#glTitleInput').value.trim()) $('#glTitleInput').value = info.title || '';
    } catch (err) { toast(err.message, true); }
  };

  $('#glUploadBtn').onclick = async () => {
    const file = $('#glUploadInput').files?.[0];
    if (!file) return toast('Chọn file video trước.', true);
    $('#glUploadProgress').style.display = 'block';
    try {
      const res = await uploadFileWithProgress(file, (pct) => {
        $('#glUploadPct').textContent = `${pct}%`;
        $('#glUploadBar').style.width = `${pct}%`;
      });
      $('#glFilePath').value = res.file.path;
      switchSourceTab('file');
      toast(`Đã upload: ${res.file.originalName}`);
      await loadMedia();
    } catch (err) {
      toast(err.message, true);
    } finally {
      setTimeout(() => { $('#glUploadProgress').style.display = 'none'; }, 1200);
    }
  };

  $('#mediaUploadBtn').onclick = async () => {
    const file = $('#mediaUploadInput').files?.[0];
    if (!file) return toast('Chọn file video trước.', true);
    try {
      toast('Đang upload vào Kho Media...');
      await uploadFileWithProgress(file);
      toast('Upload thành công!');
      await loadMedia();
    } catch (err) { toast(err.message, true); }
  };

  $('#glStartBtn').onclick = async () => {
    try {
      const payload = collectGoLivePayload();
      if (payload.scheduledAt) {
        await api('/api/streams', { method: 'POST', body: JSON.stringify({ ...payload, status: 'scheduled' }) });
        toast('Đã lưu lịch hẹn giờ livestream!');
        await loadStreams();
        return;
      }
      const res = await api('/api/quick-start', { method: 'POST', body: JSON.stringify(payload) });
      state.currentMonitorId = res.session?.streamId;
      toast('Đã khởi chạy livestream!');
      await loadStreams();
    } catch (err) { toast(err.message, true); }
  };

  $('#glSaveProfileBtn').onclick = async () => {
    try {
      const payload = collectGoLivePayload();
      await api('/api/streams', { method: 'POST', body: JSON.stringify(payload) });
      toast('Đã lưu cấu hình luồng.');
      await loadStreams();
    } catch (err) { toast(err.message, true); }
  };

  $('#glMonitorStopBtn').onclick = async () => {
    if (!state.currentMonitorId) return;
    await api(`/api/streams/${state.currentMonitorId}/stop`, { method: 'POST' });
    toast('Đã dừng luồng.');
    await loadStreams();
  };

  const stopAll = async () => {
    await api('/api/streams/stop-all', { method: 'POST' });
    toast('Đã gửi lệnh dừng tất cả luồng.');
    await loadStreams();
  };
  $('#dashStopAllBtn').onclick = stopAll;
  $('#streamsStopAllBtn').onclick = stopAll;

  $('#chSaveBtn').onclick = async () => {
    const id = $('#chEditId').value.trim();
    const payload = {
      name: $('#chName').value.trim(),
      platform: $('#chPlatform').value,
      rtmpUrl: $('#chRtmpUrl').value.trim(),
      streamKey: $('#chStreamKey').value.trim(),
    };
    try {
      if (id) {
        await api(`/api/channels/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        toast('Đã cập nhật kênh RTMP.');
      } else {
        await api('/api/channels', { method: 'POST', body: JSON.stringify(payload) });
        toast('Đã thêm kênh RTMP.');
      }
      $('#chEditId').value = '';
      $('#chName').value = '';
      $('#chRtmpUrl').value = '';
      $('#chStreamKey').value = '';
      await loadChannels();
    } catch (err) { toast(err.message, true); }
  };

  $('#chResetBtn').onclick = () => {
    $('#chEditId').value = '';
    $('#chName').value = '';
    $('#chRtmpUrl').value = '';
    $('#chStreamKey').value = '';
  };

  $('#cfgSaveBtn').onclick = async () => {
    try {
      await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify({
          maxConcurrentStreams: Number($('#cfgMaxConc').value || 3),
          streamDefaults: {
            encodeMode: $('#cfgEncodeMode').value,
            videoBitrate: $('#cfgBitrate').value.trim() || '2500k',
            reconnectDelaySec: Number($('#cfgReconnectDelay').value || 5),
            autoReconnect: $('#cfgAutoReconnect').checked,
          },
        }),
      });
      toast('Đã lưu cài đặt mặc định.');
      await loadConfig();
    } catch (err) { toast(err.message, true); }
  };

  $('#cfgSetPinBtn').onclick = async () => {
    const newPin = $('#cfgNewPin').value.trim();
    if (newPin.length < 4) return toast('PIN phải từ 4 ký tự trở lên.', true);
    try {
      await api('/api/config', { method: 'PUT', body: JSON.stringify({ security: { newPin } }) });
      $('#cfgNewPin').value = '';
      toast('Đã bật khóa PIN.');
      await loadConfig();
    } catch (err) { toast(err.message, true); }
  };

  $('#cfgDisablePinBtn').onclick = async () => {
    try {
      await api('/api/config', { method: 'PUT', body: JSON.stringify({ security: { pinEnabled: false } }) });
      toast('Đã tắt khóa PIN.');
      await loadConfig();
    } catch (err) { toast(err.message, true); }
  };

  $('#pinLoginBtn').onclick = async () => {
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ pin: $('#pinLoginInput').value }),
      });
      state.pinToken = res.token;
      localStorage.setItem('nexusLivePinToken', res.token);
      $('#pinModal').classList.remove('open');
      await initData();
    } catch (err) { toast(err.message, true); }
  };

  $('#refreshDashBtn').onclick = () => Promise.all([loadHealth(), loadStreams()]);
  $('#mediaRefreshBtn').onclick = loadMedia;
  $('#historyRefreshBtn').onclick = loadHistory;
  $('#diagRefreshBtn').onclick = loadDiagnostics;
  $('#clearLiveLogBtn').onclick = () => { $('#liveLogBox').textContent = ''; };
}

async function initData() {
  await Promise.all([loadHealth(), loadStreams(), loadChannels()]);
}

async function boot() {
  if (localStorage.getItem('nexusLiveTheme') === 'light') {
    document.body.classList.add('light');
  }
  applyLang(state.lang);
  bindEvents();
  const initialView = VIEW_BY_ROUTE[location.pathname] || 'dashboard';
  switchView(initialView, { push: false });

  window.addEventListener('popstate', () => {
    switchView(VIEW_BY_ROUTE[location.pathname] || 'dashboard', { push: false });
  });

  try {
    const auth = await api('/api/auth/status');
    if (auth.pinEnabled && !auth.authenticated) {
      $('#pinModal').classList.add('open');
    } else {
      await initData();
    }
  } catch {
    await initData().catch(() => {});
  }

  connectRealtime();
  setInterval(() => loadHealth(), 15000);
}

boot();
