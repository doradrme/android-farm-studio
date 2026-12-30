// ============================================================================
// Device Fields Configuration (STF-style toggleable columns)
// ============================================================================
const ALL_FIELDS = [
  { key: 'status', label: 'Status', defaultOn: true },
  { key: 'model', label: 'Model', defaultOn: true },
  { key: 'product', label: 'Product', defaultOn: false },
  { key: 'serial', label: 'Serial', defaultOn: true },
  { key: 'carrier', label: 'Carrier', defaultOn: false },
  { key: 'os', label: 'OS', defaultOn: true },
  { key: 'network', label: 'Local IP', defaultOn: true },
  { key: 'publicIp', label: 'Public IP (Real)', defaultOn: true },
  { key: 'screen', label: 'Screen', defaultOn: false },
  { key: 'manufacturer', label: 'Manufacturer', defaultOn: false },
  { key: 'sdk', label: 'SDK', defaultOn: false },
  { key: 'abi', label: 'ABI', defaultOn: false },
  { key: 'cpuPlatform', label: 'CPU Platform', defaultOn: false },
  { key: 'batteryLevel', label: 'Battery Level', defaultOn: true },
  { key: 'batteryHealth', label: 'Battery Health', defaultOn: false },
  { key: 'batteryStatus', label: 'Battery Status', defaultOn: false },
  { key: 'batteryTemp', label: 'Battery Temp', defaultOn: false },
  { key: 'notes', label: 'Notes', defaultOn: true },
];

function loadEnabledFields() {
  try {
    const saved = JSON.parse(localStorage.getItem('af_enabled_fields') || 'null');
    if (Array.isArray(saved)) return new Set(saved);
  } catch {}
  return new Set(ALL_FIELDS.filter((f) => f.defaultOn).map((f) => f.key));
}

const state = {
  devices: [],
  selected: new Set(),
  masterSerial: null,
  activeView: 'grid',
  searchQuery: '',
  zoomSerial: null,
  editLabelSerial: null,
  enabledFields: loadEnabledFields(),
  showOnline: true,
  showOffline: false,
  sysStatsEnabled: localStorage.getItem('af_sys_stats') !== '0',
};

// Elements
const devicesGrid = document.getElementById('devicesGrid');
const emptyDevices = document.getElementById('emptyDevices');
const selectedBadge = document.getElementById('selectedBadge');
const syncTargetsBadge = document.getElementById('syncTargetsBadge');
const masterSelect = document.getElementById('masterSelect');
const masterCanvas = document.getElementById('masterCanvas');
const masterScreenWrap = document.getElementById('masterScreenWrap');
const masterTouchDot = document.getElementById('masterTouchDot');
const slavesGrid = document.getElementById('slavesGrid');
const logOutput = document.getElementById('logOutput');
const toastContainer = document.getElementById('toastContainer');
const cardSizeSlider = document.getElementById('cardSizeSlider');
const cardSizeInput = document.getElementById('cardSizeInput');
const onlineCountEl = document.getElementById('onlineCount');
const offlineCountEl = document.getElementById('offlineCount');
const filterOnlineBtn = document.getElementById('filterOnlineBtn');
const filterOfflineBtn = document.getElementById('filterOfflineBtn');
const sysStatsToggleBtn = document.getElementById('sysStatsToggleBtn');

// ============================================================================
// Toast Notification System (live job status & completion alerts)
// ============================================================================
function showToast(title, desc = '', type = 'info', durationMs = 4500) {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `
    <div>
      <div class="toast-title">${title}</div>
      ${desc ? `<div class="toast-desc">${desc}</div>` : ''}
    </div>
    <button class="toast-close" title="بستن">×</button>
  `;
  const remove = () => {
    if (el.parentNode) el.parentNode.removeChild(el);
  };
  el.querySelector('.toast-close').addEventListener('click', remove);
  toastContainer.appendChild(el);
  if (durationMs > 0) setTimeout(remove, durationMs);
  return {
    update(newTitle, newDesc, newType, newDuration = 4500) {
      el.className = `toast toast-${newType}`;
      el.querySelector('.toast-title').textContent = newTitle;
      const d = el.querySelector('.toast-desc');
      if (d) d.textContent = newDesc || '';
      if (newDuration > 0) setTimeout(remove, newDuration);
    },
    close: remove,
  };
}

function summarizeResultsToast(toast, label, results) {
  const okCount = results.filter((r) => r.ok).length;
  const failCount = results.length - okCount;
  if (failCount === 0) {
    toast.update(t('doneOkTitle', { label }), t('doneOkDesc', { ok: okCount }), 'success', 4500);
  } else if (okCount === 0) {
    const firstErr = results[0]?.error || 'Unknown error';
    toast.update(t('doneErrTitle', { label }), t('doneErrDesc', { fail: failCount, err: firstErr }), 'error', 6500);
  } else {
    toast.update(t('donePartialTitle', { label }), t('donePartialDesc', { ok: okCount, fail: failCount }), 'warn', 6000);
  }
}
const syncEnabledCheck = document.getElementById('syncEnabledCheck');
const bulkSidebar = document.getElementById('bulkSidebar');

// ============================================================================
// Per-Device Real-time CPU / RAM Monitor (toggleable, updates cards in-place!)
// ============================================================================
let sysStatsTimer = null;

async function pollDeviceStats() {
  if (!state.sysStatsEnabled) return;
  try {
    const res = await fetch('api/devices/stats');
    const data = await res.json();
    const stats = data.stats || {};
    for (const [serial, st] of Object.entries(stats)) {
      const bar = devicesGrid.querySelector(`.dev-stats-bar[data-stats-serial="${CSS.escape(serial)}"]`);
      if (!bar) continue;
      bar.querySelector('.cpu-val').textContent = `CPU ${st.cpuPercent}%`;
      bar.querySelector('.stat-fill-cpu').style.width = `${st.cpuPercent}%`;
      bar.querySelector('.ram-val').textContent = `RAM ${st.ramPercent}%`;
      bar.querySelector('.stat-fill-ram').style.width = `${st.ramPercent}%`;
      bar.title = `CPU: ${st.cpuPercent}% | RAM: ${st.ramUsedMb} / ${st.ramTotalMb} MB (${st.ramPercent}%)`;
    }
  } catch {}
}

function applySysStatsToggle() {
  sysStatsToggleBtn.classList.toggle('btn-stats-active', state.sysStatsEnabled);
  localStorage.setItem('af_sys_stats', state.sysStatsEnabled ? '1' : '0');
  devicesGrid.querySelectorAll('.dev-stats-bar').forEach((bar) => {
    bar.classList.toggle('hidden', !state.sysStatsEnabled);
  });
  if (sysStatsTimer) clearInterval(sysStatsTimer);
  sysStatsTimer = null;
  if (state.sysStatsEnabled) {
    pollDeviceStats();
    sysStatsTimer = setInterval(pollDeviceStats, 3000);
  }
}

sysStatsToggleBtn.addEventListener('click', () => {
  state.sysStatsEnabled = !state.sysStatsEnabled;
  applySysStatsToggle();
});
applySysStatsToggle();

// ============================================================================
// Theme (Day / Night Mode)
// ============================================================================
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('af_theme', theme);
  const iconUse = document.querySelector('#themeIcon use');
  if (iconUse) {
    iconUse.setAttribute('href', theme === 'dark' ? '#ic-sun' : '#ic-moon');
  }
}

applyTheme(localStorage.getItem('af_theme') || 'dark');
document.getElementById('themeToggleBtn').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

// ============================================================================
// Zero-Latency WebSocket -> Canvas Screen Stream Manager (30 FPS, STF-speed!)
// ============================================================================
const wsHub = new Map(); // serial -> { ws, canvases: Set<HTMLCanvasElement>, rendering: Map }

function getWsUrl(serial) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Works both at http://127.0.0.1:7200/ AND http://127.0.0.1:7100/bulk/
  const basePath = location.pathname.endsWith('/')
    ? location.pathname
    : location.pathname.replace(/[^/]*$/, '');
  return `${proto}//${location.host}${basePath}ws/screen/${encodeURIComponent(serial)}`;
}

function attachCanvasToStream(serial, canvas) {
  if (!serial || !canvas) return;
  let entry = wsHub.get(serial);
  if (!entry) {
    entry = { ws: null, canvases: new Set(), busy: false, pendingBlob: null, reconnectTimer: null };
    wsHub.set(serial, entry);
  }
  entry.canvases.add(canvas);
  ensureWsConnected(serial, entry);
}

function detachCanvasFromStream(serial, canvas) {
  const entry = wsHub.get(serial);
  if (!entry) return;
  entry.canvases.delete(canvas);
  if (entry.canvases.size === 0) {
    clearTimeout(entry.reconnectTimer);
    if (entry.ws) {
      try { entry.ws.close(); } catch {}
    }
    wsHub.delete(serial);
  }
}

function detachAllCanvasesIn(container) {
  if (!container) return;
  container.querySelectorAll('canvas[data-stream-serial]').forEach((c) => {
    detachCanvasFromStream(c.dataset.streamSerial, c);
  });
}

function ensureWsConnected(serial, entry) {
  if (entry.ws && (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const ws = new WebSocket(getWsUrl(serial));
  ws.binaryType = 'blob';
  entry.ws = ws;

  async function renderNext() {
    if (entry.busy || !entry.pendingBlob) return;
    entry.busy = true;
    const blob = entry.pendingBlob;
    entry.pendingBlob = null;
    try {
      const bitmap = await createImageBitmap(blob);
      for (const canvas of entry.canvases) {
        if (!canvas.isConnected) {
          entry.canvases.delete(canvas);
          continue;
        }
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
      }
      bitmap.close();
    } catch {
      // ignore invalid frame
    } finally {
      entry.busy = false;
      if (entry.pendingBlob) renderNext();
    }
  }

  ws.onmessage = (ev) => {
    if (ev.data instanceof Blob) {
      // Always keep only the newest frame (ZERO lag buildup!)
      entry.pendingBlob = ev.data;
      renderNext();
    }
  };

  ws.onclose = () => {
    entry.ws = null;
    if (entry.canvases.size > 0) {
      entry.reconnectTimer = setTimeout(() => {
        if (entry.canvases.size > 0) ensureWsConnected(serial, entry);
      }, 1500);
    }
  };
}

// ============================================================================
// Logging & Helpers
// ============================================================================
function log(message, type = 'info') {
  const line = document.createElement('div');
  line.className = `log-line log-${type}`;
  const time = new Date().toLocaleTimeString('en-GB');
  line.textContent = `[${time}] ${message}`;
  logOutput.prepend(line);
}

function getDeviceDisplayName(dev) {
  if (!dev) return '';
  return dev.label ? dev.label : dev.model || dev.serial;
}

function getDeviceLabelShort(serial) {
  const dev = state.devices.find((d) => d.serial === serial);
  if (!dev) return serial;
  return `#${dev.number} ${getDeviceDisplayName(dev)}`;
}

function logResults(label, results) {
  for (const r of results) {
    const tag = getDeviceLabelShort(r.serial);
    if (r.ok) log(`✓ [${tag}] ${label}: ${r.output || 'OK'}`, 'ok');
    else log(`✕ [${tag}] ${label}: ${r.error || 'Failed'}`, 'err');
  }
}

function getSelectedSerials() {
  return state.devices
    .filter((d) => d.state === 'device' && state.selected.has(d.serial))
    .map((d) => d.serial);
}

function getSyncTargets() {
  if (!state.masterSerial) return [];
  if (!syncEnabledCheck.checked) return [state.masterSerial];
  const set = new Set(getSelectedSerials());
  set.add(state.masterSerial);
  return Array.from(set);
}

function updateBadges() {
  const onlineCount = state.devices.filter((d) => d.state === 'device').length;
  const offlineCount = state.devices.length - onlineCount;
  const selCount = getSelectedSerials().length;
  selectedBadge.textContent = t('selectedCount', { sel: selCount, online: onlineCount });
  onlineCountEl.textContent = String(onlineCount);
  offlineCountEl.textContent = String(offlineCount);
  syncTargetsBadge.textContent = t('targetsCount', { n: getSyncTargets().length });
}

window.onLangChanged = function () {
  updateBadges();
  renderDevicesGrid();
  renderSlavesPreview();
};

// ============================================================================
// Interactive Touch / Swipe / Wheel binder (Grid Cards, Zoom Modal, Master)
// ============================================================================
function attachInteractiveScreen(wrapEl, canvasEl, dotEl, getTargetsFn) {
  let pointerDown = null;
  let wheelLock = false;

  function getPos(e) {
    const rect = canvasEl.getBoundingClientRect();
    const wrapRect = wrapEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const xNorm = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const yNorm = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { xNorm, yNorm, localX: e.clientX - wrapRect.left, localY: e.clientY - wrapRect.top };
  }

  function showDot(x, y) {
    if (!dotEl) return;
    dotEl.style.left = `${x}px`;
    dotEl.style.top = `${y}px`;
    dotEl.classList.remove('hidden');
  }

  wrapEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const targets = getTargetsFn();
    if (!targets || targets.length === 0) return;
    const pos = getPos(e);
    if (!pos) return;
    pointerDown = { ...pos, time: Date.now() };
    showDot(pos.localX, pos.localY);
    wrapEl.setPointerCapture(e.pointerId);
  });

  wrapEl.addEventListener('pointermove', (e) => {
    if (!pointerDown) return;
    const pos = getPos(e);
    if (pos) showDot(pos.localX, pos.localY);
  });

  wrapEl.addEventListener('pointerup', (e) => {
    if (!pointerDown) return;
    const up = getPos(e);
    const start = pointerDown;
    pointerDown = null;
    if (dotEl) dotEl.classList.add('hidden');
    if (!up) return;

    const targets = getTargetsFn();
    if (!targets || targets.length === 0) return;

    const dx = Math.abs(up.xNorm - start.xNorm);
    const dy = Math.abs(up.yNorm - start.yNorm);
    const duration = Math.max(60, Math.min(2000, Date.now() - start.time));

    if (dx < 0.025 && dy < 0.025 && duration < 450) {
      sendInputToTargets(targets, { type: 'tap', xNorm: up.xNorm, yNorm: up.yNorm }, 'Tap');
    } else {
      sendInputToTargets(
        targets,
        {
          type: 'swipe',
          xNorm: start.xNorm,
          yNorm: start.yNorm,
          x2Norm: up.xNorm,
          y2Norm: up.yNorm,
          duration,
        },
        'Swipe'
      );
    }
  });

  wrapEl.addEventListener(
    'wheel',
    (e) => {
      const targets = getTargetsFn();
      if (!targets || targets.length === 0) return;
      e.preventDefault();
      if (wheelLock) return;
      wheelLock = true;
      setTimeout(() => (wheelLock = false), 220);
      const down = e.deltaY > 0;
      sendInputToTargets(
        targets,
        {
          type: 'swipe',
          xNorm: 0.5,
          yNorm: down ? 0.72 : 0.28,
          x2Norm: 0.5,
          y2Norm: down ? 0.28 : 0.72,
          duration: 190,
        },
        down ? 'Scroll Down' : 'Scroll Up'
      );
    },
    { passive: false }
  );
}

async function sendInputToTargets(targets, body, label) {
  try {
    const res = await fetch('api/sync/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, targets }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Input failed');
    if (targets.length > 1 || body.type === 'text') {
      logResults(targets.length > 1 ? `Sync ${label}` : label, data.results || []);
    }
  } catch (err) {
    log(`خطا در ${label}: ${err.message}`, 'err');
  }
}

// ============================================================================
// Single-Row Colored Icon Badges Rendering (with hover tooltips!)
// ============================================================================
function iconTag(iconId, colorClass, text, title) {
  return `<span class="field-tag ${colorClass}" title="${title}"><svg class="ic"><use href="#${iconId}"/></svg>${text}</span>`;
}

function renderCardFieldsHtml(d) {
  const tags = [];
  const f = state.enabledFields;
  if (f.has('status')) {
    const online = d.state === 'device';
    tags.push(iconTag(online ? 'ic-check' : 'ic-x', online ? 'ft-green' : 'ft-pink', '', `Status: ${online ? 'Online' : d.state}`));
  }
  if (f.has('batteryLevel') && d.battery != null) {
    tags.push(iconTag('ic-battery', d.battery <= 20 ? 'ft-pink' : 'ft-green', `${d.battery}%`, `Battery Level: ${d.battery}%`));
  }
  if (f.has('os') && d.androidVersion) {
    tags.push(iconTag('ic-android', 'ft-teal', d.androidVersion, `OS: Android ${d.androidVersion}`));
  }
  if (f.has('network') && d.network) {
    tags.push(iconTag('ic-wifi', 'ft-cyan', d.network === 'No Wi-Fi IP' ? '—' : d.network, `Local IP: ${d.network}`));
  }
  if (f.has('publicIp') && d.publicIp) {
    tags.push(iconTag('ic-globe', 'ft-green', d.publicIp, `Public IP (Real): ${d.publicIp}`));
  }
  if (f.has('model') && d.model) {
    tags.push(iconTag('ic-devices', 'ft-blue', d.model, `Model: ${d.model}`));
  }
  if (f.has('serial')) {
    tags.push(iconTag('ic-hash', 'ft-purple', d.serial, `Serial: ${d.serial}`));
  }
  if (f.has('batteryTemp') && d.batteryTemp) {
    tags.push(iconTag('ic-temp', 'ft-orange', d.batteryTemp, `Battery Temp: ${d.batteryTemp}`));
  }
  if (f.has('batteryHealth') && d.batteryHealth) {
    tags.push(iconTag('ic-heart', 'ft-pink', d.batteryHealth, `Battery Health: ${d.batteryHealth}`));
  }
  if (f.has('batteryStatus') && d.batteryStatus) {
    tags.push(iconTag('ic-bulb', 'ft-amber', d.batteryStatus, `Battery Status: ${d.batteryStatus}`));
  }
  if (f.has('screen') && d.screen) {
    tags.push(iconTag('ic-screen', 'ft-blue', d.screen, `Screen: ${d.screen}`));
  }
  if (f.has('cpuPlatform') && d.cpuPlatform) {
    tags.push(iconTag('ic-cpu', 'ft-purple', d.cpuPlatform, `CPU: ${d.cpuPlatform}`));
  }
  if (f.has('abi') && d.abi) {
    tags.push(iconTag('ic-cpu', 'ft-cyan', d.abi, `ABI: ${d.abi}`));
  }
  if (f.has('sdk') && d.sdk) {
    tags.push(iconTag('ic-android', 'ft-teal', `SDK ${d.sdk}`, `SDK: ${d.sdk}`));
  }
  if (f.has('product') && d.product) {
    tags.push(iconTag('ic-devices', 'ft-blue', d.product, `Product: ${d.product}`));
  }
  if (f.has('manufacturer') && d.manufacturer) {
    tags.push(iconTag('ic-devices', 'ft-purple', d.manufacturer, `Manufacturer: ${d.manufacturer}`));
  }
  if (f.has('carrier') && d.carrier) {
    tags.push(iconTag('ic-antenna', 'ft-orange', d.carrier, `Carrier: ${d.carrier}`));
  }
  if (f.has('notes') && d.notes) {
    tags.push(iconTag('ic-note', 'ft-amber', d.notes, `Notes: ${d.notes}`));
  }

  if (tags.length === 0) return '';
  return `<div class="card-fields">${tags.join('')}</div>`;
}

// ============================================================================
// Device Loading & Rendering
// ============================================================================
async function fetchDevices(silent = false, refreshIp = false) {
  try {
    const res = await fetch(refreshIp ? 'api/devices?refreshIp=1' : 'api/devices');
    const data = await res.json();
    const list = data.devices || [];

    const prevKnown = new Set(state.devices.map((d) => d.serial));
    for (const d of list) {
      if (d.state === 'device' && !prevKnown.has(d.serial)) {
        state.selected.add(d.serial);
      }
    }

    const oldSig = state.devices
      .map((d) => `${d.serial}:${d.state}:${d.number}:${d.label}:${d.notes}:${d.battery}:${d.network}:${d.publicIp}`)
      .join('|');
    const newSig = list
      .map((d) => `${d.serial}:${d.state}:${d.number}:${d.label}:${d.notes}:${d.battery}:${d.network}:${d.publicIp}`)
      .join('|');

    state.devices = list;
    const online = list.filter((d) => d.state === 'device');
    if (!state.masterSerial || !online.some((d) => d.serial === state.masterSerial)) {
      state.masterSerial = online[0]?.serial || null;
    }

    if (!silent || oldSig !== newSig) {
      renderDevicesGrid();
      renderMasterOptions();
      renderSlavesPreview();
      updateMasterStream();
    }
    updateBadges();
  } catch (err) {
    if (!silent) log(`خطا در دریافت دستگاه‌ها: ${err.message}`, 'err');
  }
}

function renderDevicesGrid() {
  detachAllCanvasesIn(devicesGrid);

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.devices.filter((d) => {
    const isOnline = d.state === 'device';
    if (isOnline && !state.showOnline) return false;
    if (!isOnline && !state.showOffline) return false;
    if (!q) return true;
    return (
      String(d.number).includes(q) ||
      d.serial.toLowerCase().includes(q) ||
      (d.model || '').toLowerCase().includes(q) ||
      (d.label || '').toLowerCase().includes(q) ||
      (d.notes || '').toLowerCase().includes(q)
    );
  });

  if (filtered.length === 0) {
    devicesGrid.innerHTML = '';
    emptyDevices.classList.remove('hidden');
    return;
  }
  emptyDevices.classList.add('hidden');

  devicesGrid.innerHTML = filtered
    .map((d) => {
      const checked = state.selected.has(d.serial) ? 'checked' : '';
      const selClass = state.selected.has(d.serial) ? 'selected' : '';
      const isOnline = d.state === 'device';
      const displayName = getDeviceDisplayName(d);

      return `
        <div class="device-card ${selClass} ${isOnline ? '' : 'offline-card'}" data-serial="${d.serial}">
          <div class="card-head">
            <div class="card-title-wrap">
              <input type="checkbox" class="device-cb" data-serial="${d.serial}" ${checked} ${isOnline ? '' : 'disabled'} />
              <span class="num-badge">#${d.number}</span>
              <div class="dev-meta">
                <div class="dev-name" title="${displayName}">${displayName}</div>
              </div>
            </div>
            <button class="icon-btn edit-label-btn" data-serial="${d.serial}" title="ویرایش شماره، نام و یادداشت">
              <svg class="ic"><use href="#ic-edit"/></svg>
            </button>
          </div>

          ${renderCardFieldsHtml(d)}

          ${isOnline ? `<div class="dev-stats-bar ${state.sysStatsEnabled ? '' : 'hidden'}" data-stats-serial="${d.serial}">
            <div class="stat-mini"><span class="cpu-val">CPU —%</span><div class="stat-meter"><div class="stat-fill-cpu" style="width:0%"></div></div></div>
            <div class="stat-mini"><span class="ram-val">RAM —%</span><div class="stat-meter"><div class="stat-fill-ram" style="width:0%"></div></div></div>
          </div>` : ''}

          <div class="interactive-screen card-screen" data-serial="${d.serial}">
            ${isOnline ? `<canvas data-stream-serial="${d.serial}"></canvas><div class="touch-dot hidden"></div>` : `<div class="offline-overlay">${t('offlineDevice')}<br/><span style="font-size:10px;font-weight:400">${d.serial}</span></div>`}
          </div>

          <div class="card-nav">
            <div class="btn-group">
              <button class="btn btn-secondary btn-xs card-key" data-serial="${d.serial}" data-key="4" title="Back" ${isOnline ? '' : 'disabled'}><svg class="ic"><use href="#ic-back"/></svg></button>
              <button class="btn btn-secondary btn-xs card-key" data-serial="${d.serial}" data-key="3" title="Home" ${isOnline ? '' : 'disabled'}><svg class="ic"><use href="#ic-home"/></svg></button>
              <button class="btn btn-secondary btn-xs card-key" data-serial="${d.serial}" data-key="187" title="Recents" ${isOnline ? '' : 'disabled'}><svg class="ic"><use href="#ic-recents"/></svg></button>
              <button class="btn btn-secondary btn-xs card-wake" data-serial="${d.serial}" title="روشن کردن صفحه" ${isOnline ? '' : 'disabled'}><svg class="ic"><use href="#ic-sun"/></svg></button>
            </div>
            <div class="btn-group">
              <button class="btn btn-secondary btn-xs card-master" data-serial="${d.serial}" title="انتخاب به عنوان مادر" ${isOnline ? '' : 'disabled'}><svg class="ic"><use href="#ic-crown"/></svg></button>
              <button class="btn btn-primary btn-xs card-zoom" data-serial="${d.serial}" title="بزرگنمایی تعاملی" ${isOnline ? '' : 'disabled'}><svg class="ic"><use href="#ic-zoom"/></svg></button>
            </div>
          </div>
          <div class="resize-handle" title="بکشید تا سایز همه اسکرین‌ها تغییر کند"></div>
        </div>
      `;
    })
    .join('');

  // Attach live WebSocket canvases & direct interactive touch
  devicesGrid.querySelectorAll('.card-screen').forEach((screenEl) => {
    const serial = screenEl.dataset.serial;
    const canvasEl = screenEl.querySelector('canvas');
    const dotEl = screenEl.querySelector('.touch-dot');
    const dev = state.devices.find((d) => d.serial === serial);
    if (dev && dev.state === 'device' && canvasEl) {
      attachCanvasToStream(serial, canvasEl);
      attachInteractiveScreen(screenEl, canvasEl, dotEl, () => [serial]);
    }
  });

  // Wire manual drag-to-resize on ANY card corner (updates ALL cards!)
  devicesGrid.querySelectorAll('.resize-handle').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const card = handle.closest('.device-card');
      const startX = e.clientX;
      const startWidth = card.getBoundingClientRect().width;
      const onMove = (ev) => {
        const isRtl = document.documentElement.dir === 'rtl';
        const delta = isRtl ? startX - ev.clientX : ev.clientX - startX;
        const nextWidth = Math.max(140, Math.min(580, Math.round(startWidth + delta)));
        setCardSize(nextWidth);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  });

  devicesGrid.querySelectorAll('.device-cb').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      const serial = e.target.dataset.serial;
      if (e.target.checked) state.selected.add(serial);
      else state.selected.delete(serial);
      e.target.closest('.device-card').classList.toggle('selected', e.target.checked);
      updateBadges();
      renderSlavesPreview();
    });
  });

  devicesGrid.querySelectorAll('.card-key').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendInputToTargets([btn.dataset.serial], { type: 'keyevent', keycode: btn.dataset.key }, `Key ${btn.dataset.key}`);
    });
  });

  devicesGrid.querySelectorAll('.card-wake').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendInputToTargets([btn.dataset.serial], { type: 'keyevent', keycode: 'KEYCODE_WAKEUP' }, 'Wake');
    });
  });

  devicesGrid.querySelectorAll('.card-zoom').forEach((btn) => {
    btn.addEventListener('click', () => openZoomModal(btn.dataset.serial));
  });

  devicesGrid.querySelectorAll('.card-master').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.masterSerial = btn.dataset.serial;
      switchView('master');
      renderMasterOptions();
      updateMasterStream();
      renderSlavesPreview();
      updateBadges();
    });
  });

  devicesGrid.querySelectorAll('.edit-label-btn').forEach((btn) => {
    btn.addEventListener('click', () => openEditLabelModal(btn.dataset.serial));
  });
}

function renderMasterOptions() {
  const online = state.devices.filter((d) => d.state === 'device');
  masterSelect.innerHTML = online
    .map(
      (d) =>
        `<option value="${d.serial}" ${d.serial === state.masterSerial ? 'selected' : ''}>#${d.number} ${getDeviceDisplayName(d)} (${d.serial})</option>`
    )
    .join('');
}

let currentMasterStreamSerial = null;
function updateMasterStream() {
  if (currentMasterStreamSerial) {
    detachCanvasFromStream(currentMasterStreamSerial, masterCanvas);
    currentMasterStreamSerial = null;
  }
  if (state.activeView === 'master' && state.masterSerial) {
    currentMasterStreamSerial = state.masterSerial;
    attachCanvasToStream(state.masterSerial, masterCanvas);
  }
}

function renderSlavesPreview() {
  detachAllCanvasesIn(slavesGrid);
  if (state.activeView !== 'master') {
    slavesGrid.innerHTML = '';
    return;
  }
  const slaves = getSelectedSerials().filter((s) => s !== state.masterSerial);
  if (slaves.length === 0) {
    slavesGrid.innerHTML = `<div class="hint">${t('noSlaves')}</div>`;
    return;
  }
  slavesGrid.innerHTML = slaves
    .map((serial) => {
      const dev = state.devices.find((d) => d.serial === serial);
      return `
        <div class="slave-card">
          <div class="slave-head">
            <span class="num-badge">#${dev?.number || ''}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${getDeviceDisplayName(dev)}</span>
          </div>
          <canvas data-stream-serial="${serial}"></canvas>
        </div>
      `;
    })
    .join('');

  slavesGrid.querySelectorAll('canvas[data-stream-serial]').forEach((c) => {
    attachCanvasToStream(c.dataset.streamSerial, c);
  });
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.mode-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });
  document.querySelectorAll('.view-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `view-${viewName}`);
  });
  updateMasterStream();
  renderSlavesPreview();
}

// ============================================================================
// Device Inspector Modal (Live Screen, File Explorer, Device Info, Logs)
// ============================================================================
const zoomModal = document.getElementById('zoomModal');
const zoomCanvas = document.getElementById('zoomCanvas');
const zoomScreenWrap = document.getElementById('zoomScreenWrap');
const zoomTouchDot = document.getElementById('zoomTouchDot');
const zoomTextInput = document.getElementById('zoomTextInput');
let logsAutoTimer = null;
let currentFilesPath = '/sdcard';

attachInteractiveScreen(zoomScreenWrap, zoomCanvas, zoomTouchDot, () =>
  state.zoomSerial ? [state.zoomSerial] : []
);

function switchInspectorTab(tabName) {
  document.querySelectorAll('.itab').forEach((b) => b.classList.toggle('active', b.dataset.itab === tabName));
  document.querySelectorAll('.itab-panel').forEach((p) => p.classList.toggle('active', p.id === `itab-${tabName}`));
  if (tabName === 'files') loadDeviceFiles(currentFilesPath);
  if (tabName === 'info') loadDeviceInfo();
  if (tabName === 'logs') loadDeviceLogs();
}

document.querySelectorAll('.itab').forEach((btn) => {
  btn.addEventListener('click', () => switchInspectorTab(btn.dataset.itab));
});

function openZoomModal(serial) {
  if (state.zoomSerial) detachCanvasFromStream(state.zoomSerial, zoomCanvas);
  state.zoomSerial = serial;
  currentFilesPath = '/sdcard';
  document.getElementById('filesPathInput').value = '/sdcard';
  const dev = state.devices.find((d) => d.serial === serial);
  document.getElementById('zoomTitle').textContent = `#${dev?.number || ''} ${getDeviceDisplayName(dev)} (${serial})`;
  attachCanvasToStream(serial, zoomCanvas);
  switchInspectorTab('screen');
  zoomModal.classList.remove('hidden');
}

function closeZoomModal() {
  if (state.zoomSerial) detachCanvasFromStream(state.zoomSerial, zoomCanvas);
  if (logsAutoTimer) { clearInterval(logsAutoTimer); logsAutoTimer = null; }
  document.getElementById('logsAutoCheck').checked = false;
  state.zoomSerial = null;
  zoomModal.classList.add('hidden');
}

// --- File Explorer ---
async function loadDeviceFiles(dirPath) {
  if (!state.zoomSerial) return;
  currentFilesPath = dirPath || '/sdcard';
  document.getElementById('filesPathInput').value = currentFilesPath;
  const listEl = document.getElementById('filesList');
  listEl.innerHTML = `<div style="padding:16px;color:var(--muted)">Loading...</div>`;
  try {
    const res = await fetch(`api/files/list/${encodeURIComponent(state.zoomSerial)}?path=${encodeURIComponent(currentFilesPath)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    const entries = data.entries || [];
    if (entries.length === 0) {
      listEl.innerHTML = `<div style="padding:16px;color:var(--muted)">${t('filesEmpty')}</div>`;
      return;
    }
    listEl.innerHTML = entries
      .map((e) => {
        const sizeStr = e.isDir ? 'DIR' : e.size > 1048576 ? `${(e.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(e.size / 1024))} KB`;
        return `
          <div class="file-row">
            <div class="file-name ${e.isDir ? 'is-dir' : ''}" data-path="${e.fullPath}" data-dir="${e.isDir ? '1' : '0'}">
              <svg class="ic"><use href="#${e.isDir ? 'ic-folder' : 'ic-file'}"/></svg>
              <span>${e.name}</span>
            </div>
            <span class="file-meta">${sizeStr}</span>
            <div class="btn-group">
              ${e.isDir ? '' : `<a class="btn btn-secondary btn-xs" href="api/files/download/${encodeURIComponent(state.zoomSerial)}?path=${encodeURIComponent(e.fullPath)}" download="${e.name}"><svg class="ic"><use href="#ic-download"/></svg></a>`}
              <button class="btn btn-danger-soft btn-xs file-del-btn" data-path="${e.fullPath}"><svg class="ic"><use href="#ic-trash"/></svg></button>
            </div>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('.file-name[data-dir="1"]').forEach((el) => {
      el.addEventListener('click', () => loadDeviceFiles(el.dataset.path));
    });
    listEl.querySelectorAll('.file-del-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const p = btn.dataset.path;
        if (!confirm(t('deleteFileConfirm', { path: p }))) return;
        try {
          const r = await fetch(`api/files/delete/${encodeURIComponent(state.zoomSerial)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ remotePath: p }),
          });
          if (!r.ok) throw new Error('Delete failed');
          showToast(t('fileDeleted', { path: p }), '', 'success', 3000);
          loadDeviceFiles(currentFilesPath);
        } catch (err) {
          showToast('Error', err.message, 'error');
        }
      });
    });
  } catch (err) {
    listEl.innerHTML = `<div style="padding:16px;color:#ef4444">${err.message}</div>`;
  }
}

document.getElementById('filesUpBtn').addEventListener('click', () => {
  const parts = currentFilesPath.replace(/\/+$/, '').split('/').filter(Boolean);
  parts.pop();
  loadDeviceFiles('/' + parts.join('/'));
});
document.getElementById('filesRefreshBtn').addEventListener('click', () => {
  loadDeviceFiles(document.getElementById('filesPathInput').value.trim() || '/sdcard');
});
document.getElementById('filesPathInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loadDeviceFiles(e.target.value.trim() || '/sdcard');
});
document.getElementById('filesUploadInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file || !state.zoomSerial) return;
  const toast = showToast(`Uploading ${file.name}...`, currentFilesPath, 'info', 0);
  try {
    const res = await fetch(`api/files/upload/${encodeURIComponent(state.zoomSerial)}`, {
      method: 'POST',
      headers: {
        'X-Filename': encodeURIComponent(file.name),
        'X-Remote-Dir': encodeURIComponent(currentFilesPath),
      },
      body: file,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    toast.update(t('fileUploaded', { path: data.remotePath }), '', 'success', 3500);
    loadDeviceFiles(currentFilesPath);
  } catch (err) {
    toast.update('Upload failed', err.message, 'error', 5000);
  } finally {
    e.target.value = '';
  }
});

// --- Device Info ---
async function loadDeviceInfo() {
  if (!state.zoomSerial) return;
  const grid = document.getElementById('deviceInfoGrid');
  grid.innerHTML = `<div style="color:var(--muted)">Loading...</div>`;
  try {
    const res = await fetch(`api/device-info/${encodeURIComponent(state.zoomSerial)}`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error);
    const items = [
      ['Serial', d.serial],
      ['Model', d.model],
      ['Product', d.product],
      ['Manufacturer', d.manufacturer],
      ['Android OS', d.androidVersion ? `Android ${d.androidVersion} (SDK ${d.sdk})` : '—'],
      ['Screen', d.screen],
      ['ABI / CPU', `${d.abi || '—'} / ${d.cpuPlatform || '—'}`],
      ['Local Wi-Fi IP', d.network],
      ['Public IP (Real)', d.publicIp],
      ['Battery', d.battery != null ? `${d.battery}% (${d.batteryStatus || ''} • ${d.batteryHealth || ''} • ${d.batteryTemp || ''})` : '—'],
      ['Carrier', d.carrier || '—'],
      ['Notes', d.notes || '—'],
      ['Build Fingerprint', d.fingerprint || '—'],
      ['Storage (/data)', d.storage || '—'],
      ['Memory (/proc/meminfo)', d.memory || '—'],
    ];
    grid.innerHTML = items
      .map(([k, v]) => `<div class="info-card"><div class="info-key">${k}</div><div class="info-val">${v}</div></div>`)
      .join('');
  } catch (err) {
    grid.innerHTML = `<div style="color:#ef4444">${err.message}</div>`;
  }
}

// --- Live Logs (Logcat) ---
let rawLogsCache = '';
function renderFilteredLogs() {
  const kw = document.getElementById('logsFilterInput').value.trim().toLowerCase();
  const out = document.getElementById('logsOutput');
  if (!kw) {
    out.textContent = rawLogsCache;
  } else {
    out.textContent = rawLogsCache
      .split(/\r?\n/)
      .filter((l) => l.toLowerCase().includes(kw))
      .join('\n');
  }
  out.scrollTop = out.scrollHeight;
}

async function loadDeviceLogs(clear = false) {
  if (!state.zoomSerial) return;
  const level = document.getElementById('logsLevelSelect').value;
  try {
    const res = await fetch(`api/logs/${encodeURIComponent(state.zoomSerial)}?level=${level}&lines=200${clear ? '&clear=1' : ''}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    rawLogsCache = data.logs || '';
    renderFilteredLogs();
  } catch (err) {
    document.getElementById('logsOutput').textContent = `Error: ${err.message}`;
  }
}

document.getElementById('logsRefreshBtn').addEventListener('click', () => loadDeviceLogs(false));
document.getElementById('logsClearBtn').addEventListener('click', () => loadDeviceLogs(true));
document.getElementById('logsLevelSelect').addEventListener('change', () => loadDeviceLogs(false));
document.getElementById('logsFilterInput').addEventListener('input', renderFilteredLogs);
document.getElementById('logsAutoCheck').addEventListener('change', (e) => {
  if (logsAutoTimer) { clearInterval(logsAutoTimer); logsAutoTimer = null; }
  if (e.target.checked) {
    loadDeviceLogs(false);
    logsAutoTimer = setInterval(() => loadDeviceLogs(false), 2500);
  }
});

// --- Help, Donate & First-Run Welcome Modals ---
const helpModal = document.getElementById('helpModal');
document.getElementById('openHelpBtn').addEventListener('click', () => helpModal.classList.remove('hidden'));
document.getElementById('helpCloseBtn').addEventListener('click', () => helpModal.classList.add('hidden'));
document.getElementById('helpBackdrop').addEventListener('click', () => helpModal.classList.add('hidden'));

const donateModal = document.getElementById('donateModal');
document.getElementById('openDonateBtn').addEventListener('click', () => donateModal.classList.remove('hidden'));
document.getElementById('donateCloseBtn').addEventListener('click', () => donateModal.classList.add('hidden'));
document.getElementById('donateBackdrop').addEventListener('click', () => donateModal.classList.add('hidden'));
document.querySelectorAll('.copy-wallet-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(btn.dataset.addr);
      showToast(t('copiedToast'), btn.dataset.addr, 'success', 3500);
    } catch {
      showToast('Copy', btn.dataset.addr, 'info', 4000);
    }
  });
});

const welcomeModal = document.getElementById('welcomeModal');
if (localStorage.getItem('af_welcomed') !== '1') {
  welcomeModal.classList.remove('hidden');
}
document.querySelectorAll('.welcome-lang-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    window.applyLang(btn.dataset.lang);
    document.querySelectorAll('.welcome-lang-btn').forEach((b) => {
      b.className = `btn btn-xs welcome-lang-btn ${b.dataset.lang === btn.dataset.lang ? 'btn-primary' : 'btn-secondary'}`;
    });
  });
});
document.querySelectorAll('.welcome-theme-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyTheme(btn.dataset.themeVal);
    document.querySelectorAll('.welcome-theme-btn').forEach((b) => {
      b.className = `btn btn-xs welcome-theme-btn ${b.dataset.themeVal === btn.dataset.themeVal ? 'btn-primary' : 'btn-secondary'}`;
    });
  });
});
document.getElementById('welcomeStartBtn').addEventListener('click', () => {
  localStorage.setItem('af_welcomed', '1');
  welcomeModal.classList.add('hidden');
});

document.getElementById('zoomCloseBtn').addEventListener('click', closeZoomModal);
document.getElementById('zoomBackdrop').addEventListener('click', closeZoomModal);
document.getElementById('zoomWakeBtn').addEventListener('click', () => {
  if (!state.zoomSerial) return;
  sendInputToTargets([state.zoomSerial], { type: 'keyevent', keycode: 'KEYCODE_WAKEUP' }, 'Wake');
});
document.getElementById('zoomMakeMasterBtn').addEventListener('click', () => {
  if (!state.zoomSerial) return;
  state.masterSerial = state.zoomSerial;
  closeZoomModal();
  switchView('master');
  renderMasterOptions();
  updateMasterStream();
  renderSlavesPreview();
  updateBadges();
});
document.querySelectorAll('[data-zoom-key]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!state.zoomSerial) return;
    sendInputToTargets([state.zoomSerial], { type: 'keyevent', keycode: btn.dataset.zoomKey }, `Key ${btn.dataset.zoomKey}`);
  });
});

function sendZoomText() {
  if (!state.zoomSerial || !zoomTextInput.value) return;
  sendInputToTargets([state.zoomSerial], { type: 'text', text: zoomTextInput.value }, 'Text');
  zoomTextInput.value = '';
}
document.getElementById('zoomTextBtn').addEventListener('click', sendZoomText);
zoomTextInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendZoomText();
});

// ============================================================================
// Edit Device Label & Notes Modal
// ============================================================================
const editLabelModal = document.getElementById('editLabelModal');
const editNumInput = document.getElementById('editNumInput');
const editNameInput = document.getElementById('editNameInput');
const editNotesInput = document.getElementById('editNotesInput');

function openEditLabelModal(serial) {
  state.editLabelSerial = serial;
  const dev = state.devices.find((d) => d.serial === serial);
  editNumInput.value = dev?.number || 1;
  editNameInput.value = dev?.label || '';
  editNotesInput.value = dev?.notes || '';
  editLabelModal.classList.remove('hidden');
  editNameInput.focus();
}

function closeEditLabelModal() {
  state.editLabelSerial = null;
  editLabelModal.classList.add('hidden');
}

document.getElementById('editLabelCloseBtn').addEventListener('click', closeEditLabelModal);
document.getElementById('editLabelBackdrop').addEventListener('click', closeEditLabelModal);
document.getElementById('saveLabelBtn').addEventListener('click', async () => {
  if (!state.editLabelSerial) return;
  try {
    const res = await fetch(`api/devices/${encodeURIComponent(state.editLabelSerial)}/label`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        number: Number(editNumInput.value),
        label: editNameInput.value.trim(),
        notes: editNotesInput.value.trim(),
      }),
    });
    if (!res.ok) throw new Error('Save failed');
    closeEditLabelModal();
    await fetchDevices();
    log(t('savedDetails'), 'ok');
    showToast(t('savedDetails'), '', 'success', 3000);
  } catch (err) {
    log(`Error: ${err.message}`, 'err');
  }
});

// ============================================================================
// STF-Style Display Fields Selector Modal
// ============================================================================
const fieldsModal = document.getElementById('fieldsModal');
const fieldsChecklist = document.getElementById('fieldsChecklist');

function renderFieldsChecklist() {
  fieldsChecklist.innerHTML = ALL_FIELDS.map(
    (f) => `
      <label class="field-check-item">
        <input type="checkbox" data-field-key="${f.key}" ${state.enabledFields.has(f.key) ? 'checked' : ''} />
        <span>${f.label}</span>
      </label>
    `
  ).join('');

  fieldsChecklist.querySelectorAll('input[data-field-key]').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      const k = e.target.dataset.fieldKey;
      if (e.target.checked) state.enabledFields.add(k);
      else state.enabledFields.delete(k);
      localStorage.setItem('af_enabled_fields', JSON.stringify(Array.from(state.enabledFields)));
      renderDevicesGrid();
    });
  });
}

document.getElementById('openFieldsBtn').addEventListener('click', () => {
  renderFieldsChecklist();
  fieldsModal.classList.remove('hidden');
});
function closeFieldsModal() {
  fieldsModal.classList.add('hidden');
}
document.getElementById('fieldsCloseBtn').addEventListener('click', closeFieldsModal);
document.getElementById('fieldsBackdrop').addEventListener('click', closeFieldsModal);
document.getElementById('fieldsDoneBtn').addEventListener('click', closeFieldsModal);
document.getElementById('resetFieldsBtn').addEventListener('click', () => {
  state.enabledFields = new Set(ALL_FIELDS.filter((f) => f.defaultOn).map((f) => f.key));
  localStorage.setItem('af_enabled_fields', JSON.stringify(Array.from(state.enabledFields)));
  renderFieldsChecklist();
  renderDevicesGrid();
});

// ============================================================================
// Master Interactive Screen
// ============================================================================
attachInteractiveScreen(masterScreenWrap, masterCanvas, masterTouchDot, getSyncTargets);

document.querySelectorAll('[data-sync-key]').forEach((btn) => {
  btn.addEventListener('click', () => {
    sendInputToTargets(getSyncTargets(), { type: 'keyevent', keycode: btn.dataset.syncKey }, `Key ${btn.dataset.syncKey}`);
  });
});

const masterTextInput = document.getElementById('masterTextInput');
function submitMasterText() {
  if (!masterTextInput.value) return;
  sendInputToTargets(getSyncTargets(), { type: 'text', text: masterTextInput.value }, 'Text');
  masterTextInput.value = '';
}
document.getElementById('masterTextBtn').addEventListener('click', submitMasterText);
masterTextInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitMasterText();
});

// ============================================================================
// Bulk Actions & Events
// ============================================================================
async function runBulkAction(action, payload = {}, label = action) {
  const serials = getSelectedSerials();
  if (serials.length === 0) {
    showToast(t('noDeviceSelTitle'), t('noDeviceSelDesc'), 'warn');
    log(t('noDeviceSelDesc'), 'err');
    return null;
  }
  const toast = showToast(t('runningLabel', { label }), t('onDevicesCount', { n: serials.length }), 'info', 0);
  log(`${t('runningLabel', { label })} (${serials.length})`, 'info');
  try {
    const res = await fetch('api/bulk/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serials, action, payload }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');
    logResults(label, data.results || []);
    summarizeResultsToast(toast, label, data.results || []);
    if (action === 'pc_vpn_on' || action === 'pc_vpn_off' || action === 'wifi_connect') {
      setTimeout(() => fetchDevices(true, true), 1500);
    }
    return data;
  } catch (err) {
    log(`${label}: ${err.message}`, 'err');
    toast.update(t('doneErrTitle', { label }), err.message, 'error', 5500);
    return null;
  }
}

document.querySelectorAll('.stab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.stab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.stab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`stab-${btn.dataset.stab}`).classList.add('active');
  });
});

document.querySelectorAll('.mode-btn').forEach((b) => {
  b.addEventListener('click', () => switchView(b.dataset.view));
});
document.getElementById('toggleSidebarBtn').addEventListener('click', () => {
  bulkSidebar.classList.toggle('hidden');
});
document.getElementById('refreshDevicesBtn').addEventListener('click', () => {
  showToast(t('refreshingTitle'), t('refreshingDesc'), 'info', 2500);
  fetchDevices(false, true);
});

document.getElementById('selectAllBtn').addEventListener('click', () => {
  state.devices.forEach((d) => {
    if (d.state === 'device') state.selected.add(d.serial);
  });
  renderDevicesGrid();
  renderSlavesPreview();
  updateBadges();
});
document.getElementById('deselectAllBtn').addEventListener('click', () => {
  state.selected.clear();
  renderDevicesGrid();
  renderSlavesPreview();
  updateBadges();
});
document.getElementById('deviceSearch').addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderDevicesGrid();
});

// Online / Offline Filter Toggles & Reset Numbers
filterOnlineBtn.addEventListener('click', () => {
  state.showOnline = !state.showOnline;
  filterOnlineBtn.classList.toggle('active', state.showOnline);
  renderDevicesGrid();
});
filterOfflineBtn.addEventListener('click', () => {
  state.showOffline = !state.showOffline;
  filterOfflineBtn.classList.toggle('active', state.showOffline);
  renderDevicesGrid();
});

document.getElementById('resetNumbersBtn').addEventListener('click', async () => {
  if (!confirm(t('resetConfirm'))) return;
  try {
    const res = await fetch('api/devices/reset-numbers', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Reset failed');
    showToast(t('resetDoneTitle'), t('resetDoneDesc', { n: data.count }), 'success');
    await fetchDevices(false, false);
  } catch (err) {
    showToast('Error', err.message, 'error');
  }
});

function setCardSize(val) {
  const num = Math.max(140, Math.min(580, Number(val) || 245));
  cardSizeSlider.value = num;
  cardSizeInput.value = num;
  document.documentElement.style.setProperty('--card-width', `${num}px`);
  localStorage.setItem('af_card_size', String(num));
}
setCardSize(localStorage.getItem('af_card_size') || 245);
cardSizeSlider.addEventListener('input', (e) => setCardSize(e.target.value));
cardSizeInput.addEventListener('change', (e) => setCardSize(e.target.value));
document.querySelectorAll('.size-preset').forEach((btn) => {
  btn.addEventListener('click', () => setCardSize(btn.dataset.size));
});

masterSelect.addEventListener('change', (e) => {
  state.masterSerial = e.target.value;
  updateMasterStream();
  renderSlavesPreview();
  updateBadges();
});
syncEnabledCheck.addEventListener('change', updateBadges);

// PC / VPN Share Proxy + Telegram SOCKS5
document.getElementById('pcVpnOnBtn').addEventListener('click', () => {
  const port = Number(document.getElementById('vpnProxyPort').value) || 8888;
  runBulkAction('pc_vpn_on', { port }, `PC VPN (:${port})`);
});
document.getElementById('pcVpnOffBtn').addEventListener('click', () => {
  const port = Number(document.getElementById('vpnProxyPort').value) || 8888;
  runBulkAction('pc_vpn_off', { port }, 'Disable Proxy');
});
document.getElementById('telegramProxyBtn').addEventListener('click', () => {
  runBulkAction('telegram_proxy', { socksPort: 8889 }, 'Telegram SOCKS5');
});

document.querySelectorAll('[data-bulk]').forEach((btn) => {
  btn.addEventListener('click', () => runBulkAction(btn.dataset.bulk, {}, btn.dataset.bulk));
});
document.querySelectorAll('[data-key]').forEach((btn) => {
  btn.addEventListener('click', () => runBulkAction('keyevent', { keycode: btn.dataset.key }, `Key ${btn.dataset.key}`));
});

// Wi-Fi Scan & Connect
document.getElementById('wifiScanBtn').addEventListener('click', async () => {
  const serial = getSelectedSerials()[0] || state.masterSerial;
  if (!serial) return showToast(t('noDeviceSelTitle'), t('noDeviceSelDesc'), 'warn');
  log(t('scanningWifi'), 'info');
  try {
    const res = await fetch(`api/wifi/scan/${encodeURIComponent(serial)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    const sel = document.getElementById('wifiScanSelect');
    const nets = data.networks || [];
    sel.innerHTML =
      `<option value="">-- (${nets.length}) --</option>` +
      nets.map((n) => `<option value="${n}">${n}</option>`).join('');
    sel.classList.remove('hidden');
    log(t('wifiFound', { n: nets.length }), 'ok');
    showToast(t('wifiFound', { n: nets.length }), '', 'success', 3000);
  } catch (err) {
    log(`Wi-Fi scan: ${err.message}`, 'err');
  }
});
document.getElementById('wifiScanSelect').addEventListener('change', (e) => {
  if (e.target.value) document.getElementById('wifiSsid').value = e.target.value;
});

document.getElementById('wifiConnectBtn').addEventListener('click', () => {
  const ssid = document.getElementById('wifiSsid').value.trim();
  const password = document.getElementById('wifiPass').value;
  if (!ssid) return showToast(t('enterSsid'), '', 'warn');
  runBulkAction('wifi_connect', { ssid, password }, `Wi-Fi (${ssid})`);
});

const brightnessSlider = document.getElementById('brightnessSlider');
brightnessSlider.addEventListener('input', (e) => {
  document.getElementById('brightnessVal').textContent = e.target.value;
});
document.getElementById('applyBrightnessBtn').addEventListener('click', () => {
  runBulkAction('brightness', { value: Number(brightnessSlider.value) }, `Brightness ${brightnessSlider.value}`);
});

document.getElementById('rebootBtn').addEventListener('click', () => {
  if (confirm(t('rebootConfirm'))) {
    runBulkAction('reboot', {}, 'Reboot');
  }
});

document.getElementById('openUrlBtn').addEventListener('click', () => {
  const url = document.getElementById('openUrlInput').value.trim();
  if (!url) return showToast(t('enterUrl'), '', 'warn');
  runBulkAction('open_url', { url }, 'Open URL');
});

// APK Install
const apkFileInput = document.getElementById('apkFileInput');
apkFileInput.addEventListener('change', () => {
  const f = apkFileInput.files?.[0];
  document.getElementById('apkFileLabel').textContent = f
    ? `${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB)`
    : t('apkDrop');
});

document.getElementById('installApkBtn').addEventListener('click', async () => {
  const file = apkFileInput.files?.[0];
  const serials = getSelectedSerials();
  if (!file) return showToast(t('noApkTitle'), t('noApkDesc'), 'warn');
  if (serials.length === 0) return showToast(t('noDeviceSelTitle'), t('noDeviceSelDesc'), 'warn');

  const toast = showToast(t('installingApk', { name: file.name }), t('pleaseWait', { n: serials.length }), 'info', 0);
  log(`${t('installingApk', { name: file.name })} (${serials.length})`, 'info');
  try {
    const res = await fetch('api/bulk/install-apk', {
      method: 'POST',
      headers: {
        'X-Filename': encodeURIComponent(file.name),
        'X-Serials': serials.join(','),
      },
      body: file,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Install failed');
    logResults(`Install ${file.name}`, data.results || []);
    summarizeResultsToast(toast, `Install ${file.name}`, data.results || []);
  } catch (err) {
    log(`Install APK: ${err.message}`, 'err');
    toast.update(t('doneErrTitle', { label: file.name }), err.message, 'error', 6000);
  }
});

// Packages (includes Chrome & launchable system apps by default!)
document.getElementById('loadPackagesBtn').addEventListener('click', async () => {
  const serial = getSelectedSerials()[0] || state.masterSerial;
  if (!serial) return showToast(t('noDeviceSelTitle'), t('noDeviceSelDesc'), 'warn');
  const allMode = document.getElementById('allSystemAppsCheck').checked ? 'all' : 'launchable';
  try {
    const res = await fetch(`api/packages/${encodeURIComponent(serial)}?mode=${allMode}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    const dd = document.getElementById('packagesDropdown');
    dd.innerHTML =
      `<option value="">-- (${data.packages.length}) --</option>` +
      data.packages.map((p) => `<option value="${p}">${p}</option>`).join('');
    dd.classList.remove('hidden');
    log(t('appsLoaded', { n: data.packages.length }), 'ok');
    showToast(t('appsLoaded', { n: data.packages.length }), '', 'success', 3000);
  } catch (err) {
    log(`Apps list: ${err.message}`, 'err');
  }
});
document.getElementById('packagesDropdown').addEventListener('change', (e) => {
  if (e.target.value) document.getElementById('packageNameInput').value = e.target.value;
});
document.getElementById('launchAppBtn').addEventListener('click', () => {
  const packageName = document.getElementById('packageNameInput').value.trim();
  if (!packageName) return showToast(t('enterPkg'), '', 'warn');
  runBulkAction('launch_app', { packageName }, `Launch ${packageName}`);
});
document.getElementById('clearAppBtn').addEventListener('click', () => {
  const packageName = document.getElementById('packageNameInput').value.trim();
  if (!packageName) return showToast(t('enterPkg'), '', 'warn');
  runBulkAction('clear_app', { packageName }, `Clear ${packageName}`);
});
document.getElementById('uninstallAppBtn').addEventListener('click', () => {
  const packageName = document.getElementById('packageNameInput').value.trim();
  if (!packageName) return showToast(t('enterPkg'), '', 'warn');
  if (confirm(t('uninstallConfirm', { pkg: packageName }))) {
    runBulkAction('uninstall_app', { packageName }, `Uninstall ${packageName}`);
  }
});

// Clipboard
document.getElementById('sendClipPasteBtn').addEventListener('click', () => {
  const text = document.getElementById('bulkTextInput').value;
  if (!text) return showToast(t('enterText'), '', 'warn');
  runBulkAction('clipboard_paste', { text }, 'Copy + Paste');
});
document.getElementById('sendClipboardBtn').addEventListener('click', () => {
  const text = document.getElementById('bulkTextInput').value;
  if (!text) return showToast(t('enterText'), '', 'warn');
  runBulkAction('clipboard', { text }, 'Clipboard');
});
document.getElementById('sendTextBtn').addEventListener('click', () => {
  const text = document.getElementById('bulkTextInput').value;
  if (!text) return showToast(t('enterText'), '', 'warn');
  runBulkAction('text', { text }, 'Input Text');
});

// Screenshots
document.getElementById('bulkScreenshotBtn').addEventListener('click', async () => {
  const serials = getSelectedSerials();
  if (serials.length === 0) return showToast(t('noDeviceSelTitle'), t('noDeviceSelDesc'), 'warn');
  const toast = showToast(t('capturingShots'), t('onDevicesCount', { n: serials.length }), 'info', 0);
  log(`${t('capturingShots')} (${serials.length})`, 'info');
  try {
    const res = await fetch('api/bulk/screenshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serials }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    document.getElementById('screenshotGallery').innerHTML = (data.results || [])
      .filter((r) => r.ok)
      .map(
        (r) => `
          <div class="shot-item">
            <img src="${r.url.replace(/^\//, '')}" alt="${r.serial}" />
            <div style="font-size:10px; color:var(--muted)">${getDeviceLabelShort(r.serial)}</div>
            <a href="${r.url.replace(/^\//, '')}" download="${r.filename}">${t('downloadLbl')}</a>
          </div>
        `
      )
      .join('');
    logResults('Screenshot', data.results || []);
    summarizeResultsToast(toast, t('shotsLabel'), data.results || []);
  } catch (err) {
    log(`Screenshot: ${err.message}`, 'err');
    toast.update('Error', err.message, 'error', 5000);
  }
});

// ADB Shell
const adbShellInput = document.getElementById('adbShellInput');
function submitAdbShell() {
  const command = adbShellInput.value.trim();
  if (!command) return;
  runBulkAction('shell', { command }, `shell: ${command}`);
}
document.getElementById('runAdbShellBtn').addEventListener('click', submitAdbShell);
adbShellInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitAdbShell();
});
document.querySelectorAll('.chip[data-cmd]').forEach((chip) => {
  chip.addEventListener('click', () => {
    adbShellInput.value = chip.dataset.cmd;
    submitAdbShell();
  });
});

document.getElementById('clearLogBtn').addEventListener('click', () => {
  logOutput.innerHTML = '';
});

// Init
fetchDevices(false);
setInterval(() => fetchDevices(true), 15000);
