/* ==========================================================================
   雲巔畫坊 (AI Painting Studio) — 核心前端引擎
   ========================================================================== */

const CFG_STORAGE_KEY = 'ai_painting_studio_cfg_v1';
const DATA_CACHE_KEY = 'ai_painting_studio_data_v1';
const DATA_UPDATED_SIGNAL_KEY = 'ai_painting_studio_data_updated_at_v1';
const BASKET_STORAGE_KEY = 'ai_painting_studio_basket_v1';
const THEME_STORAGE_KEY = 'ai_painting_studio_theme_v1';
const AUTO_SYNC_CHECK_KEY = 'ai_painting_studio_last_auto_check_v1';

const CATEGORY_LABELS = {
  style: '畫風媒材',
  lighting: '光影氛圍',
  composition: '構圖鏡頭',
  palette: '色彩情緒',
  texture: '質感技法',
  aspectRatio: '畫幅比例',
  custom: '自訂靈感'
};

const GLOSSARY_CAT_TO_KEY = {
  '畫風媒材': 'style',
  '光影氛圍': 'lighting',
  '構圖鏡頭': 'composition',
  '色彩情緒': 'palette',
  '質感技法': 'texture',
  '進階渲染': 'texture'
};

const state = {
  cfg: {
    gasUrl: '',
    token: '',
    geminiKey: '',
    geminiModel: 'gemini-2.5-flash',
    autoWeeklySync: true
  },
  mode: 'private',
  works: [],
  worksById: new Map(),
  glossary: [],
  config: {},
  basket: [],
  filters: {
    search: '',
    status: 'all',
    blockCategory: '',
    blockLabel: '',
    sort: 'num-desc'
  },
  filteredWorks: [],
  galleryLimit: 24,
  glossaryCat: 'all',
  glossarySearch: '',
  glossaryLimit: 36,
  activeTab: 'gallery',
  randomSeedMap: new Map(),
  currentModalDocId: null,
  lastMatchedKey: ''
};

// ==========================================================================
// Utilities
// ==========================================================================
function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeStorageSet(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function debounce(fn, wait = 150) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  const text = String(msg || '');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  const duration = Math.min(5200, Math.max(2400, text.length * 75));
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, duration);
}

async function copyText(text, okMsg = '已複製到剪貼簿') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(okMsg);
  }
}

function safeJsonParse(raw, fallback) {
  if (Array.isArray(raw)) return raw;
  try {
    return JSON.parse(raw || '');
  } catch {
    return fallback;
  }
}

function winnerLabel(w) {
  switch (w) {
    case 'gemini': return { text: 'Gemini 勝出', cls: 'badge-gemini' };
    case 'chatgpt': return { text: 'ChatGPT 勝出', cls: 'badge-chatgpt' };
    case 'both': return { text: '雙圖並列', cls: 'badge-both' };
    case 'none': return { text: '未上架', cls: 'badge-neutral' };
    default: return { text: '待定', cls: 'badge-neutral' };
  }
}

// ==========================================================================
// IndexedDB Private Thumbnail Cache + Concurrency-Limited Lazy Loader
// ==========================================================================
class ThumbCache {
  constructor() {
    this.dbPromise = null;
    this.memory = new Map();
  }

  open() {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve) => {
      if (!('indexedDB' in window)) {
        resolve(null);
        return;
      }
      const req = indexedDB.open('CloudStudioThumbs', 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('thumbs')) {
          db.createObjectStore('thumbs');
        }
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    return this.dbPromise;
  }

  async get(key) {
    if (this.memory.has(key)) return this.memory.get(key);
    const db = await this.open();
    if (!db) return null;
    return new Promise((resolve) => {
      const tx = db.transaction('thumbs', 'readonly');
      const req = tx.objectStore('thumbs').get(key);
      req.onsuccess = () => {
        if (req.result) this.memory.set(key, req.result);
        resolve(req.result || null);
      };
      req.onerror = () => resolve(null);
    });
  }

  async set(key, dataUrl) {
    this.memory.set(key, dataUrl);
    const db = await this.open();
    if (!db) return;
    const tx = db.transaction('thumbs', 'readwrite');
    tx.objectStore('thumbs').put(dataUrl, key);
  }

  async getMeta(key) {
    const db = await this.open();
    if (!db || !db.objectStoreNames.contains('kv')) return null;
    return new Promise((resolve) => {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  }

  async setMeta(key, val) {
    const db = await this.open();
    if (!db || !db.objectStoreNames.contains('kv')) return;
    await new Promise((resolve) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  }

  async deleteMeta(key) {
    const db = await this.open();
    if (!db || !db.objectStoreNames.contains('kv')) return;
    await new Promise((resolve) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete(key);
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  }

  async clear() {
    this.memory.clear();
    const db = await this.open();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction('thumbs', 'readwrite');
      tx.objectStore('thumbs').clear();
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  }
}

class ThumbLoader {
  constructor(cache) {
    this.cache = cache;
    this.maxConcurrent = 4;
    this.active = 0;
    this.queue = [];
    this.inFlight = new Map();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            this.observer.unobserve(entry.target);
            this.loadImgElement(entry.target);
          }
        }
      },
      { rootMargin: '240px 0px' }
    );
  }

  observeAll(root = document) {
    const imgs = root.querySelectorAll('img[data-thumb-id]');
    for (const img of imgs) {
      if (img.dataset.loaded === '1') continue;
      this.observer.observe(img);
    }
  }

  async loadImmediate(img) {
    if (!img || !img.dataset.thumbId) return;
    this.observer.unobserve(img);
    await this.loadImgElement(img);
  }

  async loadImgElement(img) {
    const fileId = img.dataset.thumbId;
    const sz = img.dataset.thumbSz || '500';
    if (!fileId) return;
    const cacheKey = `${fileId}_${sz}`;

    const cached = await this.cache.get(cacheKey);
    if (cached) {
      this.applyImage(img, cached);
      return;
    }

    try {
      const dataUrl = await this.enqueueFetch(fileId, sz, cacheKey);
      if (dataUrl && img.dataset.thumbId === fileId) {
        this.applyImage(img, dataUrl);
      }
    } catch {
      const ph = img.parentElement?.querySelector('.img-placeholder');
      if (ph) {
        ph.hidden = false;
        ph.textContent = '縮圖載入失敗';
      }
    }
  }

  applyImage(img, dataUrl) {
    img.src = dataUrl;
    img.dataset.loaded = '1';
    const ph = img.parentElement?.querySelector('.img-placeholder');
    if (ph) {
      if (ph.id === 'zoomPlaceholder') ph.hidden = true;
      else ph.remove();
    }
  }

  enqueueFetch(fileId, sz, cacheKey) {
    if (this.inFlight.has(cacheKey)) {
      return this.inFlight.get(cacheKey);
    }
    const promise = new Promise((resolve, reject) => {
      this.queue.push({ fileId, sz, cacheKey, resolve, reject });
      this.pump();
    }).finally(() => {
      this.inFlight.delete(cacheKey);
    });
    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  pump() {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const job = this.queue.shift();
      this.active++;
      this.fetchFromGas(job.fileId, job.sz)
        .then(async (dataUrl) => {
          await this.cache.set(job.cacheKey, dataUrl);
          job.resolve(dataUrl);
        })
        .catch(job.reject)
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  async fetchFromGas(fileId, sz) {
    const url = `${state.cfg.gasUrl}?action=thumb&id=${encodeURIComponent(fileId)}&sz=${encodeURIComponent(sz)}&token=${encodeURIComponent(state.cfg.token)}`;
    const res = await fetch(url);
    const json = await res.json();
    if (!json.ok || !json.dataUrl) {
      throw new Error(json.error || 'Thumb fetch error');
    }
    return json.dataUrl;
  }
}

const thumbCache = new ThumbCache();
const thumbLoader = new ThumbLoader(thumbCache);

// ==========================================================================
// Dialog Helpers (Modern Web Guidance: closedby="any" + Safari fallback)
// ==========================================================================
function setupDialogLightDismiss(dialog) {
  if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => {
    pressedOutside = outside(e);
  });
  dialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && outside(e)) {
      dialog.close();
    }
  });
}

// ==========================================================================
// Config & Data Bootstrap
// ==========================================================================
function loadSavedConfig() {
  // Support one-time auto-unlock hash (#cfg=base64url) from local launcher
  if (location.hash && location.hash.startsWith('#cfg=')) {
    try {
      const b64 = location.hash.slice(5).replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const bin = atob(padded);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      if (parsed.gasUrl && parsed.token) {
        state.cfg = { ...state.cfg, ...parsed };
        localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(state.cfg));
      }
    } catch (e) {
      console.warn('Invalid #cfg hash', e);
    } finally {
      history.replaceState(null, '', location.pathname + location.search);
    }
  } else {
    try {
      const saved = JSON.parse(localStorage.getItem(CFG_STORAGE_KEY) || '{}');
      state.cfg = { ...state.cfg, ...saved };
    } catch {
      // ignore
    }
  }

  try {
    state.basket = JSON.parse(localStorage.getItem(BASKET_STORAGE_KEY) || '[]');
  } catch {
    state.basket = [];
  }
}

function saveConfig() {
  safeStorageSet(CFG_STORAGE_KEY, JSON.stringify(state.cfg));
}

function saveBasket() {
  safeStorageSet(BASKET_STORAGE_KEY, JSON.stringify(state.basket));
  updateBasketUI();
}

function applyTheme(theme) {
  const t = theme === 'ricepaper' ? 'ricepaper' : 'obsidian';
  document.body.dataset.theme = t;
  safeStorageSet(THEME_STORAGE_KEY, t);
  $('themeToggleBtn').textContent = t === 'obsidian' ? '☀️' : '🌙';
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', t === 'obsidian' ? '#0b1420' : '#f7f3eb');
  }
}

async function saveCachedPayload(payload) {
  await thumbCache.setMeta(DATA_CACHE_KEY, payload);
  try {
    localStorage.removeItem(DATA_CACHE_KEY);
  } catch {
    // ignore
  }
  safeStorageSet(DATA_UPDATED_SIGNAL_KEY, String(Date.now()));
}

async function loadCachedPayload() {
  const idbVal = await thumbCache.getMeta(DATA_CACHE_KEY);
  if (idbVal && Array.isArray(idbVal.works)) {
    return idbVal;
  }
  const legacyRaw = localStorage.getItem(DATA_CACHE_KEY);
  if (legacyRaw) {
    try {
      const parsed = JSON.parse(legacyRaw);
      if (parsed && Array.isArray(parsed.works)) {
        await saveCachedPayload(parsed);
        return parsed;
      }
    } catch {
      // ignore corrupted legacy cache
    }
  }
  return null;
}

function hydrateDataPayload(payload) {
  state.mode = payload.mode || 'private';
  state.config = payload.config || {};
  state.glossary = Array.isArray(payload.glossary) ? payload.glossary : [];
  state.lastMatchedKey = '';
  state.worksById.clear();

  state.works = (payload.works || []).map((w) => {
    const blocks = safeJsonParse(w.aiBlocksJson, []);
    const keywords = safeJsonParse(w.aiKeywordsJson, []);
    const docGlossary = safeJsonParse(w.glossaryJson, []);
    const enriched = {
      ...w,
      numVal: w.num !== '' && !isNaN(Number(w.num)) ? Number(w.num) : -1,
      isGallery: Boolean(w.isGallery === true || String(w.isGallery).toUpperCase() === 'TRUE'),
      hasDualPrompts: Boolean(w.hasDualPrompts === true || String(w.hasDualPrompts).toUpperCase() === 'TRUE'),
      blocks,
      keywords,
      docGlossary,
      searchHaystack: [
        w.fileName,
        w.title,
        w.modifiedPrompt,
        w.originalPrompt,
        w.docTags,
        w.islandTags,
        w.aiDiffNote,
        blocks.map((b) => `${b.label} ${b.enTerm} ${b.snippet}`).join(' ')
      ]
        .join(' ')
        .toLowerCase()
    };
    state.worksById.set(enriched.docId, enriched);
    return enriched;
  });

  $('worksCountBadge').textContent = `${state.works.length} 件`;
  $('settingsAccessMode').textContent = state.mode;
  const lastSyncEl = $('settingsLastSyncAt');
  if (lastSyncEl) {
    const iso = state.config?.LAST_SYNC_AT;
    lastSyncEl.textContent = iso ? new Date(iso).toLocaleString('zh-TW') : '尚未記錄';
  }
  populateBlockLabelOptions();
  applyGalleryFilters();
  renderCopilot();
  renderLearningStudio();
  updateBasketUI();
}

let isCloudSyncing = false;

function getLatestMondayStartMs() {
  const now = new Date();
  const day = now.getDay(); // 0=Sun, 1=Mon, ...
  const diffToMon = (day + 6) % 7;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMon, 0, 0, 0, 0);
  return monday.getTime();
}

async function runCloudSync({ silent = false } = {}) {
  if (isCloudSyncing || !state.cfg.gasUrl || !state.cfg.token) return;
  isCloudSyncing = true;
  const btn = $('cloudSyncBtn');
  const prevHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.classList.add('is-syncing');
    btn.textContent = '⏳ 同步中...';
  }

  let totalProcessed = 0;
  let totalWorks = state.works.length;
  let allNewTitles = [];

  try {
    for (let round = 0; round < 20; round++) {
      const url = `${state.cfg.gasUrl}?action=syncNew&limit=10&token=${encodeURIComponent(state.cfg.token)}`;
      const res = await fetch(url);
      const data = await res.json();
      if (!data.ok) {
        throw new Error(data.error || '雲端同步失敗');
      }
      totalProcessed += data.processed || 0;
      totalWorks = data.totalWorks || totalWorks;
      if (Array.isArray(data.newTitles)) {
        allNewTitles = allNewTitles.concat(data.newTitles);
      }
      if (!data.remaining || data.remaining <= 0) break;
    }

    safeStorageSet(AUTO_SYNC_CHECK_KEY, String(Date.now()));
    await fetchLiveFromGas(false);

    if (totalProcessed > 0) {
      const preview = allNewTitles.slice(0, 2).join('、');
      showToast(`☁️ 雲端同步完成！新增/更新 ${totalProcessed} 篇（${preview}，共 ${totalWorks} 件）`);
    } else if (!silent) {
      showToast(`☁️ 已是最新狀態（共 ${totalWorks} 件作品，無新異動）`);
    }
  } catch (err) {
    if (!silent) {
      showToast(`同步失敗：${err.message}`);
    }
  } finally {
    isCloudSyncing = false;
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('is-syncing');
      btn.innerHTML = prevHtml;
    }
  }
}

function maybeAutoWeeklySync() {
  if (state.cfg.autoWeeklySync === false) return;
  const mondayMs = getLatestMondayStartMs();
  const lastCheckMs = Number(localStorage.getItem(AUTO_SYNC_CHECK_KEY) || 0);
  const cloudSyncMs = state.config?.LAST_SYNC_AT ? Date.parse(state.config.LAST_SYNC_AT) : 0;
  if (lastCheckMs < mondayMs && cloudSyncMs < mondayMs) {
    runCloudSync({ silent: true });
  }
}

async function fetchLiveFromGas(showFeedback = false) {
  const url = `${state.cfg.gasUrl}?action=getAllWorks&token=${encodeURIComponent(state.cfg.token)}`;
  const res = await fetch(url);
  const payload = await res.json();
  if (!payload.ok) {
    throw new Error(payload.error || '無法載入畫坊資料');
  }
  await saveCachedPayload(payload);
  hydrateDataPayload(payload);
  if (showFeedback) {
    showToast(`已同步最新資料（${payload.total} 件作品）`);
  }
  return payload;
}

async function enterStudio() {
  $('unlockView').hidden = true;
  $('studioApp').hidden = false;

  try {
    const cached = await loadCachedPayload();
    if (cached) {
      hydrateDataPayload(cached);
      // Background refresh without blocking UI, then check Monday auto-sync
      fetchLiveFromGas(false)
        .then(() => maybeAutoWeeklySync())
        .catch(() => {});
      return;
    }
  } catch {
    // ignore corrupted cache
  }

  try {
    await fetchLiveFromGas(false);
    maybeAutoWeeklySync();
  } catch (err) {
    showToast(`同步失敗：${err.message}`);
    $('studioApp').hidden = true;
    $('unlockView').hidden = false;
    $('unlockError').textContent = err.message;
    $('unlockError').hidden = false;
  }
}

// ==========================================================================
// Gallery & Blocks
// ==========================================================================
function populateBlockLabelOptions() {
  const cat = state.filters.blockCategory;
  const counts = new Map();
  for (const w of state.works) {
    for (const b of w.blocks) {
      if (cat && b.category !== cat) continue;
      counts.set(b.label, (counts.get(b.label) || 0) + 1);
    }
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const select = $('galleryBlockLabel');
  const prev = state.filters.blockLabel;
  select.innerHTML = '<option value="">全部積木標籤</option>';
  for (const [label, cnt] of sorted) {
    const opt = document.createElement('option');
    opt.value = label;
    opt.textContent = `${label} (${cnt})`;
    select.appendChild(opt);
  }
  if (counts.has(prev)) {
    select.value = prev;
  } else {
    state.filters.blockLabel = '';
  }
}

function applyGalleryFilters() {
  const { search, status, blockCategory, blockLabel, sort } = state.filters;
  const q = search.trim().toLowerCase();

  let list = state.works.filter((w) => {
    if (q && !w.searchHaystack.includes(q)) return false;
    if (status === 'gallery' && !w.isGallery) return false;
    if (status === 'dual-img' && !(w.geminiImgId && w.chatgptImgId)) return false;
    if (status === 'dual-prompt' && !w.hasDualPrompts) return false;
    if (status === 'win-gemini' && w.winnerModel !== 'gemini') return false;
    if (status === 'win-chatgpt' && w.winnerModel !== 'chatgpt') return false;
    if (status === 'win-both' && w.winnerModel !== 'both') return false;
    if (blockCategory && !w.blocks.some((b) => b.category === blockCategory)) return false;
    if (blockLabel && !w.blocks.some((b) => b.label === blockLabel)) return false;
    return true;
  });

  if (sort === 'num-desc') {
    list.sort((a, b) => b.numVal - a.numVal);
  } else if (sort === 'num-asc') {
    list.sort((a, b) => a.numVal - b.numVal);
  } else if (sort === 'views-desc') {
    list.sort((a, b) => (Number(b.islandViews) || 0) - (Number(a.islandViews) || 0) || b.numVal - a.numVal);
  } else if (sort === 'random') {
    list.sort((a, b) => (state.randomSeedMap.get(a.docId) || 0) - (state.randomSeedMap.get(b.docId) || 0));
  }

  state.filteredWorks = list;
  state.galleryLimit = 24;
  renderGalleryGrid();
}

function isInBasket(label) {
  return state.basket.some((b) => b.label === label);
}

function toggleBasketBlock(block) {
  const idx = state.basket.findIndex((b) => b.label === block.label);
  if (idx >= 0) {
    state.basket.splice(idx, 1);
    showToast(`已從混搭籃移除「${block.label}」`);
  } else {
    state.basket.push({
      category: block.category || 'custom',
      label: block.label,
      enTerm: block.enTerm || '',
      snippet: block.snippet || block.label
    });
    showToast(`已加入混搭籃：「${block.label}」`);
  }
  saveBasket();
}

function renderGalleryGrid() {
  const grid = $('galleryGrid');
  const slice = state.filteredWorks.slice(0, state.galleryLimit);

  const hasFilter =
    state.filters.search ||
    state.filters.status !== 'all' ||
    state.filters.blockCategory ||
    state.filters.blockLabel;
  $('resetFiltersBtn').hidden = !hasFilter;
  $('galleryResultMeta').textContent = `符合 ${state.filteredWorks.length} 件作品（顯示 ${slice.length} 件）`;

  if (slice.length === 0) {
    grid.innerHTML = `<div class="panel-card" style="grid-column:1/-1;text-align:center;">找不到符合條件的作品，試著放寬關鍵字或切換篩選條件。</div>`;
    $('galleryLoadMoreWrap').hidden = true;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const w of slice) {
    const card = document.createElement('article');
    card.className = 'work-card';
    card.dataset.docId = w.docId;

    const primaryModel = w.winnerModel === 'chatgpt' && w.chatgptImgId
      ? 'chatgpt'
      : (w.geminiImgId ? 'gemini' : 'chatgpt');
    const primaryImgId = primaryModel === 'chatgpt' ? w.chatgptImgId : w.geminiImgId;
    const hasDualImgs = Boolean(w.geminiImgId && w.chatgptImgId);
    const win = winnerLabel(w.winnerModel);

    const blocksHtml = w.blocks.slice(0, 4).map((b) => {
      const activeCls = isInBasket(b.label) ? ' in-basket' : '';
      return `<button type="button" class="block-chip${activeCls}" data-block-label="${escapeHtml(b.label)}" data-doc-id="${escapeHtml(w.docId)}" title="點選加入/移出混搭籃">${isInBasket(b.label) ? '✓' : '＋'} ${escapeHtml(b.label)}</button>`;
    }).join('');

    const modelSwitchHtml = hasDualImgs
      ? `<div class="card-model-switch" data-stop-open="1">
           <button type="button" class="switch-pill${primaryModel === 'gemini' ? ' is-active' : ''}" data-switch-model="gemini" data-img-id="${escapeHtml(w.geminiImgId)}">Gemini</button>
           <button type="button" class="switch-pill${primaryModel === 'chatgpt' ? ' is-active' : ''}" data-switch-model="chatgpt" data-img-id="${escapeHtml(w.chatgptImgId)}">ChatGPT</button>
         </div>`
      : '';

    card.innerHTML = `
      <div class="card-media" data-open-work="${escapeHtml(w.docId)}">
        <div class="img-placeholder">載入畫作中...</div>
        <img alt="${escapeHtml(w.title)}" data-thumb-id="${escapeHtml(primaryImgId)}" data-thumb-sz="500" loading="lazy" />
        <div class="card-top-badges">
          <span class="badge badge-num">#${String(w.numVal >= 0 ? w.numVal : w.fileName).padStart(4, '0')}</span>
          <span class="badge ${win.cls}">${escapeHtml(win.text)}</span>
        </div>
        ${modelSwitchHtml}
      </div>
      <div class="card-body">
        <div class="card-title-row">
          <h3 class="card-title" data-open-work="${escapeHtml(w.docId)}">${escapeHtml(w.title)}</h3>
          ${w.isGallery ? '<span class="badge badge-gallery" title="已收錄於雲巔美術館">(V)</span>' : ''}
        </div>
        <p class="card-snippet">${escapeHtml(w.aiDiffNote || w.modifiedPrompt || '')}</p>
        <div class="card-blocks">${blocksHtml}</div>
        <div class="card-footer">
          <span>${hasDualImgs ? '⚖️ 雙圖對照' : '🖼️ 單圖'} · ${w.hasDualPrompts ? '✍️ 雙版' : '📄 單版'}</span>
          <button type="button" class="btn-link" data-open-work="${escapeHtml(w.docId)}">鑑賞與拆解 →</button>
        </div>
      </div>
    `;
    frag.appendChild(card);
  }

  grid.innerHTML = '';
  grid.appendChild(frag);
  thumbLoader.observeAll(grid);
  $('galleryLoadMoreWrap').hidden = state.filteredWorks.length <= slice.length;
}

// ==========================================================================
// Clause-level Prompt Diff & Work Detail Modal
// ==========================================================================
function splitClauses(text) {
  return String(text || '')
    .split(/([，。；\n]+)/)
    .reduce((acc, part, idx, arr) => {
      if (idx % 2 === 0) {
        const clean = part.trim();
        if (clean) {
          const punct = arr[idx + 1] || '';
          acc.push({ text: clean, raw: clean + punct });
        }
      }
      return acc;
    }, []);
}

function bigrams(str) {
  const s = str.replace(/\s+/g, '');
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

function jaccardSim(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function renderPromptDiffHtml(origText, modText) {
  const origClauses = splitClauses(origText);
  const modClauses = splitClauses(modText);
  const origGrams = origClauses.map((c) => bigrams(c.text));
  const modGrams = modClauses.map((c) => bigrams(c.text));

  const origHtml = origClauses
    .map((c, i) => {
      const best = modGrams.reduce((mx, g) => Math.max(mx, jaccardSim(origGrams[i], g)), 0);
      return best < 0.48
        ? `<span class="diff-del">${escapeHtml(c.raw)}</span>`
        : `<span>${escapeHtml(c.raw)}</span>`;
    })
    .join(' ');

  const modHtml = modClauses
    .map((c, i) => {
      const best = origGrams.reduce((mx, g) => Math.max(mx, jaccardSim(modGrams[i], g)), 0);
      return best < 0.48
        ? `<span class="diff-add">${escapeHtml(c.raw)}</span>`
        : `<span>${escapeHtml(c.raw)}</span>`;
    })
    .join(' ');

  return { origHtml, modHtml };
}

function getModalNavList() {
  if (state.filteredWorks.some((w) => w.docId === state.currentModalDocId)) {
    return state.filteredWorks;
  }
  return state.works;
}

function updateModalNavState() {
  const prevBtn = $('workModalPrevBtn');
  const nextBtn = $('workModalNextBtn');
  const posEl = $('workModalPos');
  if (!prevBtn || !nextBtn || !posEl) return;

  const list = getModalNavList();
  const idx = list.findIndex((w) => w.docId === state.currentModalDocId);
  if (idx === -1) {
    prevBtn.disabled = true;
    nextBtn.disabled = true;
    posEl.textContent = '';
    return;
  }
  prevBtn.disabled = idx <= 0;
  nextBtn.disabled = idx >= list.length - 1;
  posEl.textContent = `${idx + 1} / ${list.length}`;
}

function navigateWorkModal(delta) {
  const list = getModalNavList();
  const idx = list.findIndex((w) => w.docId === state.currentModalDocId);
  if (idx === -1) return;
  const target = list[idx + delta];
  if (target) {
    openWorkModal(target.docId);
  }
}

function openImageZoom(fileId, title) {
  if (!fileId) return;
  const dialog = $('imageZoomModal');
  const img = $('zoomImg');
  const ph = $('zoomPlaceholder');
  $('zoomModalTitle').textContent = title || '高畫質鑑賞';
  if (ph) {
    ph.textContent = '載入高畫質原圖中...';
    ph.hidden = false;
  }
  img.removeAttribute('src');
  img.alt = title || '高畫質原圖';
  img.dataset.loaded = '0';
  img.dataset.thumbId = fileId;
  img.dataset.thumbSz = '1600';
  if (!dialog.open) {
    dialog.showModal();
  }
  thumbLoader.loadImmediate(img);
}

function openWorkModal(docId) {
  const w = state.worksById.get(docId);
  if (!w) return;
  state.currentModalDocId = docId;

  const win = winnerLabel(w.winnerModel);
  $('workModalTitle').textContent = `#${String(w.numVal >= 0 ? w.numVal : w.fileName).padStart(4, '0')} ${w.title}`;
  $('workModalBadges').innerHTML = `
    <span class="badge ${win.cls}">${escapeHtml(win.text)}</span>
    ${w.isGallery ? '<span class="badge badge-gallery">🏛️ 雲巔美術館 (V)</span>' : '<span class="badge badge-neutral">私人草稿</span>'}
    ${w.islandViews ? `<span class="badge badge-neutral">👁️ ${escapeHtml(w.islandViews)} · ❤️ ${escapeHtml(w.islandLikes || 0)}</span>` : ''}
  `;

  const frames = [];
  if (w.geminiImgId) {
    const isWin = w.winnerModel === 'gemini' || w.winnerModel === 'both';
    frames.push(`
      <div class="pk-frame${isWin ? ' is-winner' : ''}">
        <div class="pk-frame-header">
          <span>✨ Gemini (Nano Banana)</span>
          ${isWin ? '<span class="badge badge-gemini">美術館入選</span>' : ''}
        </div>
        <div class="pk-img-wrap is-zoomable" data-zoom-img="${escapeHtml(w.geminiImgId)}" data-zoom-title="${escapeHtml(w.title)} · Gemini">
          <div class="img-placeholder">載入高畫質圖...</div>
          <img alt="Gemini 生成圖" data-thumb-id="${escapeHtml(w.geminiImgId)}" data-thumb-sz="900" />
        </div>
      </div>
    `);
  }
  if (w.chatgptImgId) {
    const isWin = w.winnerModel === 'chatgpt' || w.winnerModel === 'both';
    frames.push(`
      <div class="pk-frame${isWin ? ' is-winner' : ''}">
        <div class="pk-frame-header">
          <span>🎨 ChatGPT Image</span>
          ${isWin ? '<span class="badge badge-chatgpt">美術館入選</span>' : ''}
        </div>
        <div class="pk-img-wrap is-zoomable" data-zoom-img="${escapeHtml(w.chatgptImgId)}" data-zoom-title="${escapeHtml(w.title)} · ChatGPT">
          <div class="img-placeholder">載入高畫質圖...</div>
          <img alt="ChatGPT 生成圖" data-thumb-id="${escapeHtml(w.chatgptImgId)}" data-thumb-sz="900" />
        </div>
      </div>
    `);
  }

  let diffSectionHtml = '';
  if (w.hasDualPrompts && w.originalPrompt) {
    const { origHtml, modHtml } = renderPromptDiffHtml(w.originalPrompt, w.modifiedPrompt);
    diffSectionHtml = `
      <section class="modal-section">
        <div class="modal-section-header">
          <h3>🔍 魔改對照（原始逆向 vs 您的定稿）</h3>
        </div>
        <div class="diff-note-banner"><strong>改寫點評：</strong>${escapeHtml(w.aiDiffNote)}</div>
        <div class="diff-columns">
          <div class="diff-pane">
            <h4>🎨 原始逆向 Prompt（紅字為被替換/刪減）</h4>
            <div>${origHtml}</div>
          </div>
          <div class="diff-pane">
            <h4>✍️ 張醫師修改版（綠字為新增/改寫）</h4>
            <div>${modHtml}</div>
          </div>
        </div>
      </section>
    `;
  }

  const blocksHtml = w.blocks
    .map((b) => {
      const active = isInBasket(b.label);
      return `<button type="button" class="block-chip${active ? ' in-basket' : ''}" data-modal-block-label="${escapeHtml(b.label)}" title="${escapeHtml(b.snippet)}">${active ? '✓' : '＋'} [${escapeHtml(CATEGORY_LABELS[b.category] || b.category)}] ${escapeHtml(b.label)}</button>`;
    })
    .join('');

  const glossaryHtml = w.docGlossary.length
    ? `<ul>${w.docGlossary.map((g) => `<li><strong>${escapeHtml(g.termZh)}${g.termEn ? ` (${escapeHtml(g.termEn)})` : ''}：</strong>${escapeHtml(g.explanation)}</li>`).join('')}</ul>`
    : '<p class="muted-label">本篇未附特殊修飾詞說明</p>';

  $('workModalBody').innerHTML = `
    <div class="pk-images-grid">${frames.join('')}</div>

    <section class="modal-section">
      <div class="modal-section-header">
        <h3>📝 定稿 Prompt</h3>
        <div class="btn-row-inline">
          <button type="button" class="btn btn-primary" id="copyModPromptBtn">📋 複製定稿 Prompt</button>
          <button type="button" class="btn btn-secondary" id="sendToCopilotBtn">⚡ 帶入創作副駕</button>
        </div>
      </div>
      <p class="prompt-box">${escapeHtml(w.modifiedPrompt || w.originalPrompt || '無文字內容')}</p>
    </section>

    ${diffSectionHtml}

    <section class="modal-section">
      <div class="modal-section-header">
        <h3>🧩 拆解咒語積木（點擊加入混搭籃）</h3>
      </div>
      <div class="chip-row" id="modalBlocksRow">${blocksHtml || '<span class="muted-label">無標記積木</span>'}</div>
    </section>

    <section class="modal-section">
      <details class="details-box">
        <summary>💡 展開原檔「為什麼這樣下指令？」與修飾詞筆記</summary>
        <pre class="why-pre">${escapeHtml(w.whyAnalysis || '（本篇未記錄邏輯解析）')}</pre>
        <div style="margin-top:12px;">${glossaryHtml}</div>
      </details>
    </section>

    <div class="btn-row-inline" style="justify-content:flex-end;">
      ${w.docUrl ? `<a class="btn btn-secondary" href="${escapeHtml(w.docUrl)}" target="_blank" rel="noopener">📄 開啟原 Google Doc</a>` : ''}
    </div>
  `;

  $('copyModPromptBtn').addEventListener('click', () => {
    copyText(w.modifiedPrompt || w.originalPrompt || '', '已複製定稿 Prompt');
  });

  $('sendToCopilotBtn').addEventListener('click', () => {
    for (const b of w.blocks.slice(0, 4)) {
      if (!isInBasket(b.label)) {
        state.basket.push({
          category: b.category,
          label: b.label,
          enTerm: b.enTerm,
          snippet: b.snippet
        });
      }
    }
    saveBasket();
    $('workModal').close();
    switchTab('copilot');
    const existingIdea = $('copilotIdea').value.trim();
    const refSnippet = `參考《${w.title}》的氛圍與視覺手法，重新發想一張新主題：`;
    if (!existingIdea) {
      $('copilotIdea').value = refSnippet;
    } else if (!existingIdea.includes(w.title)) {
      $('copilotIdea').value = `${existingIdea}\n（融合參考：《${w.title}》的氛圍與視覺手法）`;
    }
    renderCopilot();
    showToast(`已將《${w.title}》積木帶入創作副駕`);
  });

  $('modalBlocksRow').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-modal-block-label]');
    if (!btn) return;
    const label = btn.dataset.modalBlockLabel;
    const block = w.blocks.find((b) => b.label === label);
    if (!block) return;
    toggleBasketBlock(block);
    const active = isInBasket(label);
    btn.classList.toggle('in-basket', active);
    btn.textContent = `${active ? '✓' : '＋'} [${CATEGORY_LABELS[block.category] || block.category}] ${block.label}`;
  });

  for (const wrap of $('workModalBody').querySelectorAll('[data-zoom-img]')) {
    wrap.addEventListener('click', () => {
      openImageZoom(wrap.dataset.zoomImg, wrap.dataset.zoomTitle);
    });
  }

  updateModalNavState();
  const dialog = $('workModal');
  if (!dialog.open) {
    dialog.showModal();
  }
  dialog.scrollTop = 0;
  for (const img of dialog.querySelectorAll('img[data-thumb-id]')) {
    thumbLoader.loadImmediate(img);
  }
}

// ==========================================================================
// Mix Basket & Copilot
// ==========================================================================
function updateBasketUI() {
  $('basketCountBadge').textContent = String(state.basket.length);
  $('copilotBasketCount').textContent = String(state.basket.length);

  // Sync copilot chips
  const container = $('copilotBasketChips');
  if (state.basket.length === 0) {
    container.innerHTML = '<span class="muted-label">尚未選擇積木，可從「畫廊與積木」點選，或按右方「🎲 隨機混搭」。</span>';
  } else {
    container.innerHTML = state.basket
      .map((b, i) => `<button type="button" class="block-chip in-basket" data-remove-basket="${i}">✕ ${escapeHtml(b.label)}</button>`)
      .join('');
  }

  // Sync gallery visible chip highlights
  for (const btn of $('galleryGrid').querySelectorAll('[data-block-label]')) {
    const active = isInBasket(btn.dataset.blockLabel);
    btn.classList.toggle('in-basket', active);
    btn.textContent = `${active ? '✓' : '＋'} ${btn.dataset.blockLabel}`;
  }

  // Sync glossary visible chip highlights
  for (const btn of $('glossaryList').querySelectorAll('[data-glossary-basket]')) {
    const active = isInBasket(btn.dataset.glossaryBasket);
    btn.classList.toggle('in-basket', active);
    btn.textContent = active ? '✓ 已在混搭籃' : '＋ 加入混搭籃';
  }

  renderCopilot();
}

function openBasketModal() {
  const body = $('basketModalBody');
  if (state.basket.length === 0) {
    body.innerHTML = '<p class="muted-label">混搭籃目前是空的。在畫廊卡片、鑑賞燈箱或活字典點擊「＋ 積木」即可加入。</p>';
  } else {
    body.innerHTML = `
      <div class="chip-row">
        ${state.basket.map((b, i) => `<button type="button" class="block-chip in-basket" data-modal-remove-basket="${i}">✕ [${escapeHtml(CATEGORY_LABELS[b.category] || '自訂')}] ${escapeHtml(b.label)}</button>`).join('')}
      </div>
      <div class="btn-row-inline" style="justify-content:flex-end;">
        <button type="button" class="btn btn-secondary" id="modalClearBasketBtn">清空混搭籃</button>
        <button type="button" class="btn btn-primary" id="modalGoCopilotBtn">⚡ 前往創作副駕組裝 Prompt</button>
      </div>
    `;
    $('modalClearBasketBtn').addEventListener('click', () => {
      state.basket = [];
      saveBasket();
      openBasketModal();
    });
    $('modalGoCopilotBtn').addEventListener('click', () => {
      $('basketModal').close();
      switchTab('copilot');
    });
  }
  $('basketModal').showModal();
}

function scoreMatchedWorks(idea, basket) {
  const qTokens = idea
    .replace(/[，。！？、,.!?\s]+/g, ' ')
    .split(' ')
    .filter((t) => t.length >= 2);
  const basketLabels = new Set(basket.map((b) => b.label));

  const scored = state.works.map((w) => {
    let score = w.isGallery ? 1.5 : 0;
    for (const b of w.blocks) {
      if (basketLabels.has(b.label)) score += 6;
    }
    for (const tok of qTokens) {
      if (w.searchHaystack.includes(tok.toLowerCase())) score += 2.5;
    }
    // Check 2-char Chinese bigrams from idea
    const cleanIdea = idea.replace(/[^\u4e00-\u9fff]/g, '');
    for (let i = 0; i < cleanIdea.length - 1; i += 2) {
      const bg = cleanIdea.slice(i, i + 2);
      if (w.searchHaystack.includes(bg)) score += 1.2;
    }
    return { work: w, score };
  });

  scored.sort((a, b) => b.score - a.score || b.work.numVal - a.work.numVal);
  return scored.slice(0, 3).map((s) => s.work);
}

function renderCopilot() {
  if (!state.works.length) return;
  const idea = $('copilotIdea').value.trim();
  const targetModel = $('copilotTargetModel').value;
  const aspect = $('copilotAspect').value;
  const hasApiKey = Boolean(state.cfg.geminiKey && state.cfg.geminiKey.trim());

  $('copilotModePill').textContent = hasApiKey ? '🔑 已設定 Gemini API Key' : '免 API Key 指令包模式';
  $('runDirectAiBtn').disabled = !hasApiKey;
  $('directAiHint').textContent = hasApiKey
    ? `將使用模型 ${state.cfg.geminiModel || 'gemini-2.5-flash'} 直接於站內生成（仍可隨時使用上方免 Key 指令包）。`
    : '目前為預設免 API Key 模式。若未來於「⚙️ 設定」填入 Gemini API Key，即可在站內直接呼叫生成結果。';

  const matched = scoreMatchedWorks(idea, state.basket);

  // Compute model recommendation across matched + basket-related works
  const related = state.works.filter((w) =>
    state.basket.length === 0 ? w.isGallery : w.blocks.some((b) => state.basket.some((x) => x.label === b.label))
  );
  let gWin = 0;
  let cWin = 0;
  let bothWin = 0;
  for (const r of related) {
    if (r.winnerModel === 'gemini') gWin++;
    else if (r.winnerModel === 'chatgpt') cWin++;
    else if (r.winnerModel === 'both') bothWin++;
  }
  const recommended =
    targetModel !== 'auto'
      ? targetModel
      : gWin >= cWin
        ? 'gemini'
        : 'chatgpt';
  const recText =
    recommended === 'gemini'
      ? 'Gemini (Nano Banana 2)'
      : recommended === 'chatgpt'
        ? 'ChatGPT Image'
        : '雙模型皆宜';

  $('modelAdviceBanner').innerHTML = `
    <strong>🎯 模型出圖建議：</strong>這類風格在您的歷史庫中，Gemini 入選 ${gWin} 次、ChatGPT 入選 ${cWin} 次、雙圖並列 ${bothWin} 次 → 建議優先嘗試 <strong>${escapeHtml(recText)}</strong>。
  `;

  const listEl = $('copilotMatchedWorks');
  const matchedKey = matched.map((w) => w.docId).join(',');
  if (matchedKey !== state.lastMatchedKey) {
    state.lastMatchedKey = matchedKey;
    listEl.innerHTML = matched
      .map((w) => {
        const imgId = w.winnerModel === 'chatgpt' && w.chatgptImgId ? w.chatgptImgId : (w.geminiImgId || w.chatgptImgId);
        return `
          <div class="matched-work-item" data-open-work="${escapeHtml(w.docId)}">
            <div class="matched-thumb">
              <div class="img-placeholder">...</div>
              <img alt="" data-thumb-id="${escapeHtml(imgId)}" data-thumb-sz="500" />
            </div>
            <div class="matched-info">
              <strong>#${String(w.numVal >= 0 ? w.numVal : w.fileName).padStart(4, '0')} ${escapeHtml(w.title)}</strong>
              <p>${escapeHtml(w.modifiedPrompt || w.originalPrompt || '')}</p>
            </div>
          </div>
        `;
      })
      .join('');
    thumbLoader.observeAll(listEl);
  }

  const basketLines = state.basket.length
    ? state.basket.map((b) => `- [${CATEGORY_LABELS[b.category] || '元素'}] ${b.label}${b.enTerm ? ` (${b.enTerm})` : ''}：參考語句「${b.snippet}」`).join('\n')
    : '- （尚未指定特定積木，請依想法與下列歷史風格發揮）';

  const refsLines = matched
    .map((w, idx) => `【參考作 ${idx + 1}：#${w.numVal}《${w.title}》】\n${(w.modifiedPrompt || w.originalPrompt || '').slice(0, 340)}`)
    .join('\n\n');

  const pack = `請扮演張文華醫師專屬的「AI 繪圖美學副駕」，根據我的想法、指定咒語積木與歷史代表作寫法，幫我設計可直接用來生圖的 Prompt。

【1. 我的新畫面想法】
${idea || '（請根據下列我選的積木與歷史美學 DNA，發想一幅具詩意與故事感的新作品）'}

【2. 我選用的風格與技法積木】
${basketLines}

【3. 目標模型與畫幅】
- 優先模型：${recText}
- 畫幅比例：${aspect}（請在 Prompt 結尾加上 --ar ${aspect} 或明確構圖比例描述）

【4. 請參考我過去驗證成功的寫法 DNA】
${refsLines}

【5. 請按以下格式輸出（繁體中文為主、關鍵術語括號附英文）】
1. **🎨 精修生圖 Prompt（推薦主版本）**：直接可用、層次完整，保留我喜歡「繁中描述＋括號英文技法詞」的風格。
2. **✨ 變化實驗版 Prompt（第二角度）**：在光影、視角或色調做一個大膽但合理的微調。
3. **💡 為什麼這樣下指令？（邊畫邊學對照）**：分別說明「主體 / 風格 / 光影 / 構圖」用了哪些關鍵詞來達成我要的氛圍，並點出沿用或延伸自上面哪一件歷史作品的技法。
4. **📝 關鍵修飾詞中英雙語小抄**：列出 3–4 個最核心的專業詞彙對照與效果說明。`;

  $('promptPackOutput').textContent = pack;
}

async function runDirectGemini() {
  const apiKey = (state.cfg.geminiKey || '').trim();
  if (!apiKey) {
    showToast('請先在「⚙️ 設定」填入 Gemini API Key');
    return;
  }
  const model = (state.cfg.geminiModel || 'gemini-2.5-flash').trim();
  const prompt = $('promptPackOutput').textContent;
  const btn = $('runDirectAiBtn');
  btn.disabled = true;
  btn.textContent = '⏳ 生成中...';

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }]
      })
    });
    const json = await res.json();
    const out = json?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('\n') || '';
    if (!out) {
      throw new Error(json?.error?.message || '未取得模型回覆');
    }
    $('directAiResult').textContent = out;
    $('directAiResult').hidden = false;
    $('copyDirectAiBtn').hidden = false;
    showToast('站內 Prompt 生成完成！');
  } catch (err) {
    showToast(`生成失敗：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ 站內直接生成 Prompt';
  }
}

// ==========================================================================
// Learning Studio & Bilingual Glossary
// ==========================================================================
function renderLearningStudio() {
  if (!state.works.length) return;
  const total = state.works.length;
  const galleryCount = state.works.filter((w) => w.isGallery).length;
  const dualImgWorks = state.works.filter((w) => w.geminiImgId && w.chatgptImgId);
  const dualPromptCount = state.works.filter((w) => w.hasDualPrompts).length;

  $('learningKpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">總累積創作筆記</div>
      <div class="kpi-value">${total}</div>
      <div class="kpi-sub">${dualPromptCount} 篇含雙版改寫對照</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">雲巔美術館入選 (V)</div>
      <div class="kpi-value">${galleryCount}</div>
      <div class="kpi-sub">入選率 ${Math.round((galleryCount / total) * 100)}%</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">雙模型同場 PK 件數</div>
      <div class="kpi-value">${dualImgWorks.length}</div>
      <div class="kpi-sub">Gemini vs ChatGPT 直接對比</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">雙語活字典詞條</div>
      <div class="kpi-value">${state.glossary.length}</div>
      <div class="kpi-sub">全部附帶實作作品範例</div>
    </div>
  `;

  function countWinners(arr) {
    let g = 0, c = 0, b = 0, o = 0;
    for (const w of arr) {
      if (w.winnerModel === 'gemini') g++;
      else if (w.winnerModel === 'chatgpt') c++;
      else if (w.winnerModel === 'both') b++;
      else o++;
    }
    return { g, c, b, o, n: arr.length || 1 };
  }

  const allW = countWinners(state.works);
  const h2h = countWinners(dualImgWorks);
  const pct = (v, n) => `${((v / n) * 100).toFixed(1)}%`;

  const srcWorksCountEl = $('glossarySourceWorksCount');
  if (srcWorksCountEl) {
    srcWorksCountEl.textContent = String(total);
  }

  $('modelWinBars').innerHTML = `
    <div class="win-bar-group">
      <div class="win-bar-title"><strong>全庫 ${total} 件入選分佈</strong><span>G:${allW.g} / 雙:${allW.b} / C:${allW.c} / 其他:${allW.o}</span></div>
      <div class="win-bar-track">
        <div class="seg-gemini" style="width:${pct(allW.g, allW.n)}"></div>
        <div class="seg-both" style="width:${pct(allW.b, allW.n)}"></div>
        <div class="seg-chatgpt" style="width:${pct(allW.c, allW.n)}"></div>
        <div class="seg-other" style="width:${pct(allW.o, allW.n)}"></div>
      </div>
    </div>
    <div class="win-bar-group">
      <div class="win-bar-title"><strong>雙圖同場 PK（${dualImgWorks.length} 件）</strong><span>G:${h2h.g} / 雙:${h2h.b} / C:${h2h.c} / 其他:${h2h.o}</span></div>
      <div class="win-bar-track">
        <div class="seg-gemini" style="width:${pct(h2h.g, h2h.n)}"></div>
        <div class="seg-both" style="width:${pct(h2h.b, h2h.n)}"></div>
        <div class="seg-chatgpt" style="width:${pct(h2h.c, h2h.n)}"></div>
        <div class="seg-other" style="width:${pct(h2h.o, h2h.n)}"></div>
      </div>
      <div class="win-legend">
        <span><i class="dot seg-gemini"></i>Gemini (Nano Banana)</span>
        <span><i class="dot seg-both"></i>雙圖並列</span>
        <span><i class="dot seg-chatgpt"></i>ChatGPT Image</span>
        <span><i class="dot seg-other"></i>未上架/待定</span>
      </div>
    </div>
  `;

  // Style-by-model matrix
  const styleStats = new Map();
  for (const w of state.works) {
    for (const b of w.blocks) {
      if (b.category !== 'style') continue;
      if (!styleStats.has(b.label)) styleStats.set(b.label, []);
      styleStats.get(b.label).push(w);
    }
  }
  const topStyles = [...styleStats.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 6);

  $('styleModelMatrix').innerHTML = topStyles
    .map(([label, arr]) => {
      const s = countWinners(arr);
      return `
        <div class="matrix-row">
          <span>${escapeHtml(label)}</span>
          <div class="win-bar-track" style="height:10px;">
            <div class="seg-gemini" style="width:${pct(s.g, s.n)}"></div>
            <div class="seg-both" style="width:${pct(s.b, s.n)}"></div>
            <div class="seg-chatgpt" style="width:${pct(s.c, s.n)}"></div>
            <div class="seg-other" style="width:${pct(s.o, s.n)}"></div>
          </div>
          <span class="muted-label">G:${s.g} 雙:${s.b} C:${s.c}</span>
        </div>
      `;
    })
    .join('');

  // Top 12 Style Spectrum
  const blockCounts = new Map();
  for (const w of state.works) {
    for (const b of w.blocks) {
      if (b.category === 'aspectRatio') continue;
      const cur = blockCounts.get(b.label) || { count: 0, category: b.category };
      cur.count++;
      blockCounts.set(b.label, cur);
    }
  }
  const top12 = [...blockCounts.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 12);
  const maxCnt = top12[0]?.[1].count || 1;

  $('styleSpectrum').innerHTML = top12
    .map(([label, info]) => `
      <button type="button" class="spectrum-btn" data-jump-block="${escapeHtml(label)}" data-jump-cat="${escapeHtml(info.category)}">
        <span>${escapeHtml(label)}</span>
        <div class="spectrum-bar-bg"><div class="spectrum-bar-fill" style="width:${Math.round((info.count / maxCnt) * 100)}%"></div></div>
        <span class="muted-label" style="text-align:right;">${info.count} 篇</span>
      </button>
    `)
    .join('');

  renderGlossaryList();
}

function renderGlossaryList() {
  const q = state.glossarySearch.trim().toLowerCase();
  const cat = state.glossaryCat;
  const filtered = state.glossary.filter((g) => {
    if (cat !== 'all' && g.category !== cat) return false;
    if (q) {
      const hay = `${g.termZh} ${g.termEn} ${g.explanation}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  $('glossaryTotalBadge').textContent = String(filtered.length);
  const slice = filtered.slice(0, state.glossaryLimit);
  const listEl = $('glossaryList');

  if (slice.length === 0) {
    listEl.innerHTML = '<div class="muted-label">找不到符合的詞條。</div>';
    $('glossaryLoadMoreWrap').hidden = true;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const g of slice) {
    const docIds = safeJsonParse(g.exampleDocIdsJson, []);
    const inB = isInBasket(g.termZh);
    const catKey = GLOSSARY_CAT_TO_KEY[g.category] || 'custom';
    const card = document.createElement('article');
    card.className = 'glossary-card';
    card.innerHTML = `
      <div class="glossary-top">
        <div>
          <div class="glossary-term-zh">${escapeHtml(g.termZh)}</div>
          ${g.termEn ? `<div class="glossary-term-en">${escapeHtml(g.termEn)}</div>` : ''}
        </div>
        <span class="badge badge-neutral">${escapeHtml(g.category)} · ${g.count} 篇</span>
      </div>
      <p class="glossary-expl">${escapeHtml(g.explanation)}</p>
      <div class="btn-row-inline" style="margin-top:auto;">
        <button type="button" class="btn btn-chip${inB ? ' in-basket' : ''}" data-glossary-basket="${escapeHtml(g.termZh)}" data-glossary-en="${escapeHtml(g.termEn || '')}" data-glossary-cat="${escapeHtml(catKey)}">${inB ? '✓ 已在混搭籃' : '＋ 加入混搭籃'}</button>
        <button type="button" class="btn-link" data-expand-examples="${escapeHtml(g.termKey)}" data-ex-count="${docIds.length}" aria-expanded="false">查看實例畫作 (${docIds.length}) ▾</button>
      </div>
      <div class="glossary-examples" id="gex_${escapeHtml(g.termKey)}" hidden></div>
    `;
    frag.appendChild(card);
  }

  listEl.innerHTML = '';
  listEl.appendChild(frag);
  $('glossaryLoadMoreWrap').hidden = filtered.length <= slice.length;
}

// ==========================================================================
// Tab Switching & Event Wiring
// ==========================================================================
function switchTab(tabName) {
  state.activeTab = tabName;
  for (const btn of document.querySelectorAll('.nav-tab')) {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  $('tabGallery').hidden = tabName !== 'gallery';
  $('tabCopilot').hidden = tabName !== 'copilot';
  $('tabLearning').hidden = tabName !== 'learning';
}

function wireEvents() {
  setupDialogLightDismiss($('workModal'));
  setupDialogLightDismiss($('imageZoomModal'));
  setupDialogLightDismiss($('basketModal'));
  setupDialogLightDismiss($('settingsModal'));

  $('workModalPrevBtn')?.addEventListener('click', () => navigateWorkModal(-1));
  $('workModalNextBtn')?.addEventListener('click', () => navigateWorkModal(1));
  document.addEventListener('keydown', (e) => {
    const workDialog = $('workModal');
    const zoomDialog = $('imageZoomModal');
    if (!workDialog?.open || zoomDialog?.open) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      navigateWorkModal(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      navigateWorkModal(1);
    }
  });

  $('toast').addEventListener('click', () => {
    clearTimeout(toastTimer);
    $('toast').hidden = true;
  });

  for (const closeBtn of document.querySelectorAll('[data-close-dialog]')) {
    closeBtn.addEventListener('click', () => {
      $(closeBtn.dataset.closeDialog)?.close();
    });
  }

  // Unlock form
  $('unlockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('unlockError').hidden = true;
    const btn = $('unlockSubmitBtn');
    btn.disabled = true;
    btn.textContent = '連線驗證中...';
    state.cfg.gasUrl = $('unlockGasUrl').value.trim();
    state.cfg.token = $('unlockToken').value.trim();
    saveConfig();
    try {
      await fetchLiveFromGas(true);
      $('unlockView').hidden = true;
      $('studioApp').hidden = false;
      maybeAutoWeeklySync();
      consumePendingExtensionIdea();
    } catch (err) {
      $('unlockError').textContent = `解鎖失敗：${err.message}`;
      $('unlockError').hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = '解鎖進入畫坊';
    }
  });

  // Topbar actions
  for (const tabBtn of document.querySelectorAll('.nav-tab')) {
    tabBtn.addEventListener('click', () => switchTab(tabBtn.dataset.tab));
  }
  $('basketToggleBtn').addEventListener('click', openBasketModal);
  $('themeToggleBtn').addEventListener('click', () => {
    applyTheme(document.body.dataset.theme === 'obsidian' ? 'ricepaper' : 'obsidian');
  });
  $('cloudSyncBtn')?.addEventListener('click', () => runCloudSync({ silent: false }));
  $('refreshBtn').addEventListener('click', async () => {
    try {
      await fetchLiveFromGas(true);
    } catch (err) {
      showToast(`重新同步失敗：${err.message}`);
    }
  });
  $('settingsBtn').addEventListener('click', () => {
    $('settingsGasUrl').value = state.cfg.gasUrl || '';
    $('settingsToken').value = state.cfg.token || '';
    $('settingsGeminiKey').value = state.cfg.geminiKey || '';
    $('settingsGeminiModel').value = state.cfg.geminiModel || 'gemini-2.5-flash';
    if ($('settingsAutoWeeklySync')) {
      $('settingsAutoWeeklySync').checked = state.cfg.autoWeeklySync !== false;
    }
    $('settingsModal').showModal();
  });
  $('openApiKeySettingsBtn').addEventListener('click', () => $('settingsBtn').click());

  // Settings form
  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.cfg.gasUrl = $('settingsGasUrl').value.trim();
    state.cfg.token = $('settingsToken').value.trim();
    state.cfg.geminiKey = $('settingsGeminiKey').value.trim();
    state.cfg.geminiModel = $('settingsGeminiModel').value.trim() || 'gemini-2.5-flash';
    if ($('settingsAutoWeeklySync')) {
      state.cfg.autoWeeklySync = $('settingsAutoWeeklySync').checked;
    }
    saveConfig();
    $('settingsModal').close();
    renderCopilot();
    try {
      await fetchLiveFromGas(true);
    } catch (err) {
      showToast(`連線失敗：${err.message}`);
    }
  });
  $('clearThumbCacheBtn').addEventListener('click', async () => {
    await thumbCache.clear();
    showToast('已清除本機縮圖快取');
  });
  $('logoutBtn').addEventListener('click', async () => {
    localStorage.removeItem(CFG_STORAGE_KEY);
    localStorage.removeItem(DATA_CACHE_KEY);
    localStorage.removeItem(DATA_UPDATED_SIGNAL_KEY);
    await thumbCache.deleteMeta(DATA_CACHE_KEY);
    location.reload();
  });

  // Gallery filters
  const debouncedGallerySearch = debounce((val) => {
    state.filters.search = val;
    applyGalleryFilters();
  }, 150);
  $('gallerySearch').addEventListener('input', (e) => {
    debouncedGallerySearch(e.target.value);
  });
  $('galleryBlockCategory').addEventListener('change', (e) => {
    state.filters.blockCategory = e.target.value;
    populateBlockLabelOptions();
    applyGalleryFilters();
  });
  $('galleryBlockLabel').addEventListener('change', (e) => {
    state.filters.blockLabel = e.target.value;
    applyGalleryFilters();
  });
  $('gallerySort').addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    if (state.filters.sort === 'random') {
      for (const w of state.works) state.randomSeedMap.set(w.docId, Math.random());
    }
    applyGalleryFilters();
  });
  $('statusFilterChips').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-chip');
    if (!btn) return;
    for (const c of $('statusFilterChips').querySelectorAll('.filter-chip')) {
      c.classList.toggle('is-active', c === btn);
    }
    state.filters.status = btn.dataset.status;
    applyGalleryFilters();
  });
  $('resetFiltersBtn').addEventListener('click', () => {
    state.filters = { search: '', status: 'all', blockCategory: '', blockLabel: '', sort: 'num-desc' };
    $('gallerySearch').value = '';
    $('galleryBlockCategory').value = '';
    populateBlockLabelOptions();
    $('gallerySort').value = 'num-desc';
    for (const c of $('statusFilterChips').querySelectorAll('.filter-chip')) {
      c.classList.toggle('is-active', c.dataset.status === 'all');
    }
    applyGalleryFilters();
  });
  $('loadMoreBtn').addEventListener('click', () => {
    state.galleryLimit += 24;
    renderGalleryGrid();
  });

  // Gallery card clicks (switch dual image / add block / open modal)
  $('galleryGrid').addEventListener('click', (e) => {
    const switchBtn = e.target.closest('[data-switch-model]');
    if (switchBtn) {
      e.stopPropagation();
      const card = switchBtn.closest('.work-card');
      const img = card.querySelector('.card-media img');
      const pills = switchBtn.parentElement.querySelectorAll('.switch-pill');
      for (const p of pills) p.classList.toggle('is-active', p === switchBtn);
      img.dataset.thumbId = switchBtn.dataset.imgId;
      img.dataset.loaded = '0';
      thumbLoader.loadImmediate(img);
      return;
    }

    const blockBtn = e.target.closest('[data-block-label]');
    if (blockBtn) {
      const work = state.worksById.get(blockBtn.dataset.docId);
      const block = work?.blocks.find((b) => b.label === blockBtn.dataset.blockLabel);
      if (block) toggleBasketBlock(block);
      return;
    }

    const openEl = e.target.closest('[data-open-work]');
    if (openEl) {
      openWorkModal(openEl.dataset.openWork);
    }
  });

  // Basket modal remove
  $('basketModalBody').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-modal-remove-basket]');
    if (!rm) return;
    state.basket.splice(Number(rm.dataset.modalRemoveBasket), 1);
    saveBasket();
    openBasketModal();
  });

  // Copilot events
  const debouncedCopilotRender = debounce(renderCopilot, 180);
  $('copilotIdea').addEventListener('input', debouncedCopilotRender);
  $('copilotTargetModel').addEventListener('change', renderCopilot);
  $('copilotAspect').addEventListener('change', renderCopilot);
  document.querySelector('.quick-ideas').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-idea]');
    if (!chip) return;
    $('copilotIdea').value = chip.dataset.idea;
    renderCopilot();
  });
  $('copilotBasketChips').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove-basket]');
    if (!rm) return;
    state.basket.splice(Number(rm.dataset.removeBasket), 1);
    saveBasket();
  });
  $('clearBasketBtn').addEventListener('click', () => {
    state.basket = [];
    saveBasket();
  });
  $('randomMixBtn').addEventListener('click', () => {
    const pool = new Map();
    for (const w of state.works) {
      for (const b of w.blocks) {
        if (b.category !== 'aspectRatio') pool.set(b.label, b);
      }
    }
    const all = [...pool.values()];
    const picked = [];
    while (picked.length < 3 && all.length > 0) {
      const idx = Math.floor(Math.random() * all.length);
      picked.push(all.splice(idx, 1)[0]);
    }
    for (const p of picked) {
      if (!isInBasket(p.label)) state.basket.push(p);
    }
    saveBasket();
    showToast('已隨機混搭 3 塊美學積木！');
  });
  $('addCustomBlockBtn').addEventListener('click', () => {
    const val = $('customBlockInput').value.trim();
    if (!val) return;
    if (!isInBasket(val)) {
      state.basket.push({ category: 'custom', label: val, enTerm: '', snippet: val });
      saveBasket();
    }
    $('customBlockInput').value = '';
  });
  $('customBlockInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('addCustomBlockBtn').click();
    }
  });
  $('copilotMatchedWorks').addEventListener('click', (e) => {
    const item = e.target.closest('[data-open-work]');
    if (item) openWorkModal(item.dataset.openWork);
  });
  $('copyPromptPackBtn').addEventListener('click', () => {
    copyText($('promptPackOutput').textContent, '已複製大師指令包！可直接貼進 Chrome Gemini App');
  });
  $('runDirectAiBtn').addEventListener('click', runDirectGemini);
  $('copyDirectAiBtn').addEventListener('click', () => {
    copyText($('directAiResult').textContent, '已複製 AI 生成結果');
  });

  // Learning & Glossary events
  $('styleSpectrum').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-jump-block]');
    if (!btn) return;
    state.filters.blockCategory = btn.dataset.jumpCat;
    $('galleryBlockCategory').value = btn.dataset.jumpCat;
    populateBlockLabelOptions();
    state.filters.blockLabel = btn.dataset.jumpBlock;
    $('galleryBlockLabel').value = btn.dataset.jumpBlock;
    applyGalleryFilters();
    switchTab('gallery');
  });
  const debouncedGlossarySearch = debounce((val) => {
    state.glossarySearch = val;
    state.glossaryLimit = 36;
    renderGlossaryList();
  }, 150);
  $('glossarySearch').addEventListener('input', (e) => {
    debouncedGlossarySearch(e.target.value);
  });
  $('glossaryCatChips').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-chip');
    if (!btn) return;
    for (const c of $('glossaryCatChips').querySelectorAll('.filter-chip')) {
      c.classList.toggle('is-active', c === btn);
    }
    state.glossaryCat = btn.dataset.cat;
    state.glossaryLimit = 36;
    renderGlossaryList();
  });
  $('glossaryMoreBtn').addEventListener('click', () => {
    state.glossaryLimit += 36;
    renderGlossaryList();
  });
  $('glossaryList').addEventListener('click', (e) => {
    const addBtn = e.target.closest('[data-glossary-basket]');
    if (addBtn) {
      toggleBasketBlock({
        category: addBtn.dataset.glossaryCat || 'custom',
        label: addBtn.dataset.glossaryBasket,
        enTerm: addBtn.dataset.glossaryEn || '',
        snippet: addBtn.dataset.glossaryBasket
      });
      return;
    }

    const expBtn = e.target.closest('[data-expand-examples]');
    if (expBtn) {
      const key = expBtn.dataset.expandExamples;
      const box = $(`gex_${key}`);
      if (!box) return;
      const count = expBtn.dataset.exCount || '0';
      if (!box.hidden) {
        box.hidden = true;
        expBtn.textContent = `查看實例畫作 (${count}) ▾`;
        expBtn.setAttribute('aria-expanded', 'false');
        return;
      }
      const entry = state.glossary.find((g) => g.termKey === key);
      const docIds = safeJsonParse(entry?.exampleDocIdsJson, []).slice(0, 6);
      box.innerHTML = docIds
        .map((id) => {
          const w = state.worksById.get(id);
          if (!w) return '';
          const imgId = w.geminiImgId || w.chatgptImgId;
          return `
            <div class="example-mini" data-open-work="${escapeHtml(w.docId)}">
              <div class="example-mini-img">
                <div class="img-placeholder">...</div>
                <img alt="" data-thumb-id="${escapeHtml(imgId)}" data-thumb-sz="400" />
              </div>
              <div>#${escapeHtml(w.num)} ${escapeHtml(w.title.slice(0, 6))}</div>
            </div>
          `;
        })
        .join('');
      box.hidden = false;
      expBtn.textContent = `收合實例畫作 (${count}) ▴`;
      expBtn.setAttribute('aria-expanded', 'true');
      thumbLoader.observeAll(box);
      return;
    }

    const openEx = e.target.closest('[data-open-work]');
    if (openEx) {
      openWorkModal(openEx.dataset.openWork);
    }
  });

  // Cross-tab / Side-panel <-> Full-page live state sync
  window.addEventListener('storage', async (e) => {
    if (e.key === THEME_STORAGE_KEY && e.newValue) {
      applyTheme(e.newValue);
    } else if (e.key === BASKET_STORAGE_KEY) {
      try {
        state.basket = JSON.parse(e.newValue || '[]');
      } catch {
        state.basket = [];
      }
      updateBasketUI();
    } else if (e.key === CFG_STORAGE_KEY && e.newValue) {
      try {
        state.cfg = { ...state.cfg, ...JSON.parse(e.newValue) };
        renderCopilot();
      } catch {
        // ignore
      }
    } else if (e.key === DATA_UPDATED_SIGNAL_KEY && e.newValue) {
      try {
        const latest = await loadCachedPayload();
        if (latest) hydrateDataPayload(latest);
      } catch {
        // ignore
      }
    }
  });
}

function injectIdeaIntoCopilot(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  $('copilotIdea').value = clean;
  switchTab('copilot');
  renderCopilot();
  showToast('已從網頁帶入靈感至創作副駕');
}

async function consumePendingExtensionIdea() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  try {
    const res = await chrome.storage.local.get('pendingIdea');
    if (res && res.pendingIdea) {
      await chrome.storage.local.remove('pendingIdea');
      injectIdeaIntoCopilot(res.pendingIdea);
    }
  } catch {
    // Ignore outside extension context
  }
}

// ==========================================================================
// Init
// ==========================================================================
(function init() {
  applyTheme(localStorage.getItem(THEME_STORAGE_KEY) || 'obsidian');
  loadSavedConfig();
  wireEvents();

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const isExtension = typeof chrome !== 'undefined' && Boolean(chrome.runtime?.getURL);
  const isFullPageTab = new URLSearchParams(location.search).get('fullpage') === '1';
  if (isExtension && !isFullPageTab && $('openFullPageBtn')) {
    $('openFullPageBtn').hidden = false;
    $('openFullPageBtn').addEventListener('click', () => {
      window.open(chrome.runtime.getURL('sidepanel/index.html?fullpage=1'), '_blank');
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'STUDIO_INJECT_IDEA' && msg.text) {
        if (chrome.storage?.local) {
          chrome.storage.local.remove('pendingIdea').catch(() => {});
        }
        injectIdeaIntoCopilot(msg.text);
      }
    });
  }

  if (state.cfg.gasUrl && state.cfg.token) {
    enterStudio().then(() => consumePendingExtensionIdea());
  } else {
    $('unlockView').hidden = false;
    $('studioApp').hidden = true;
  }
})();
