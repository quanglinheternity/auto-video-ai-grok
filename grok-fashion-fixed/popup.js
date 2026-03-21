'use strict';

// ─── STATE ───────────────────────────────────────────────────────────────────
let selectedFiles = [];
let queueItems = [];
let parseMode = 'blank';   // 'blank' | 'line'
let isRunning = false;
let currentMode = 'frame-video'; // default mode

const MODE_INFO = {
  'text-video': { icon: '🪄', text: 'Nhập prompt → Grok tạo video từ văn bản' },
  'frame-video': { icon: '🎬', text: 'Upload ảnh frame → Grok tạo video từ ảnh của bạn' },
  'text-image': { icon: '⭐', text: 'Nhập prompt → Grok tạo ảnh từ văn bản' },
  'image-image': { icon: '🖼️', text: 'Upload ảnh gốc → Grok biến đổi theo prompt của bạn' },
};

// Modes that require image upload
const NEEDS_IMAGE = new Set(['frame-video', 'image-image']);

const DEFAULT_SETTINGS = {
  qty: 3, aspect: '9:16', duration: '6s', quality: '480p',
  imgQty: 4, imgFormat: 'jpg',
  upscale: true, skipHD: true,
  folder: 'GrokFashion', naming: 'index',
  videoBtn: 'vi', upscaleLabel: 'vi',
  moreBtn: 'vi', skipBtn: 'vi'
};

// ─── HELPERS ─────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const log = (text, level = 'info') => {
  const box = $('logBox');
  const line = document.createElement('div');
  line.className = 'log-' + level;
  line.textContent = text;
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
};
const setProg = pct => { $('progBar').style.width = pct + '%'; };
const setPill = (text, cls = '') => {
  const p = $('statusPill');
  p.textContent = text;
  p.className = 'status-pill ' + cls;
};

// ─── BOOT ────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  loadSettings();
  bindTabs();
  bindModes();
  bindParseMode();
  bindDelay();
  bindDropZone();
  bindPromptArea();
  bindButtons();
  bindMessages();
  bindTabChecker();
  bindLangSync();
});

// ─── TAB CHECKER (works in both popup & side panel) ──────────────────────────
function bindTabChecker() {
  checkTab();

  // Listen for tab changes
  try {
    chrome.tabs.onUpdated.addListener(() => checkTab());
    chrome.tabs.onActivated.addListener(() => checkTab());
  } catch (e) { }

  $('btnGoGrok').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://grok.com/imagine' });
  });
}

async function checkTab() {
  try {
    const tabs = await chrome.tabs.query({ url: '*://grok.com/imagine*' });
    const isGrok = tabs.length > 0;
    $('tabOverlay').classList.toggle('active', !isGrok);
  } catch (e) { }
}

// ─── LANG SYNC ───────────────────────────────────────────────────────────────
function bindLangSync() {
  $('langSel').addEventListener('change', (e) => {
    const lang = e.target.value;
    // Auto-sync Grok UI language selects in Settings
    const map = { vi: 'vi', en: 'en' };
    ['sVideoBtn', 'sUpscaleLabel', 'sMoreBtn', 'sSkipBtn'].forEach(id => {
      const sel = $(id);
      if (sel) sel.value = map[lang];
    });
  });
}

// ─── TABS ────────────────────────────────────────────────────────────────────
function bindTabs() {
  $('tabControl').addEventListener('click', () => switchTab('control'));
  $('tabSetting').addEventListener('click', () => switchTab('setting'));
}

function switchTab(name) {
  ['control', 'setting'].forEach(n => {
    const tabId = 'tab' + n.charAt(0).toUpperCase() + n.slice(1);
    $(tabId).classList.toggle('active', n === name);
    $('panel-' + n).classList.toggle('active', n === name);
  });
}

// ─── MODES ───────────────────────────────────────────────────────────────────
function bindModes() {
  ['btnTextVideo', 'btnFrameVideo', 'btnTextImage', 'btnImageImage'].forEach(id => {
    $(id).addEventListener('click', () => {
      const mode = $(id).dataset.mode;
      setMode(mode);
    });
  });
}

function setMode(mode) {
  currentMode = mode;

  // Update button active states
  ['btnTextVideo', 'btnFrameVideo', 'btnTextImage', 'btnImageImage'].forEach(id => {
    $(id).classList.toggle('active', $(id).dataset.mode === mode);
  });

  // Update banner
  const info = MODE_INFO[mode] || {};
  $('modeBannerIcon').textContent = info.icon || '';
  $('modeBannerText').textContent = info.text || '';
  $('modeBanner').classList.add('show');

  // Show/hide drop zone based on mode
  const wrap = $('dropZoneWrap');
  if (NEEDS_IMAGE.has(mode)) {
    wrap.style.display = 'block';
  } else {
    wrap.style.display = 'none';
    // Clear files when switching away from image modes
    selectedFiles = [];
    renderDropZone();
  }

  // Save mode
  chrome.storage.local.set({ grokMode: mode });
}

// ─── PARSE MODE ──────────────────────────────────────────────────────────────
function bindParseMode() {
  $('pmBlank').addEventListener('click', () => setParseMode('blank'));
  $('pmLine').addEventListener('click', () => setParseMode('line'));
}

function setParseMode(mode) {
  parseMode = mode;
  $('pmBlank').classList.toggle('active', mode === 'blank');
  $('pmLine').classList.toggle('active', mode === 'line');
  countPrompts();
}

// ─── PROMPT AREA ─────────────────────────────────────────────────────────────
function bindPromptArea() {
  const ta = $('promptArea');
  ta.addEventListener('input', countPrompts);
  ta.addEventListener('blur', () => {
    chrome.storage.local.set({ grokPrompt: ta.value });
  });
  countPrompts();
}

function parsePrompts() {
  const raw = $('promptArea').value;
  if (!raw.trim()) return [];
  if (parseMode === 'line') {
    return raw.split('\n').map(l => l.trim()).filter(Boolean);
  }
  return raw.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
}

function countPrompts() {
  $('pCount').textContent = Math.max(parsePrompts().length, 0);
}

// ─── DELAY STEPPER ───────────────────────────────────────────────────────────
function bindDelay() {
  $('delayMinus').addEventListener('click', () => stepDelay(-1));
  $('delayPlus').addEventListener('click', () => stepDelay(1));
}
function stepDelay(d) {
  const el = $('delayInput');
  el.value = Math.max(0, Math.min(120, parseInt(el.value || 0) + d));
}

// ─── DROP ZONE & FILE INPUT ───────────────────────────────────────────────────
function bindDropZone() {
  const zone = $('dropZone');
  const input = $('fileInput');

  zone.addEventListener('click', (e) => {
    // Don't trigger if clicking a chip
    if (e.target.closest('.chip')) return;
    input.click();
  });

  input.addEventListener('change', e => {
    addFiles([...e.target.files]);
    // Reset input so same files can be re-selected
    input.value = '';
  });

  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    addFiles([...e.dataTransfer.files].filter(f => f.type.startsWith('image/')));
  });
}

function addFiles(newFiles) {
  const existing = new Set(selectedFiles.map(f => f.name));
  newFiles.forEach(f => { if (!existing.has(f.name)) selectedFiles.push(f); });
  renderDropZone();
}

function removeFile(idx) {
  selectedFiles.splice(idx, 1);
  renderDropZone();
}

function renderDropZone() {
  const zone = $('dropZone');
  const icon = $('dropIcon');
  const text = $('dropText');
  const sub = $('dropSub');
  const chips = $('fileChips');

  if (!selectedFiles.length) {
    zone.classList.remove('has-files');
    icon.textContent = '📁';
    text.innerHTML = '<strong>Click để chọn ảnh</strong> hoặc kéo thả';
    sub.textContent = 'Nhiều ảnh cùng lúc • JPG, PNG, WEBP';
    chips.innerHTML = '';
    return;
  }

  zone.classList.add('has-files');
  icon.textContent = '✅';
  text.innerHTML = `<strong>${selectedFiles.length} ảnh đã chọn</strong>`;
  sub.textContent = 'Click để thêm • Bấm chip để xoá từng ảnh';
  chips.innerHTML = '';

  selectedFiles.forEach((f, i) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.title = f.name;
    chip.textContent = '✕ ' + f.name;
    chip.addEventListener('click', e => { e.stopPropagation(); removeFile(i); });
    chips.appendChild(chip);
  });
}

// ─── QUEUE ───────────────────────────────────────────────────────────────────
function buildQueue() {
  const prompts = parsePrompts();
  const qty = parseInt($('sQty').value) || 3;
  queueItems = [];

  if (NEEDS_IMAGE.has(currentMode)) {
    for (const file of selectedFiles) {
      for (let v = 1; v <= qty; v++) {
        for (const p of prompts) {
          queueItems.push({
            status: 'pending',
            label: `${file.name} › v${v} › ${p.substring(0, 34)}${p.length > 34 ? '…' : ''}`,
            startTime: null
          });
        }
      }
    }
  } else {
    // Text-only modes: queue per prompt × qty
    for (let v = 1; v <= qty; v++) {
      for (const p of prompts) {
        queueItems.push({
          status: 'pending',
          label: `v${v} › ${p.substring(0, 46)}${p.length > 46 ? '…' : ''}`,
          startTime: null
        });
      }
    }
  }

  renderQueue();
}

function renderQueue() {
  const box = $('queueBox');
  const badge = $('qBadge');
  const active = queueItems.filter(q => q.status === 'running').length;

  badge.textContent = active + ' active';
  badge.classList.toggle('live', active > 0);

  if (!queueItems.length) {
    box.innerHTML = '<div class="q-empty">Queue trống — bấm Run để bắt đầu</div>';
    return;
  }

  box.innerHTML = queueItems.map(q => {
    const elapsed = q.startTime
      ? `${Math.round((Date.now() - q.startTime) / 1000)}s`
      : '';
    return `<div class="q-item ${q.status}">
      <span class="q-dot"></span>
      <span class="q-label">${q.label}</span>
      ${elapsed ? `<span class="q-time">${elapsed}</span>` : ''}
    </div>`;
  }).join('');

  box.scrollTop = box.scrollHeight;
}

// ─── BUTTONS ─────────────────────────────────────────────────────────────────
function bindButtons() {
  $('btnRun').addEventListener('click', startRun);
  $('btnStop').addEventListener('click', stopRun);
  $('btnClear').addEventListener('click', clearAll);
  $('btnSaveSettings').addEventListener('click', saveSettings);
}

// ─── RUN ─────────────────────────────────────────────────────────────────────
async function startRun() {
  const prompts = parsePrompts();
  if (!prompts.length) { log('❌ Không có prompt nào', 'err'); return; }

  if (NEEDS_IMAGE.has(currentMode) && !selectedFiles.length) {
    log('❌ Hãy chọn ảnh trước!', 'err'); return;
  }

  const tabs = await chrome.tabs.query({ url: '*://grok.com/imagine*' });
  if (!tabs.length) {
    log('❌ Không thấy tab grok.com/imagine — hãy mở tab đó trước!', 'err');
    return;
  }

  buildQueue();

  const settings = getSettings();
  const config = {
    prompts, parseMode, mode: currentMode,
    delay: parseInt($('delayInput').value) || 0,
    concurrent: parseInt($('concurrentSel').value) || 1,
    autoRename: $('autoRename').checked,
    settings
  };

  let fileData = [];
  if (NEEDS_IMAGE.has(currentMode)) {
    try {
      log('📂 Đang chuyển đổi ảnh sang Base64...', 'dim');
      fileData = await readFilesAsBase64(selectedFiles);
      const totalSize = fileData.reduce((acc, f) => acc + (f.data?.length || 0), 0);
      log(`📊 Tổng kích thước dữ liệu: ${(totalSize / 1024 / 1024).toFixed(2)} MB`, 'dim');
    } catch (e) {
      log('❌ Lỗi đọc file: ' + e, 'err'); return;
    }
  }

  const tabId = tabs[0].id;
  chrome.tabs.update(tabId, { active: true });

  log(`🚀 Bắt đầu batch [${currentMode}]...`, 'info');
  setRunState(true);

  try {
    log('📡 Đang truyền tải dữ liệu qua Messaging API...', 'dim');
    const response = await chrome.tabs.sendMessage(tabId, {
      type: 'START_BATCH',
      files: fileData,
      config: config
    }).catch(async (e) => {
      // Fallback: Nếu không gửi được tin nhắn (chưa có listener), thử tiêm script rồi gửi lại
      log('📡 Kết nối thất bại, đang thử tiêm lại script...', 'dim');
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      await new Promise(r => setTimeout(r, 1000));
      return chrome.tabs.sendMessage(tabId, { type: 'START_BATCH', files: fileData, config: config });
    });

    if (response?.status === 'started') {
      log('✅ Grok Page đã nhận lệnh và bắt đầu batch!', 'ok');
    } else {
      log('⚠️ Trang web đã nhận lệnh nhưng không gửi phản hồi xác nhận.', 'warn');
    }
  } catch (e) {
    log('❌ Lỗi gửi lệnh: ' + e.message, 'err');
    setRunState(false);
  }

  // $('logBox').innerHTML = ''; // Keep logs for debugging
  setProg(0);
}

function readFilesAsBase64(files) {
  return Promise.all(files.map(f => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res({ name: f.name, type: f.type, data: r.result });
    r.onerror = () => rej(f.name);
    r.readAsDataURL(f);
  })));
}

function stopRun() {
  chrome.tabs.query({ url: 'https://grok.com/imagine*' }, tabs => {
    if (tabs.length) chrome.tabs.sendMessage(tabs[0].id, { type: 'STOP' });
  });
  log('⏹ Đang dừng...', 'warn');
  setRunState(false);
  setPill('STOPPED', '');
}

function clearAll() {
  queueItems = [];
  selectedFiles = [];
  renderQueue();
  renderDropZone();
  $('logBox').innerHTML = '<div class="log-dim">Cleared.</div>';
  setProg(0);
  setPill('IDLE', '');
}

function setRunState(val) {
  isRunning = val;
  $('btnRun').style.display = val ? 'none' : 'flex';
  $('btnStop').style.display = val ? 'flex' : 'none';
  $('btnClear').disabled = val;
  if (val) {
    setPill('RUNNING', 'running');
  } else {
    const current = $('statusPill').textContent;
    if (current !== 'DONE' && current !== 'ERROR') {
      setPill('IDLE', '');
    }
  }
}

// ─── MESSAGES FROM CONTENT SCRIPT ────────────────────────────────────────────
function bindMessages() {
  chrome.runtime.onMessage.addListener(msg => {
    switch (msg.type) {
      case 'LOG':
        log(msg.text, msg.level || 'info');
        break;

      case 'PROGRESS':
        setProg(msg.value);
        break;

      case 'QUEUE_UPDATE': {
        const q = queueItems[msg.idx];
        if (q) {
          q.status = msg.status;
          if (msg.status === 'running') q.startTime = Date.now();
        }
        renderQueue();
        break;
      }

      case 'DONE':
        log('🎉 Hoàn thành tất cả!', 'ok');
        setProg(100);
        setPill('DONE', 'done');
        setRunState(false);
        queueItems.forEach(q => { if (q.status !== 'error') q.status = 'done'; });
        renderQueue();
        break;

      case 'ERROR':
        log('❌ ' + msg.text, 'err');
        setPill('ERROR', 'error');
        setRunState(false);
        break;
    }
  });
}

// ─── SETTINGS ────────────────────────────────────────────────────────────────
function getSettings() {
  return {
    qty: parseInt($('sQty').value) || 3,
    aspect: $('sAspect').value,
    duration: $('sDuration').value,
    quality: $('sQuality').value,
    imgQty: parseInt($('sImgQty').value) || 4,
    imgFormat: $('sImgFormat').value,
    upscale: $('sUpscale').checked,
    skipHD: $('sSkipHD').checked,
    folder: $('sFolder').value.trim() || 'GrokFashion',
    naming: $('sNaming').value,
    videoBtn: $('sVideoBtn').value,
    upscaleLabel: $('sUpscaleLabel').value,
    moreBtn: $('sMoreBtn').value,
    skipBtn: $('sSkipBtn').value,
    customFileName: $('sCustomFileName').value
  };
}

function saveSettings() {
  chrome.storage.local.set({
    grokSettings: getSettings(),
    grokPrompt: $('promptArea').value
  });
  log('💾 Settings đã lưu!', 'ok');
  switchTab('control');
}

function loadSettings() {
  chrome.storage.local.get(['grokSettings', 'grokPrompt', 'grokMode'], data => {
    const s = { ...DEFAULT_SETTINGS, ...(data.grokSettings || {}) };
    $('sQty').value = s.qty;
    $('sAspect').value = s.aspect;
    $('sDuration').value = s.duration;
    $('sQuality').value = s.quality || '480p';
    $('sImgQty').value = s.imgQty || 4;
    $('sImgFormat').value = s.imgFormat || 'jpg';
    $('sUpscale').checked = s.upscale;
    $('sSkipHD').checked = s.skipHD;
    $('sFolder').value = s.folder;
    $('sNaming').value = s.naming;
    $('sVideoBtn').value = s.videoBtn;
    $('sUpscaleLabel').value = s.upscaleLabel;
    $('sMoreBtn').value = s.moreBtn;
    $('sSkipBtn').value = s.skipBtn;
    $('sCustomFileName').value = s.customFileName || '';

    if (data.grokPrompt) {
      $('promptArea').value = data.grokPrompt;
      countPrompts();
    }

    // Restore mode
    if (data.grokMode) {
      setMode(data.grokMode);
    } else {
      setMode('frame-video');
    }

    // Sync lang selector
    const lang = s.videoBtn || 'vi';
    $('langSel').value = lang;
  });
}
