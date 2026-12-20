const DATA_RO = 'https://db-ro.re8ch.com/catalog/v1', DATA_RW = 'https://db-rw.re8ch.com/catalog/v1', AUTH = 'https://auth.re8ch.com/auth/v1';
const OAUTH_CLIENT_ID = '78b8cdcf-444a-43c1-aa22-c7947046e481';
const KEY = 're8ch.catalog.access-token', PKCE_KEY = 're8ch.catalog.pkce';
const views = {
  market: ['服务市场', '/services', '浏览组织可购买的服务，查看计量与价格。'],
  consumption: ['我的消费', '/subscriptions', '当前组织的订阅与权益。'],
  products: ['我的产品', '/services', '组织签发的商品、价格版本与发布状态。'],
  credits: ['Credits', '/credits', 'Credit 余额、充值与消费流水；不计入供应商收益。'],
  earnings: ['供应商收入', '/earnings', '供应商收入、平台费与退款。'],
  resources: ['外援资源', '/resources', '组织拥有的算力、MCP 工具与集群入口。'],
  api: ['API 契约', null, '订单与订阅直接调用数据库接口，Billing 负责结算。'],
};
const preview = [
  { name: 'Bifurcate Compute', kind: '外援算力', description: '按能力、地区与 meter 合同表达组织拥有的计算资源。', meter: 'compute_second' },
  { name: 'ConnecTool MCP', kind: 'AI 工具', description: '通过 HTTPS、OAuth metadata 与工具清单验证远程 MCP 服务。', meter: 'tool_call' },
  { name: 'AmongClusters', kind: '集群与设备', description: '登记 Kubernetes 集群和 SSH 设备能力；平台不保存凭据、不执行 SSH。', meter: 'resource_hour' },
];
const providers = { bifurcate: ['Bifurcate', '外援算力'], connectool: ['ConnecTool', 'AI 工具'], among_clusters: ['AmongClusters', '集群与设备'] };
const endpoints = [
  { method: 'GET', path: '/context', description: '当前用户、active organization 与成员角色' },
  { method: 'GET', path: '/services', description: '市场和组织签发的商品' },
  { method: 'POST', path: '/services', description: '创建组织商品', fields: [['serviceRef', '商品编号'], ['name', '商品名称'], ['description', '商品说明'], ['endpointRef', '交付端点'], ['pricingMode', '计价模式']] },
  { method: 'PATCH', path: '/services/{serviceRef}', description: '更新商品草稿', pathFields: [['serviceRef', '商品编号']], fields: [['name', '商品名称'], ['description', '商品说明'], ['endpointRef', '交付端点'], ['pricingMode', '计价模式'], ['lifecycle', '生命周期']] },
  { method: 'POST', path: '/services/{serviceRef}/prices', description: '发布不可变价格版本', pathFields: [['serviceRef', '商品编号']], fields: [['fixedAmountMinor', '固定价格（最小货币单位）', 'number'], ['sourceRef', '价格来源']] },
  { method: 'POST', path: '/services/{serviceRef}/dependencies', description: '声明商品依赖', pathFields: [['serviceRef', '商品编号']], fields: [['dependencyServiceRef', '依赖商品编号'], ['relationship', '关系：requires / bundles / recommends']] },
  { method: 'POST', path: '/services/{serviceRef}/publish', description: '健康校验后发布商品', pathFields: [['serviceRef', '商品编号']] },
  { method: 'POST', path: '/resources', description: '登记外援资源', fields: [['providerKind', '提供方'], ['spec', '资源规格（JSON）', 'json']] },
  { method: 'POST', path: '/quotes', description: '冻结价格并预留 Credits', fields: [['accountId', 'Credit 账户 ID'], ['serviceRef', '商品编号'], ['scopeHash', '交付范围哈希'], ['expiresAt', '过期时间'], ['idempotencyKey', '幂等键']] },
  { method: 'POST', path: '/quotes/{quoteId}/confirm', description: '确认报价并创建 entitlement', pathFields: [['quoteId', '报价 ID']] },
  { method: 'GET', path: '/subscriptions', description: '消费组织的订阅与权益' },
  { method: 'GET', path: '/usage', description: '逐项用量与 Credit 扣款' },
  { method: 'GET', path: '/credits', description: 'Credit 钱包；充值与供应商收益分账' },
  { method: 'GET', path: '/earnings', description: '供应商收益、平台费与退款；不包含 Credit 充值' },
];
// Lucide-style outline icons, inlined so the page needs no third-party script under its CSP.
const icons = {
  store: '<path d="M3 9.5 4.6 4h14.8L21 9.5"/><path d="M3 9.5h18v1a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z"/><path d="M5 13v7h14v-7"/><path d="M10 20v-4h4v4"/>',
  receipt: '<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  package: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  coins: '<circle cx="9" cy="9" r="5"/><path d="M14.6 10.2A5 5 0 1 1 10.2 19"/><path d="M9 7v4"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  code: '<path d="m9 8-4 4 4 4M15 8l4 4-4 4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="M12 8v4M12 16h.01"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${icons[name] || ''}</svg>`;
const $ = s => document.querySelector(s), token = () => sessionStorage.getItem(KEY) || '';
const esc = v => { const d = document.createElement('div'); d.textContent = String(v ?? ''); return d.innerHTML; };
const initials = name => { const words = String(name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/); return (words.length > 1 ? words.map(w => [...w][0]).join('') : [...words[0]].slice(0, 2).join('')).slice(0, 2).toUpperCase() || '?'; };
let hive = null;

async function ledgerRpc(name, body = {}) {
  if (!token()) throw Error('AUTH_REQUIRED');
  const response = await fetch('https://db-rw.re8ch.com/identity/rest/v1/rpc/' + name, {
    method: 'POST', cache: 'no-store', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Object.assign(Error('Ledger ' + response.status), { status: response.status });
  return response.json();
}
async function request(path, options = {}) {
  if (path === '/context') return (await ledgerRpc('billing_wallets')).context;
  if (['/services', '/subscriptions', '/usage', '/earnings', '/orders'].includes(path)
      && (options.method || 'GET') === 'GET') return ledgerRpc('catalog_' + path.slice(1));
  if (options.method === 'POST') {
    if (path === '/quotes') {
      const {accountId, serviceRef, scopeHash, expiresAt, idempotencyKey} = options.body;
      return ledgerRpc('catalog_reserve', {p_account: accountId, p_service_ref: serviceRef,
        p_scope_hash: scopeHash, p_expires: expiresAt, p_idempotency_key: idempotencyKey});
    }
    const confirm = path.match(/^\/quotes\/([^/]+)\/confirm$/);
    if (confirm) return ledgerRpc('catalog_confirm', {p_quote: decodeURIComponent(confirm[1])});
  }
  if (path === '/credits') return ledgerRpc('billing_wallets');
  if (!token()) throw Error('AUTH_REQUIRED');
  const method = options.method || 'GET', headers = { Authorization: `Bearer ${token()}` };
  if (options.body) headers['Content-Type'] = 'application/json';
  const base = method === 'GET' || method === 'HEAD' ? DATA_RO : DATA_RW;
  const r = await fetch(base + path, { method, headers, body: options.body ? JSON.stringify(options.body) : undefined, cache: 'no-store' }), d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const error = Error(d.error || `Catalog API ${r.status}`);
    error.status = r.status;
    throw error;
  }
  return d;
}

const sessionRejected = error => error?.status === 401 || error?.status === 403 || error?.message === 'AUTH_REQUIRED';

// Honeycomb engine, shared by User Hub and Catalog. Each .hex in a .hex-comb
// has a size of 1–3 (data-hex-size, else the comb's data-hex-rhythm) and is
// centred first-fit on a cell of one pointy-top lattice whose pitch is
// --hex-w + --hex-gap. A size-k tile is k pitches wide and is only placed where
// it overlaps no earlier tile, so mixed sizes interlock at any width.
const hexAppearanceKey = 're8ch.honeycomb';
const hexPalette = { accent: 'var(--accent)', teal: '#0f766e', green: '#15803d', amber: '#b45309', rose: '#be123c', violet: '#6d28d9', slate: '#475569' };
const hexDefaults = { tint: 'accent', palette: 'spectrum', fill: 0.06, edge: 0.4, field: 0.5, rhythm: 'staggered', motion: 'float' };
const hexColor = (value) => hexPalette[value] || (/^#[0-9a-f]{6}$/i.test(value || '') ? value : '');
const hexClamp = (value, min, max, fallback) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback;
function readHexAppearance() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(hexAppearanceKey) || '{}') || {}; } catch { saved = {}; }
  return {
    tint: hexColor(saved.tint) ? saved.tint : hexDefaults.tint,
    palette: saved.palette === 'mono' ? 'mono' : 'spectrum',
    fill: hexClamp(saved.fill, 0, 0.5, hexDefaults.fill),
    edge: hexClamp(saved.edge, 0.1, 1, hexDefaults.edge),
    field: hexClamp(saved.field, 0, 1, hexDefaults.field),
    rhythm: saved.rhythm === 'uniform' ? 'uniform' : 'staggered',
    motion: saved.motion === 'still' ? 'still' : 'float',
  };
}
let hexAppearance = readHexAppearance();
let hexFloat = null;
function applyHexAppearance(changes) {
  if (changes) {
    hexAppearance = { ...hexAppearance, ...changes };
    try { localStorage.setItem(hexAppearanceKey, JSON.stringify(hexAppearance)); } catch { /* the page still applies it */ }
  }
  const root = document.documentElement.style;
  root.setProperty('--hex-tint', hexColor(hexAppearance.tint));
  root.setProperty('--hex-alpha', hexAppearance.fill);
  root.setProperty('--hex-edge', hexAppearance.edge);
  root.setProperty('--hex-field', hexAppearance.field);
  hexFloat?.refresh();
  if (!changes || 'rhythm' in changes || 'palette' in changes)
    for (const comb of document.querySelectorAll('.hex-comb')) layoutHoneycomb(comb, true);
}

const hexRoot3 = Math.sqrt(3);
const hexAxes = [[1, 0], [0.5, hexRoot3 / 2], [0.5, -hexRoot3 / 2]];
// Lattice cell centre in pitch units; odd rows sit half a pitch to the right.
const hexCentre = (col, row) => [col + (row & 1) / 2 + 0.5, row * hexRoot3 / 2];
// Two same-orientation hexagons overlap unless an edge normal separates them.
const hexOverlap = (dx, dy, a, b) => hexAxes.every(([nx, ny]) => Math.abs(dx * nx + dy * ny) < (a + b) / 2 - 1e-6);
function packHoneycomb(sizes, span) {
  const placed = [];
  const fits = (x, y, k) => x - k / 2 > -1e-6 && x + k / 2 < span + 1e-6 &&
    placed.every((tile) => !hexOverlap(tile.x - x, tile.y - y, tile.k, k));
  // Back-fill at most one row above the previous tile so reading order holds.
  let floor = 0;
  for (const want of sizes) {
    const k = Math.max(1, Math.min(3, Math.floor(span), Math.round(want) || 1));
    let spot = null;
    for (let row = Math.max(0, floor - 1); !spot && row < floor + 12; row += 1) {
      for (let col = 0; !spot && col < Math.ceil(span); col += 1) {
        const [x, y] = hexCentre(col, row);
        if (fits(x, y, k)) spot = { x, y, k, row };
      }
    }
    if (!spot) return null;
    placed.push(spot); floor = spot.row;
  }
  return placed;
}
const hexHash = (text) => [...`${text}`].reduce((hash, char) => (hash * 31 + char.codePointAt(0)) >>> 0, 7);
function hexTileSize(item, comb, index) {
  if (hexAppearance.rhythm === 'uniform') return 1;
  if (Number(item.dataset.hexSize)) return Number(item.dataset.hexSize);
  const rhythm = `${comb.dataset.hexRhythm || ''}`.split(',').map(Number).filter(Boolean);
  return rhythm.length ? rhythm[index % rhythm.length] : 1;
}
function tintHex(item) {
  const own = hexColor(item.dataset.hexTint);
  const keys = Object.keys(hexPalette);
  const tint = own || (hexAppearance.palette === 'spectrum' ? hexPalette[keys[hexHash(item.dataset.hexKey || item.title || item.textContent) % keys.length]] : '');
  if (tint) item.style.setProperty('--hex-tint', tint); else item.style.removeProperty('--hex-tint');
  const alpha = item.dataset.hexAlpha;
  if (alpha != null && alpha !== '') item.style.setProperty('--hex-alpha', hexClamp(alpha, 0, 1, hexDefaults.fill)); else item.style.removeProperty('--hex-alpha');
}
function layoutHoneycomb(comb, force = false) {
  const width = comb.clientWidth;
  if (!width) return;
  const style = getComputedStyle(comb);
  const size = parseFloat(style.getPropertyValue('--hex-w')) || 96;
  const gap = parseFloat(style.getPropertyValue('--hex-gap')) || 8;
  const pitch = size + gap;
  const span = Math.max(1, Math.min(Number(comb.dataset.hexMax) || Infinity, (width + gap) / pitch));
  const items = [...comb.querySelectorAll(':scope > .hex')].filter((item) => !item.hidden && !item.classList.contains('hidden'));
  const sizes = items.map((item, index) => hexTileSize(item, comb, index));
  const key = `${span.toFixed(3)}:${pitch}:${sizes.join('')}:${hexAppearance.palette}`;
  if (!force && comb.dataset.hexLayout === key) return;
  comb.dataset.hexLayout = key;
  if (force) delete comb.dataset.hexReady;
  // Under one and a half pitches no row can offset, so tiles stack instead.
  const placed = span < 1.5
    ? items.map((_, index) => ({ x: span / 2, y: index * (2 / hexRoot3 + gap / pitch), k: 1 }))
    : packHoneycomb(sizes, span);
  if (!placed) return;
  let top = Infinity; let bottom = -Infinity; let left = Infinity; let right = -Infinity;
  const boxes = placed.map(({ x, y, k }) => {
    const w = k * pitch - gap; const h = w * 2 / hexRoot3;
    const box = { k, w, h, left: (x - k / 2) * pitch + gap / 2, top: y * pitch - h / 2 };
    top = Math.min(top, box.top); bottom = Math.max(bottom, box.top + h);
    left = Math.min(left, box.left); right = Math.max(right, box.left + w);
    return box;
  });
  const shift = comb.dataset.hexAlign === 'center' ? (width - (right - left)) / 2 - left : -left;
  items.forEach((item, index) => {
    const box = boxes[index];
    item.dataset.hexSpan = box.k;
    Object.assign(item.style, { left: `${box.left + shift}px`, top: `${box.top - top}px`, width: `${box.w}px`, height: `${box.h}px` });
    tintHex(item);
  });
  comb.style.height = `${Math.max(0, bottom - top)}px`;
  requestAnimationFrame(() => { comb.dataset.hexReady = ''; });
}
const honeycombObserver = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
  for (const entry of entries) {
    if (entry.target.isConnected) layoutHoneycomb(entry.target);
    else honeycombObserver.unobserve(entry.target);
  }
}) : null;
function observeHoneycomb(comb) {
  layoutHoneycomb(comb, true);
  honeycombObserver?.observe(comb);
}

// Appearance tuner: one floating hexagon opens colour, opacity and size controls.
function mountHexTuner(t) {
  const node = (tag, className, text) => { const item = document.createElement(tag); if (className) item.className = className; if (text != null) item.textContent = text; return item; };
  const trigger = node('button', 'hex-tuner-trigger');
  trigger.type = 'button'; trigger.setAttribute('aria-expanded', 'false'); trigger.setAttribute('aria-controls', 'hex-tuner');
  trigger.setAttribute('aria-label', t('蜂窝外观')); trigger.title = t('蜂窝外观');
  trigger.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 20.2 7.25v9.5L12 21.5l-8.2-4.75v-9.5z"/><path d="M12 8.2 15.3 10.1v3.8L12 15.8l-3.3-1.9v-3.8z"/></svg>';
  const panel = node('section', 'hex-tuner'); panel.id = 'hex-tuner'; panel.hidden = true;
  panel.setAttribute('aria-label', t('蜂窝外观'));
  const render = () => {
    const a = hexAppearance;
    panel.replaceChildren();
    const head = node('div', 'hex-tuner-head');
    head.append(node('h2', '', t('蜂窝外观')), node('p', '', t('调整六边形的颜色、透明度和大小。只保存在此浏览器。')));
    const swatches = node('div', 'hex-swatches'); swatches.setAttribute('role', 'group'); swatches.setAttribute('aria-label', t('颜色'));
    for (const [name, value] of Object.entries(hexPalette)) {
      const swatch = node('button', 'hex-swatch'); swatch.type = 'button';
      swatch.style.setProperty('--swatch', value); swatch.setAttribute('aria-pressed', String(a.tint === name));
      swatch.setAttribute('aria-label', name); swatch.title = name;
      swatch.addEventListener('click', () => { applyHexAppearance({ tint: name }); render(); });
      swatches.append(swatch);
    }
    const custom = node('input', 'hex-swatch-custom'); custom.type = 'color';
    custom.value = /^#/.test(a.tint) ? a.tint : '#086a9f'; custom.setAttribute('aria-label', t('自定义颜色'));
    custom.addEventListener('change', () => { applyHexAppearance({ tint: custom.value }); render(); });
    swatches.append(custom);
    const choice = (label, field, options) => {
      const row = node('div', 'hex-tuner-row'); row.append(node('span', '', t(label)));
      const group = node('div', 'hex-segment'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', t(label));
      for (const [value, text] of options) {
        const button = node('button', '', t(text)); button.type = 'button'; button.setAttribute('aria-pressed', String(a[field] === value));
        button.addEventListener('click', () => { applyHexAppearance({ [field]: value }); render(); });
        group.append(button);
      }
      row.append(group); return row;
    };
    const slider = (label, field, min, max) => {
      const row = node('label', 'hex-tuner-row'); const value = node('output', '', `${Math.round(a[field] * 100)}%`);
      const input = node('input'); input.type = 'range'; input.min = min; input.max = max; input.step = 1; input.value = Math.round(a[field] * 100);
      input.addEventListener('input', () => { value.textContent = `${input.value}%`; applyHexAppearance({ [field]: Number(input.value) / 100 }); });
      const top = node('span', 'hex-tuner-label'); top.append(node('span', '', t(label)), value);
      row.append(top, input); return row;
    };
    const reset = node('button', 'hex-tuner-reset', t('恢复默认')); reset.type = 'button';
    reset.addEventListener('click', () => { applyHexAppearance({ ...hexDefaults }); render(); });
    panel.append(head, swatches,
      choice('配色', 'palette', [['mono', '单色'], ['spectrum', '多彩']]),
      choice('大小', 'rhythm', [['staggered', '错落'], ['uniform', '统一']]),
      choice('动态', 'motion', [['float', '浮动'], ['still', '静止']]),
      slider('填充透明度', 'fill', 0, 50), slider('描边透明度', 'edge', 10, 100), slider('背景蜂窝', 'field', 0, 100), reset);
  };
  const open = (show) => {
    panel.hidden = !show; trigger.setAttribute('aria-expanded', String(show));
    if (show) { render(); panel.querySelector('button')?.focus(); }
  };
  trigger.addEventListener('click', () => open(panel.hidden));
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !panel.hidden) { open(false); trigger.focus(); } });
  document.addEventListener('pointerdown', (event) => { if (!panel.hidden && !panel.contains(event.target) && !trigger.contains(event.target)) open(false); });
  document.body.append(panel, trigger);
  return { render: () => { if (!panel.hidden) render(); trigger.setAttribute('aria-label', t('蜂窝外观')); trigger.title = t('蜂窝外观'); } };
}

// Float: the honeycomb's cells drift like bubbles. Every visible .hex and nest cell bobs on its own
// slow orbit and slides away from the pointer; a canvas behind the page releases
// hexagonal bubbles at three depths that rise through the lattice, link to close
// neighbours and part around the pointer. Cells move by the CSS translate property,
// which leaves transform to hover and press. Everything holds still for reduced
// motion, a hidden tab or the "still" appearance setting.
function createFloat() {
  const TAU = Math.PI * 2, still = matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  canvas.className = 'float-bubbles'; canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  const pointer = { x: -1e4, y: -1e4 }, seeds = new WeakMap();
  let bubbles = [], colors = [], W = 0, H = 0, frame = 0, lastScroll = scrollY;
  const moving = () => !still.matches && !document.hidden && hexAppearance.motion !== 'still';
  const bubble = (anywhere) => {
    const depth = Math.random();
    return { x: Math.random() * W, y: anywhere ? Math.random() * H : H + 24, depth, r: 3 + depth * 9, vy: .08 + depth * .32, sway: Math.random() * TAU, spin: Math.random() * TAU, color: colors[Math.floor(Math.random() * colors.length)], px: 0, py: 0 };
  };
  function paint() {
    const root = getComputedStyle(document.documentElement);
    const tint = root.getPropertyValue('--hex-tint').trim() || root.getPropertyValue('--accent').trim();
    colors = hexAppearance.palette === 'spectrum' ? Object.values(hexPalette).map((value) => value.startsWith('var(') ? tint : value) : [tint];
    for (const b of bubbles) b.color = colors[Math.floor(Math.random() * colors.length)];
  }
  function resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    Object.assign(canvas.style, { width: `${W}px`, height: `${H}px` });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint();
    bubbles = Array.from({ length: Math.round(Math.min(60, W * H / 26000)) }, () => bubble(true));
  }
  const hexPath = (x, y, r, a) => { ctx.beginPath(); for (let i = 0; i < 6; i++) { const t = a + i * TAU / 6; ctx[i ? 'lineTo' : 'moveTo'](x + r * Math.cos(t), y + r * Math.sin(t)); } ctx.closePath(); };
  function drift(t) {
    const cells = [...document.querySelectorAll('.hex, .nest-cell:not([hidden]):not(.is-open)')], boxes = cells.map((cell) => cell.getBoundingClientRect());
    cells.forEach((cell, i) => {
      const box = boxes[i];
      if (!box.width || box.bottom < 0 || box.top > H) return;
      let s = seeds.get(cell);
      if (!s) seeds.set(cell, s = { phase: Math.random() * TAU, speed: .0004 + Math.random() * .0003, amp: 2 + Math.random() * 3, x: 0, y: 0 });
      let x = s.amp * Math.sin(s.phase + t * s.speed), y = s.amp * Math.cos(s.phase * 1.3 + t * s.speed * 1.2);
      const dx = box.left + box.width / 2 - s.x - pointer.x, dy = box.top + box.height / 2 - s.y - pointer.y, d = Math.hypot(dx, dy), reach = 60 + box.width;
      if (d < reach && d > 0) { const push = (1 - d / reach) * 12; x += dx / d * push; y += dy / d * push; }
      s.x += (x - s.x) * .12; s.y += (y - s.y) * .12;
      cell.style.setProperty('translate', `${s.x.toFixed(2)}px ${s.y.toFixed(2)}px`);
    });
  }
  function rise(t) {
    const alpha = hexAppearance.field, scrolled = scrollY - lastScroll;
    lastScroll = scrollY;
    ctx.clearRect(0, 0, W, H);
    for (const b of bubbles) {
      b.y -= b.vy + scrolled * (.15 + b.depth * .35);
      b.sway += .004 + b.depth * .004; b.spin += .0015;
      const dx = b.x - pointer.x, dy = b.y - pointer.y, d = Math.hypot(dx, dy);
      if (d < 120 && d > 0) { b.px += dx / d * (1 - d / 120) * 2; b.py += dy / d * (1 - d / 120) * 2; }
      b.px *= .94; b.py *= .94;
      if (b.y < -30 || b.y > H + 60) Object.assign(b, bubble(false), b.y > H + 60 ? { y: -24 } : {});
    }
    ctx.lineWidth = 1;
    for (let i = 0; i < bubbles.length; i++) for (let j = i + 1; j < bubbles.length; j++) {
      const a = bubbles[i], b = bubbles[j];
      if (Math.abs(a.depth - b.depth) > .35) continue;
      const d = Math.hypot(a.x + a.px - b.x - b.px, a.y + a.py - b.y - b.py);
      if (d > 110) continue;
      ctx.globalAlpha = alpha * .35 * (1 - d / 110) * (.4 + a.depth);
      ctx.strokeStyle = a.color;
      ctx.beginPath(); ctx.moveTo(a.x + a.px, a.y + a.py); ctx.lineTo(b.x + b.px, b.y + b.py); ctx.stroke();
    }
    for (const b of bubbles) {
      const x = b.x + b.px + Math.sin(b.sway) * 6 * (1 - b.depth * .5), y = b.y + b.py;
      hexPath(x, y, b.r, b.spin + Math.PI / 6);
      ctx.globalAlpha = alpha * (.12 + b.depth * .22); ctx.fillStyle = b.color; ctx.fill();
      ctx.globalAlpha = alpha * (.35 + b.depth * .5); ctx.strokeStyle = b.color; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  function tick(t) {
    frame = 0;
    if (!moving()) return settle();
    drift(t); rise(t);
    frame = requestAnimationFrame(tick);
  }
  function settle() {
    ctx.clearRect(0, 0, W, H);
    for (const cell of document.querySelectorAll('.hex, .nest-cell')) cell.style.removeProperty('translate');
  }
  const start = () => { if (!frame && moving()) frame = requestAnimationFrame(tick); else if (!moving()) settle(); };
  addEventListener('pointermove', (event) => { pointer.x = event.clientX; pointer.y = event.clientY; }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { pointer.x = pointer.y = -1e4; });
  addEventListener('resize', resize);
  document.addEventListener('visibilitychange', start);
  still.addEventListener('change', start);
  resize(); start();
  return { refresh() { paint(); start(); } };
}

// Nested honeycomb: every cell is a honeycomb of smaller cells. The tree is laid out
// once in world units (each child sits on a sub-lattice inside its parent, the parent's
// own label in the centre cell), then drawn in screen space for the current camera.
// A cell opens into its children once it is large enough on screen; focusing a cell
// zooms the camera into it, so navigation is zoom.
function createNest(stage, root, options = {}) {
  const S3 = Math.sqrt(3), OPEN = options.open || 60, HOST = options.hostOpen || 170, MIN = 6;
  const AXES = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  const nodes = new Map(), els = new Map(), ghosts = new Map();
  let cam = { x: 0, y: 0, z: 1 }, focus = root, tween = null, queued = 0;
  const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const ring = (k) => { if (!k) return [[0, 0]]; const out = []; let q = -k, r = k; for (const [dq, dr] of AXES) for (let i = 0; i < k; i++) { out.push([q, r]); q += dq; r += dr; } return out; };
  // Flat-top cells (options.flat) turn the whole lattice by 30 degrees.
  const FLAT = !!options.flat;
  const at = FLAT ? (q, r) => [1.5 * q, S3 * (r + q / 2)] : (q, r) => [S3 * (q + r / 2), 1.5 * r];
  const half = (R) => (FLAT ? [R, S3 / 2 * R] : [S3 / 2 * R, R]);
  const within = (n, top) => { for (let c = n; c; c = c.parent) if (c === top) return true; return false; };
  const TRI = options.shape === 'tri';
  const START = -2.4;
  const order = (k) => ring(k).sort((a, b) => { const angle = ([q, r]) => { const [x, y] = at(q, r); return (Math.atan2(y, x) - START + 4 * Math.PI) % (2 * Math.PI); }; return angle(a) - angle(b); });

  function index(n, parent, depth) {
    n.parent = parent; n.depth = depth; n.kids = n.kids || []; nodes.set(n.id, n);
    n.kids.forEach((kid) => index(kid, n, depth + 1));
  }

  // Children fill rings of a sub-lattice around the parent's own label in the centre;
  // a size-2 child takes a whole flower of 7. The centre is a flower too when that
  // wastes fewer spots, and the outermost, partly filled ring is spread evenly.
  function arrange(kids, big, honour) {
    const wide = (kid) => honour && kid.size === 2;
    const need = (big ? 7 : 1) + kids.reduce((sum, kid) => sum + (wide(kid) ? 7 : 1), 0);
    const flower = ([q, r]) => [[q, r], ...AXES.map(([dq, dr]) => [q + dq, r + dr])];
    for (let rings = big ? 2 : 1; rings < 10; rings++) {
      if (3 * rings * (rings + 1) + 1 < need) continue;
      const spots = []; for (let k = 0; k <= rings; k++) spots.push(...order(k).map((s) => [...s, k]));
      const inside = new Set(spots.map(([q, r]) => q + ',' + r));
      const used = new Set((big ? flower([0, 0]) : [[0, 0]]).map(([q, r]) => q + ',' + r));
      const placed = new Map(); let ok = true;
      for (const kid of kids.filter(wide)) {
        const spot = spots.find((s) => flower(s).every(([q, r]) => inside.has(q + ',' + r) && !used.has(q + ',' + r)));
        if (!spot) { ok = false; break; }
        flower(spot).forEach(([q, r]) => used.add(q + ',' + r)); placed.set(kid, spot);
      }
      if (!ok) continue;
      const small = kids.filter((k) => !wide(k)), open = spots.filter(([q, r]) => !used.has(q + ',' + r));
      if (open.length < small.length) continue;
      let take = [];
      for (let k = 0; k <= rings && take.length < small.length; k++) {
        const level = open.filter((s) => s[2] === k), left = small.length - take.length;
        take.push(...(level.length <= left ? level : Array.from({ length: left }, (_, i) => level[Math.floor(i * level.length / left)])));
      }
      small.forEach((kid, i) => placed.set(kid, take[i]));
      const taken = new Set(take.map(([q, r]) => q + ',' + r));
      return { rings, placed, big, honour, waste: spots.length - need, free: open.filter(([q, r]) => !taken.has(q + ',' + r)) };
    }
    return null;
  }
  // Radial (options.radial): the root's own cell in the centre, its children in a ring
  // around it, and each child's children fanned outward from its outer side, three to a
  // ring. A fanned child keeps its label; its children sit outside it, not inside.
  const FAN = [[], [[0, 1.36]], [[-30, 1.4], [30, 1.4]], [[-45, 1.45], [0, 1.36], [45, 1.45]],
    [[-45, 1.45], [0, 1.36], [45, 1.45], [22.5, 2.25]], [[-45, 1.45], [0, 1.36], [45, 1.45], [-22.5, 2.25], [22.5, 2.25]]];
  const SUB = 0.46, D = S3 + 0.1;
  function bounds(cells) {
    const xs = cells.flatMap(([x, , r]) => [x - half(r)[0], x + half(r)[0]]), ys = cells.flatMap(([, y, r]) => [y - half(r)[1], y + half(r)[1]]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2];
  }
  function radial(n) {
    const all = [[0, 0, 1]], ring1 = [[0, 0, 1]];
    n.kids.filter((kid) => !kid.removed).forEach((kid, i) => {
      const a = (kid.angle ?? i * 60 - 90) * Math.PI / 180, subs = kid.kids.filter((sub) => !sub.removed), slots = FAN[Math.min(subs.length, FAN.length - 1)];
      kid.x = D * Math.cos(a); kid.y = D * Math.sin(a); kid.rho = 1; kid.fan = subs.slice(0, slots.length);
      const own = [[kid.x, kid.y, 1]];
      kid.fan.forEach((sub, j) => {
        const [turn, d] = slots[j], b = a + turn * Math.PI / 180;
        sub.x = kid.x + d * Math.cos(b); sub.y = kid.y + d * Math.sin(b); sub.rho = SUB; own.push([sub.x, sub.y, SUB]);
        layout(sub);
      });
      kid.box = bounds(own); ring1.push(own[0]); all.push(...own);
    });
    n.cell = 1; n.box = bounds(all); n.boxCore = bounds(ring1);
    n.rho = 1.2 * Math.max(n.box[2], n.box[3]);
    // Two outer rings of the same lattice stay as quiet blank cells behind the fans.
    n.ghosts = [2, 3].flatMap(ring).map(([q, r]) => { const [x, y] = at(q, r); return [x * D / S3, y * D / S3, 1]; });
  }
  // Triangles (options.shape 'tri', Catalog): one triangular lattice. The root is six dark
  // triangles merged into a hexagon, the areas are the six triangles on its edges (a
  // six-pointed star), and each area's children take the small triangles (half the side)
  // nearest its tip, so a fan grows outward in rows of 3, 5, 7. A child opens into its own
  // children by splitting its triangle into smaller ones, its label in the middle one.
  const corners = ({ x, y, tri: { up, side } }) => {
    const h = side * S3 / 2, top = y - (up ? 2 : 1) * h / 3, bottom = top + h;
    return up ? [[x, top], [x - side / 2, bottom], [x + side / 2, bottom]] : [[x - side / 2, top], [x + side / 2, top], [x, bottom]];
  };
  const inside = ([px, py], [[ax, ay], [bx, by], [cx, cy]]) => {
    const d = (x1, y1, x2, y2, x3, y3) => (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3);
    const s1 = d(px, py, ax, ay, bx, by), s2 = d(px, py, bx, by, cx, cy), s3 = d(px, py, cx, cy, ax, ay);
    return !((s1 < 0 || s2 < 0 || s3 < 0) && (s1 > 0 || s2 > 0 || s3 > 0));
  };
  const span = (points) => {
    const xs = points.map(([x]) => x), ys = points.map(([, y]) => y), [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2];
  };
  // Lattice triangle in row j, column k, for a given side; up when j + k is even.
  const cellAt = (j, k, side) => { const up = (((j + k) % 2) + 2) % 2 === 0; return { x: k * side / 2, y: (j + (up ? 2 : 1) / 3) * side * S3 / 2, tri: { up, side } }; };
  const STAR = { '-90': [-2, 0], '-30': [-1, 2], 30: [0, 2], 90: [1, 0], 150: [0, -2], 210: [-1, -2] };
  function triRadial(n) {
    const hexagon = Array.from({ length: 6 }, (_, i) => [2 * Math.cos(i * Math.PI / 3), 2 * Math.sin(i * Math.PI / 3)]);
    const inHexagon = ([x, y]) => Math.abs(y) <= S3 + 1e-6 && S3 * Math.abs(x) + Math.abs(y) <= 2 * S3 + 1e-6;
    const points = n.kids.filter((kid) => !kid.removed).map((kid, i) => {
      const angle = kid.angle ?? i * 60 - 90, [J, K] = STAR[angle], a = angle * Math.PI / 180;
      Object.assign(kid, cellAt(J, K, 2)); kid.rho = 2 / S3;
      kid.tip = [2 * S3 * Math.cos(a), 2 * S3 * Math.sin(a)]; kid.out = [Math.cos(a), Math.sin(a)]; kid.spots = [];
      return kid;
    });
    const inStar = (p) => inHexagon(p) || points.some((pt) => inside(p, corners(pt)));
    for (let j = -14; j < 14; j++) for (let k = -18; k <= 18; k++) {
      const c = cellAt(j, k, 1);
      if (Math.hypot(c.x, c.y) > 8 || inStar([c.x, c.y])) continue;
      const near = points.reduce((best, pt) => (Math.hypot(c.x - pt.tip[0], c.y - pt.tip[1]) < Math.hypot(c.x - best.tip[0], c.y - best.tip[1]) ? pt : best), points[0]);
      near?.spots.push(c);
    }
    const preview = [];
    for (const pt of points) {
      const [ox, oy] = [pt.tip[0] + 0.4 * pt.out[0], pt.tip[1] + 0.4 * pt.out[1]];
      pt.spots.sort((a, b) => Math.hypot(a.x - ox, a.y - oy) - Math.hypot(b.x - ox, b.y - oy));
      pt.fan = pt.kids.filter((kid) => !kid.removed).slice(0, pt.spots.length);
      pt.fan.forEach((kid, i) => { Object.assign(kid, pt.spots[i]); kid.rho = 1 / S3; kid.box = span(corners(kid)); layout(kid); });
      pt.box = span([...corners(pt), ...pt.fan.flatMap(corners)]);
      preview.push(...corners(pt), ...pt.fan.slice(0, options.fanPreview || Infinity).flatMap(corners));
    }
    n.x = 0; n.y = 0; n.cell = 2; n.box = span([...hexagon, ...preview]); n.boxCore = span([...hexagon, ...points.flatMap(corners)]);
    n.rho = 1.2 * Math.max(n.box[2], n.box[3]);
    const taken = (c) => inStar([c.x, c.y]);
    n.ghosts = [];
    for (let J = -5; J <= 4; J++) for (let K = -8; K <= 8; K++) { const c = cellAt(J, K, 2); if (Math.hypot(c.x, c.y) < 6.6 && !taken(c)) n.ghosts.push([c.x, c.y, 2 / S3, c.tri]); }
  }
  function triSplit(n) {
    const kids = n.kids.filter((kid) => !kid.removed);
    if (!kids.length) return;
    let s = 2; while (s * s - 1 < kids.length) s++;
    const { up, side } = n.tri, sub = side / s, h = sub * S3 / 2, top = n.y - 2 * side * S3 / 6, cells = [];
    for (let r = 0; r < s; r++) for (let i = 0; i <= 2 * r; i++) {
      const cellUp = i % 2 === 0, y = top + r * h + (cellUp ? 2 : 1) * h / 3;
      cells.push({ x: n.x + (i - r) * sub / 2, y: up ? y : 2 * n.y - y, tri: { up: up ? cellUp : !cellUp, side: sub } });
    }
    cells.sort((a, b) => Math.hypot(a.x - n.x, a.y - n.y) - Math.hypot(b.x - n.x, b.y - n.y));
    const [core, ...rest] = cells;
    n.cell = sub / S3; n.coreAt = core;
    kids.forEach((kid, i) => { Object.assign(kid, rest[i]); kid.rho = sub / S3; kid.box = span(corners(kid)); triSplit(kid); });
    n.ghosts = rest.slice(kids.length).map((c) => [c.x, c.y, sub / S3, c.tri]);
  }
  function layout(n) {
    if (TRI) return n === root ? triRadial(n) : triSplit(n);
    if (n === root && options.radial) return radial(n);
    const kids = n.kids.filter((kid) => !kid.removed);
    if (!kids.length) return;
    // Size 2 is honoured only when it costs no extra ring; a cramped parent shrinks everyone else otherwise.
    const tries = [false, true].flatMap((honour) => [arrange(kids, false, honour), kids.length >= 3 ? arrange(kids, true, honour) : null]).filter(Boolean);
    const fewest = Math.min(...tries.map((t) => t.rings));
    const best = tries.filter((t) => t.rings === fewest).sort((a, b) => b.honour - a.honour || a.waste - b.waste)[0];
    const cell = 0.866 * 0.97 * n.rho / (S3 * best.rings + 0.866);
    n.cell = (best.big ? 1.78 : 1) * cell * 0.93;
    // Spots no child takes stay as quiet blank cells, so every level reads as a whole
    // honeycomb without an outline drawn round it. The outermost level keeps its gaps.
    n.ghosts = n.parent ? best.free.map(([q, r]) => { const [x, y] = at(q, r); return [n.x + x * cell, n.y + y * cell, cell * 0.93]; }) : [];
    for (const [kid, [q, r]] of best.placed) {
      const [x, y] = at(q, r);
      kid.x = n.x + x * cell; kid.y = n.y + y * cell; kid.rho = (best.honour && kid.size === 2 ? 1.78 : 1) * cell * 0.93;
      layout(kid);
    }
  }

  const layer = document.createElement('div'); layer.className = 'nest-layer'; stage.append(layer);
  const hosts = document.createElement('div'); hosts.className = 'nest-hosts'; stage.append(hosts);

  function element(key, n, core) {
    let el = els.get(key);
    if (el) return el;
    const slot = !core && n.slot !== undefined;
    el = document.createElement(slot ? 'div' : 'button');
    el.className = 'nest-cell' + (core ? ' nest-core' : '');
    el.dataset.id = n.id; if (core) el.dataset.core = '';
    if (!slot) el.type = 'button';
    el.innerHTML = '<span class="nest-glyph"></span><span class="nest-label"></span><span class="nest-num"></span><span class="nest-sub"></span>';
    if (slot) {
      const input = document.createElement('input'); input.id = 'nest-' + n.id; input.autocomplete = 'off'; input.value = n.slot;
      input.setAttribute('aria-label', n.label); input.addEventListener('input', () => options.onInput?.(n, input.value));
      el.append(input); el.classList.add('nest-slot');
    }
    layer.append(el); els.set(key, el); fill(el, n); options.onCreate?.(el, n);
    return el;
  }
  function fill(el, n) {
    const part = (name, text) => { const span = el.querySelector('.nest-' + name); span.textContent = text || ''; span.hidden = !text; };
    if (!n.icon) part('glyph', n.glyph);
    part('label', n.label); part('num', n.num); part('sub', n.sub);
    el.classList.toggle('is-attn', !!n.attn); el.classList.toggle('is-chosen', !!n.chosen); el.classList.toggle('is-off', !!n.off); el.classList.toggle('is-swatch', !!n.swatch);
    if (n.group) el.setAttribute('aria-pressed', !!n.chosen);
    el.setAttribute('aria-label', [n.label, n.num, n.sub].filter(Boolean).join('，') || n.id);
  }

  // shape: undefined for the lattice's own hexagon, 'up' or 'down' for a triangle (sx, sy
  // is its centroid; its text room counts as a smaller radius), 'hex' for a flat hexagon.
  function place(el, sx, sy, R, tint, alpha, shape) {
    el.hidden = false;
    let [w, h] = half(R).map((v) => 2 * v), top = sy - h / 2, room = R;
    if (shape === 'up' || shape === 'down') { w = R * S3; h = w * S3 / 2; top = sy - (shape === 'up' ? 2 : 1) * h / 3; room = R * 0.7; }
    else if (shape === 'hex') { w = 2 * R; h = S3 * R; top = sy - h / 2; }
    if (shape) el.dataset.shape = shape;
    // Property by property, so a strict style-src CSP (Catalog) still allows it.
    Object.assign(el.style, { left: `${(sx - w / 2).toFixed(1)}px`, top: `${top.toFixed(1)}px`, width: `${w.toFixed(1)}px`, height: `${h.toFixed(1)}px`, opacity: alpha.toFixed(3) });
    el.style.setProperty('--tint', tint); el.style.setProperty('--R', `${room.toFixed(1)}px`);
    el.dataset.lod = room < 18 ? 0 : room < 34 ? 1 : room < 62 ? 2 : 3;
    el.tabIndex = room < 34 || alpha < 0.5 ? -1 : 0;
  }
  const shapeOf = (n) => (n.tri ? (n.tri.up ? 'up' : 'down') : TRI && n === root ? 'hex' : undefined);

  function draw() {
    queued = 0;
    const W = stage.clientWidth, H = stage.clientHeight, seen = new Set(), shownHosts = new Set(), wide = W >= (options.narrow || 560);
    const visit = (n, tint, alpha) => {
      if (n.removed) return;
      const R = n.rho * cam.z, sx = (n.x - cam.x) * cam.z + W / 2, sy = (n.y - cam.y) * cam.z + H / 2;
      // A fanned cell's children lie outside it, so it is never culled for being off screen.
      if (R < MIN || (!n.fan && (sx + R < 0 || sx - R > W || sy + R < 0 || sy - R > H))) return;
      tint = n.tint || tint;
      // Fanned cells keep their labels; their children open only once focused.
      const open = !n.fan && (!n.parent?.fan || within(focus, n)) && n.kids.some((k) => !k.removed) ? smooth((R - OPEN) / (OPEN * 0.6)) : 0;
      const el = element(n.id, n, false); seen.add(n.id);
      place(el, sx, sy, R, tint, alpha, shapeOf(n));
      el.classList.toggle('is-open', open > 0.5); el.classList.toggle('is-focus', n === focus); el.classList.toggle('is-fan', !!n.fan);
      // A focused area spreads its whole fan; otherwise a wide stage previews its first
      // few (options.fanPreview) and a narrow one none.
      if (n.fan) {
        const count = within(focus, n) ? n.fan.length : wide ? Math.min(n.fan.length, options.fanPreview || Infinity) : 0, show = smooth((R - 36) / 24);
        if (show > 0) n.fan.slice(0, count).forEach((kid) => visit(kid, tint, alpha * show));
      }
      el.style.setProperty('--open', open.toFixed(3));
      // Children fade in only once the parent's own label has mostly faded out.
      const inner = smooth((open - 0.35) / 0.65);
      if (inner > 0) {
        n.ghosts.forEach(([gx, gy, rho, tri], i) => {
          const key = `${n.id}~ghost${i}`; let ghost = ghosts.get(key);
          if (!ghost) { ghost = document.createElement('span'); ghost.className = 'nest-ghost'; ghost.setAttribute('aria-hidden', 'true'); layer.prepend(ghost); ghosts.set(key, ghost); }
          place(ghost, (gx - cam.x) * cam.z + W / 2, (gy - cam.y) * cam.z + H / 2, rho * cam.z, tint, alpha * inner, tri && (tri.up ? 'up' : 'down'));
          ghost.removeAttribute('tabindex'); seen.add(key);
        });
        const core = element(n.id + '~core', n, true); seen.add(n.id + '~core');
        const at = n.coreAt || n;
        place(core, (at.x - cam.x) * cam.z + W / 2, (at.y - cam.y) * cam.z + H / 2, n.cell * cam.z, tint, alpha * inner, n.coreAt ? shapeOf(n.coreAt) : shapeOf(n));
        core.classList.toggle('is-root', n === root);
        n.kids.forEach((kid) => visit(kid, tint, alpha * inner));
      }
      if (n.host) {
        const show = R > HOST ? smooth((R - HOST) / 80) * alpha : 0;
        el.classList.toggle('is-hosting', show > 0);
        if (show > 0) {
          const box = options.hostBox ? options.hostBox(R, W, H) : { w: 1.2 * R, h: 1.3 * R };
          Object.assign(n.host.style, { left: sx - box.w / 2 + 'px', top: sy - box.h / 2 + 'px', width: box.w + 'px', height: box.h + 'px', opacity: show });
          n.host.style.setProperty('--tint', tint);
          if (n.host.parentNode !== hosts) hosts.append(n.host);
          n.host.hidden = false; shownHosts.add(n.host);
        }
      }
    };
    visit(root, options.tint || 'var(--accent)', 1);
    for (const [key, el] of [...els, ...ghosts]) if (!seen.has(key)) el.hidden = true;
    for (const host of hosts.children) if (!shownHosts.has(host)) host.hidden = true;
    options.onDraw?.(cam);
  }
  const request = () => { if (!queued) queued = requestAnimationFrame(draw); };

  function fit(n) {
    const W = stage.clientWidth, H = stage.clientHeight, pad = options.pad || 64;
    if (n.host && options.hostRadius) { const z = options.hostRadius(W, H) / n.rho; return { x: n.x, y: n.y + (options.lift || 0) / z, z }; }
    const [cx, cy, hw, hh] = (n === root && W < (options.narrow || 560) ? n.boxCore : n.box) || [n.x, n.y, ...half(n.rho)];
    const z = Math.min((W / 2 - 8) / hw, (H - pad) / 2 / hh) * 0.98;
    return { x: cx, y: cy + (options.lift || 0) / z, z };
  }
  function animate(to, ms = 700) {
    const from = { ...cam }, start = performance.now(), zooming = Math.abs(Math.log(to.z / from.z)) > 0.01;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) ms = 0;
    cancelAnimationFrame(tween);
    const step = (now) => {
      const t = ms ? Math.min(1, (now - start) / ms) : 1, e = 1 - Math.pow(1 - t, 3);
      const z = Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * e);
      const w = zooming ? (1 / from.z - 1 / z) / (1 / from.z - 1 / to.z) : e;
      cam = { x: from.x + (to.x - from.x) * w, y: from.y + (to.y - from.y) * w, z };
      draw();
      if (t < 1) tween = requestAnimationFrame(step);
    };
    tween = requestAnimationFrame(step);
  }
  function go(n, glide = true) {
    if (!n || n.removed) return;
    focus = n; options.onFocus?.(n);
    const to = fit(n);
    if (glide) animate(to); else { cam = to; draw(); }
  }

  // Pointer: tap focuses, drag pans, pinch (or ctrl + wheel) zooms; a plain wheel scrolls the
  // page unless options.wheelZooms.
  const pointers = new Map(); let moved = false, pinch = null;
  stage.addEventListener('pointerdown', (event) => {
    if (event.target.closest('input, textarea, select, .nest-hosts')) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY }); moved = false;
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: cam.z }; }
  });
  addEventListener('pointermove', (event) => {
    const last = pointers.get(event.pointerId); if (!last) return;
    const dx = event.clientX - last.x, dy = event.clientY - last.y;
    if (!moved && Math.hypot(dx, dy) < 5 && !pinch) return;
    moved = true; cancelAnimationFrame(tween); stage.classList.add('is-dragging');
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && pointers.size === 2) { const [a, b] = [...pointers.values()]; zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d / cam.z); }
    else { cam = { ...cam, x: cam.x - dx / cam.z, y: cam.y - dy / cam.z }; request(); }
  });
  const release = (event) => { pointers.delete(event.pointerId); if (pointers.size < 2) pinch = null; if (!pointers.size) stage.classList.remove('is-dragging'); };
  addEventListener('pointerup', release); addEventListener('pointercancel', release);
  function zoomAt(mx, my, k) {
    const rect = stage.getBoundingClientRect(), W = rect.width, H = rect.height, px = mx - rect.left - W / 2, py = my - rect.top - H / 2;
    const z = Math.max(0.05, Math.min(cam.z * k, 400 / Math.min(...[...nodes.values()].map((n) => n.rho || Infinity))));
    const wx = cam.x + px / cam.z, wy = cam.y + py / cam.z;
    cam = { x: wx - px / z, y: wy - py / z, z }; request();
  }
  stage.addEventListener('wheel', (event) => { if ((!event.ctrlKey && !options.wheelZooms) || event.target.closest('.nest-hosts')) return; event.preventDefault(); cancelAnimationFrame(tween); zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015))); }, { passive: false });
  layer.addEventListener('click', (event) => {
    if (moved) return;
    const el = event.target.closest('.nest-cell'); if (!el || el.classList.contains('nest-slot')) return;
    const n = nodes.get(el.dataset.id);
    if (n === focus) return options.onCore?.(n) === false ? undefined : go(n.parent || root);
    if (n.kids.some((k) => !k.removed) || n.host) return go(n);
    if (options.onLeaf?.(n) !== false) go(n.parent || root);
  });
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || stage.closest('.hidden, [hidden]') || event.target.closest?.('.nest-hosts input, .nest-hosts textarea, dialog')) return;
    if (document.activeElement?.tagName === 'INPUT') document.activeElement.blur();
    go(focus.parent || root);
  });
  new ResizeObserver(() => go(focus, false)).observe(stage);

  // Data can reshape a radial or triangular root, so the camera follows the new extent.
  function relayout(n = root) { index(n, n.parent, n.depth || 0); layout(n); if (TRI || options.radial) animate(fit(focus), 300); else request(); }
  index(root, null, 0); root.x = 0; root.y = 0; root.rho = 1000; layout(root);
  return {
    nodes, go, relayout, refresh: (n) => { const el = els.get(n.id), core = els.get(n.id + '~core'); if (el) fill(el, n); if (core) fill(core, n); request(); },
    get focus() { return focus; }, redraw: request, element: (n) => els.get(n.id),
    refreshAll: () => { for (const [key, el] of els) { const n = nodes.get(key.replace(/~core$/, '')); if (n) fill(el, n); } request(); },
  };
}

// The page is one nested honeycomb: Catalog is the outer cell, the six views are its
// cells, and each view holds its services or records as smaller cells, down to facts.
let context = null, unavailable = false;
const viewIds = Object.keys(views);
const viewHues = { market: hexPalette.accent, consumption: hexPalette.teal, products: hexPalette.green, credits: hexPalette.slate, earnings: hexPalette.amber, resources: hexPalette.violet, api: hexPalette.rose };
const viewIcons = { market: 'store', consumption: 'receipt', products: 'package', credits: 'coins', earnings: 'coins', resources: 'server', api: 'code' };
// Six points of the star, by angle (0 is right, 90 is down). Credits sits inside 我的消费.
const viewAngles = { market: -90, consumption: -30, resources: 30, api: 90, earnings: 150, products: 210 };
const viewNode = id => ({ id, view: id, label: views[id][0], sub: views[id][2], icon: viewIcons[id], kids: [] });
const credits = viewNode('credits');
const tree = { id: 'catalog', glyph: 'R8', label: 'RE8CH Catalog', kids: Object.keys(viewAngles).map(id => ({ ...viewNode(id), angle: viewAngles[id] })) };
const trail = $('#trail');

async function runOperation(operation) {
  if (!token()) return startLogin();
  const node = (tag, className, text) => { const item = document.createElement(tag); if (className) item.className = className; if (text != null) item.textContent = text; return item; };
  const dialog = node('dialog', 'operation-dialog'), form = node('form', 'operation-form');
  form.method = 'dialog';
  form.append(node('h2', null, `${operation.method} ${operation.path}`), node('p', 'card-body', operation.description));
  const inputs = new Map();
  for (const [name, label, type = 'text'] of [...(operation.pathFields || []), ...(operation.fields || [])]) {
    const field = node('label', 'operation-field'); field.append(node('span', null, label));
    const input = type === 'json' ? node('textarea') : node('input');
    input.name = name;
    if (type !== 'json') input.type = type;
    if (type === 'json') input.placeholder = '{}';
    field.append(input); form.append(field); inputs.set(name, { input, type });
  }
  const result = node('pre', 'operation-result'); result.hidden = true;
  const actions = node('div', 'operation-actions');
  const cancel = node('button', null, '取消'); cancel.type = 'button'; cancel.onclick = () => dialog.close();
  const submit = node('button', 'card-action', '执行'); submit.type = 'submit';
  actions.append(cancel, submit); form.append(actions, result); dialog.append(form); document.body.append(dialog);
  form.addEventListener('submit', async (event) => {
    event.preventDefault(); submit.disabled = true; result.hidden = false; result.textContent = '正在执行…';
    try {
      let path = operation.path; const body = {};
      for (const [name, meta] of inputs) {
        let value = meta.input.value.trim();
        if (operation.pathFields?.some(([field]) => field === name)) { path = path.replace(`{${name}}`, encodeURIComponent(value)); continue; }
        if (!value) continue;
        if (meta.type === 'number') value = Number(value);
        if (meta.type === 'json') value = JSON.parse(value);
        body[name] = value;
      }
      const data = await request(path, { method: operation.method, body });
      result.textContent = JSON.stringify(data, null, 2); await loadAll();
    } catch (error) { result.textContent = error.message; }
    finally { submit.disabled = false; }
  });
  dialog.addEventListener('close', () => dialog.remove()); dialog.showModal();
}

function setContext(ctx) {
  context = ctx; unavailable = false;
  const role = ctx?.memberships?.find(m => m.tenantRef === ctx.activeTenantRef)?.role;
  tree.label = ctx ? ctx.activeTenantRef : 'RE8CH Catalog';
  tree.sub = ctx ? `角色：${role || '成员'} · 点中心前往 User Hub 切换组织` : '访客预览 · 点中心通过 User Hub 登录';
  hive?.refresh(tree);
}

function setContextUnavailable() {
  unavailable = true;
  tree.label = '会话已连接';
  tree.sub = 'Catalog 服务暂时不可用；登录会话已保留，请稍后重试。';
  hive?.refresh(tree);
}

const fact = (id, label, sub, extra = {}) => ({ id, label, sub, ...extra });
const login = id => fact(id, '连接会话', '通过 User Hub 登录后读取当前组织的数据', { act: startLogin, attn: true });

function serviceView(s) {
  return {
    name: s.name || s.serviceRef || '未命名服务', kind: s.kind || s.serviceKind || '服务', description: s.description || '暂无说明',
    meter: s.meter || s.meterCode || '—', price: s.price?.display || s.price?.currency || '', purchasable: !!s.purchasable, ref: s.serviceRef || '',
  };
}

// A service opens into its facts; the first one of a view is drawn larger.
function serviceCells(view, items, locked) {
  return items.map(serviceView).map((s, i) => {
    const id = `${view}-${i}`;
    return { id, glyph: initials(s.name), label: s.name, sub: s.kind, size: i ? 1 : 2, chosen: s.purchasable, kids: [
      fact(`${id}-about`, '说明', s.description, { size: 2 }),
      fact(`${id}-kind`, '类型', s.kind),
      fact(`${id}-meter`, '计量', s.meter),
      fact(`${id}-price`, '价格', s.price || (locked ? '连接会话后查看' : '尚未发布价格')),
      fact(`${id}-state`, s.purchasable ? '可购买' : '预览', s.purchasable ? '当前组织可下单' : '仅展示', { chosen: s.purchasable }),
      ...(s.ref ? [fact(`${id}-ref`, '服务编号', s.ref)] : []),
      ...(locked ? [login(`${id}-login`)] : []),
    ] };
  });
}

function recordCells(view, data, title) {
  const rows = data.items || data.subscriptions || data.ratings || data.allocations || data.wallets || [];
  return rows.map((r, i) => ({ id: `${view}-${i}`, glyph: initials(r.name || r.serviceRef || title), label: r.name || r.serviceRef || r.id || '记录', sub: String(r.status || r.lifecycle || r.amount || 'active') }));
}

const apiCells = () => [
  fact('api-base', 'Catalog 数据域', `${DATA_RO} · ${DATA_RW}`, { size: 2 }),
  ...endpoints.map((operation, i) => fact(`api-${i}`, operation.path, operation.description, { glyph: operation.method, method: true, ...(operation.method !== 'GET' ? { act: () => runOperation(operation) } : {}) })),
  ...(token() ? [fact('api-clear', '清除会话', '退出 Catalog，不影响 User Hub', { act: () => { sessionStorage.removeItem(KEY); setContext(null); loadAll(); } })] : []),
];

const viewOf = id => (id === 'credits' ? credits : hive.nodes.get(id));
function fill(view, kids, sub) {
  const node = viewOf(view);
  node.kids = kids.length ? kids : [fact(`${view}-empty`, '尚无数据', '该组织还没有此类记录。', { off: true })];
  if (view === 'consumption') node.kids.push(credits);
  node.sub = sub ?? views[view][2];
  hive.relayout(); hive.refresh(node);
}

async function load(view) {
  const [title, path] = views[view];
  if (view === 'api') return fill(view, apiCells());
  if (!token()) {
    if (view === 'market' || view === 'products' || view === 'resources') return fill(view, serviceCells(view, preview, true), '示例服务，仅展示产品形态');
    return fill(view, [login(`${view}-login`)], '登录后查看');
  }
  viewOf(view).sub = '正在读取组织数据…'; hive.refresh(viewOf(view));
  try {
    const d = await request(path);
    if (view === 'market' || view === 'products') fill(view, serviceCells(view, d.items || []));
    else if (view === 'resources') {
      const items = (d.items || []).map(r => ({ ...r, serviceRef: r.id || r.resourceRef, description: r.description || '由 Bifurcate 按当前 User Hub 组织隔离。', meter: r.meter || 'provider-defined' }));
      const fallback = (d.providers || []).map(p => ({ name: providers[p]?.[0] || p, kind: providers[p]?.[1] || '外援资源', description: '组织拥有的外援资源入口，凭据保留在提供方。', meter: 'provider-defined', serviceRef: p }));
      fill(view, serviceCells(view, items.length ? items : fallback), items.length ? '当前组织资源' : '资源提供方');
    }
    else { const cells = recordCells(view, d, title); fill(view, cells, cells.length ? `共 ${cells.length} 条记录` : '暂无记录'); }
  } catch (e) {
    if (sessionRejected(e)) { sessionStorage.removeItem(KEY); setContext(null); loadAll(); }
    else fill(view, [fact(`${view}-error`, '暂时无法读取', e.message, { attn: true, size: 2 })], '暂时无法读取');
  }
}
const loadAll = () => Promise.all(viewIds.map(load));

function retint() {
  for (const node of [...tree.kids, credits]) node.tint = hexAppearance.palette === 'spectrum' ? viewHues[node.id] : 'var(--hex-tint)';
  hive?.refreshAll();
}

function showTrail(n) {
  const path = []; for (let c = n; c; c = c.parent) path.unshift(c.label);
  trail.replaceChildren(...path.flatMap((text, i) => { const item = document.createElement('span'); item.textContent = text; return i ? [Object.assign(document.createElement('i'), { textContent: '›' }), item] : [item]; }));
}

async function boot() {
  await finishLogin();
  if (token()) {
    try {
      setContext(await request('/context'));
    } catch (e) {
      if (sessionRejected(e)) {
        sessionStorage.removeItem(KEY);
        setContext(null);
      } else {
        setContextUnavailable();
        return fill('api', apiCells());
      }
    }
  } else setContext(null);
  await loadAll();
}

const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function startLogin() {
  if (token()) { location.href = 'https://auth.re8ch.com/#home'; return; }
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, book: location.hash === '#book', back: /^#(services(\/[^#]*)?|api|statements)$/.test(location.hash) ? location.hash : '', modelRoute: location.hash.match(/^#bifurcate(?:\/[a-f0-9-]{36})?$/i)?.[0] }));
  const authorize = new URL(AUTH + '/oauth/authorize');
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: location.origin + '/', scope: 'openid profile', code_challenge: challenge, code_challenge_method: 'S256', state }).toString();
  location.assign(authorize);
}
async function finishLogin() {
  const url = new URL(location.href), code = url.searchParams.get('code'), returnedState = url.searchParams.get('state');
  if (!code) return;
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null'); } catch { /* handled below */ }
  sessionStorage.removeItem(PKCE_KEY);
  url.searchParams.delete('code'); url.searchParams.delete('state');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  if (!pending?.verifier || !pending?.state || pending.state !== returnedState) throw Error('登录状态校验失败，请重新登录。');
  const response = await fetch(AUTH + '/oauth/token?grant_type=authorization_code', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: OAUTH_CLIENT_ID, redirect_uri: location.origin + '/', code_verifier: pending.verifier }),
  });
  const session = await response.json().catch(() => ({}));
  if (!response.ok || !session.access_token) throw Error(session.error_description || 'User Hub 登录失败');
  if (!session.access_token) throw Error('没有取得有效登录会话');
  sessionStorage.setItem(KEY, session.access_token);
  window.catalogSession?.publish(session);
  if (pending.modelRoute) location.hash = pending.modelRoute;
  else if (pending.book) history.replaceState(null, '', '/#book');
  else if (pending.back) history.replaceState(null, '', '/' + pending.back);
}
if (new URLSearchParams(location.search).has('explore')) {
  document.body.className = 'explorer';
  document.getElementById('workspace').hidden = true;
  document.getElementById('back').hidden = false;
hexFloat = createFloat();
hive = createNest($('#hive'), tree, {
  tint: 'var(--hex-tint)', lift: 6, pad: 56, shape: 'tri', fanPreview: 3, wheelZooms: true,
  onCreate(cell, n) { cell.classList.toggle('is-method', !!n.method); if (n.icon) { const glyph = cell.querySelector('.nest-glyph'); glyph.innerHTML = icon(n.icon); glyph.hidden = false; } },
  onFocus: showTrail,
  onLeaf(n) { if (n.act) n.act(); else hive.go(n); return false; },
  onCore(n) { if (n === tree) { startLogin(); return false; } },
});
applyHexAppearance();
mountHexTuner(text => text);
retint();
new MutationObserver(retint).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
setContext(null);
hive.go(tree, false);
boot().catch(e => { setContext(null); tree.sub = e.message; hive.refresh(tree); });
}
