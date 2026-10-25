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
  api: ['API 契约', null, '静态页面只调用 Catalog BFF；Billing 负责权威结算。'],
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

async function request(path, options = {}) {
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

// Field: the whole page is one honeycomb lattice in document coordinates, drawn
// faintly behind everything. Each content block claims a hexagonal cluster of its
// cells: a band of full rows with caps that narrow by one cell per row above and
// below, so the outline runs along the lattice's own 60° edges. The block sits in the
// rectangle its cluster covers completely and the cluster is drawn merged, one
// region with a single outline. The first block is the core, placed left of centre;
// every later block takes the free spot nearest the core, one empty cell from its
// neighbours, so the page grows outward in rings instead of rows. Styles go through
// CSSOM only, so a strict style-src CSP holds.
function createField(container, collect, options = {}) {
  const NS = 'http://www.w3.org/2000/svg', S3 = Math.sqrt(3);
  const make = (tag, className) => { const node = document.createElementNS(NS, tag); if (className) node.classList.add(className); return node; };
  const svg = make('svg', 'field-lattice'), pattern = make('pattern'), tile = make('path', 'field-grid'), grid = make('rect'), regions = make('g');
  svg.setAttribute('aria-hidden', 'true');
  pattern.id = 'field-cells'; pattern.setAttribute('patternUnits', 'userSpaceOnUse'); pattern.append(tile);
  grid.setAttribute('fill', 'url(#field-cells)'); grid.setAttribute('width', '100%'); grid.setAttribute('height', '100%');
  const defs = make('defs'); defs.append(pattern);
  svg.append(defs, grid, regions); document.body.prepend(svg);
  let queued = 0, tileKey = '';
  // Pointy-top corners, clockwise from the top; edge i runs from corner i to i + 1.
  const corners = (cx, cy, r) => [90, 30, -30, -90, -150, 150].map((a) => [cx + r * Math.cos(a * Math.PI / 180), cy - r * Math.sin(a * Math.PI / 180)]);
  const ring = (points) => `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;
  // The neighbour across edge i (NE, E, SE, SW, W, NW); odd rows sit half a cell right.
  const across = (c, row, i) => { const o = row & 1; return [[c + o, row - 1], [c + 1, row], [c + o, row + 1], [c - 1 + o, row + 1], [c - 1, row], [c - 1 + o, row - 1]][i]; };
  const key = (c, row) => row * 4096 + c + 2048;
  const visible = (block) => block.isConnected && block.offsetParent !== null;

  // Content width in cells. "wide|narrow" picks one per viewport; "pair" is half a narrow row.
  function widthOf(block, columns, w, avail, narrow) {
    const [wide, slim = wide] = (block.dataset.span || options.span || 'full').split('|'), span = narrow ? slim : wide;
    if (span === 'pair') return Math.max(2, Math.floor((columns - 1) / 2) - 2);
    if (span.endsWith('px')) return Math.max(2, Math.min(avail, Math.ceil((parseFloat(span) + w / 2) / w)));
    if (span === 'full' || (narrow && (span === 'half' || span === 'third'))) return avail;
    if (span === 'half') return Math.max(Math.floor(avail * .5), Math.min(avail, 16));
    if (span === 'third') return Math.max(Math.floor(avail * .34), Math.min(avail, 11));
    // Wide fixed spans shrink on tablets so smaller clusters still fit beside them.
    const cells = Number(span) || avail;
    return Math.max(2, Math.min(avail, cells < 8 ? cells : Math.round(cells * Math.min(1, columns / 36))));
  }

  // The cluster for content W cells wide and N rows tall, anchored at its first band
  // row rb and the band's first column c0: rows of [first column, span].
  function cluster(rb, c0, { M, m, c }) {
    const rows = new Map();
    for (let i = 0; i < m; i++) rows.set(rb + i, [c0, M]);
    for (const [edge, step] of [[rb, -1], [rb + m - 1, 1]]) {
      let hx = 2 * c0 + (edge & 1);
      for (let j = 1; j <= c; j++) {
        const row = edge + step * j; hx += 1;
        rows.set(row, [(hx - (row & 1)) / 2, M - j]);
      }
    }
    return rows;
  }

  function layout() {
    queued = 0;
    const r = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--field-r')) || 18;
    const w = S3 * r, row = 1.5 * r, docW = document.documentElement.clientWidth;
    const blocks = collect().filter(visible);
    const box = container.getBoundingClientRect(), ox = box.left + scrollX, oy = box.top + scrollY;
    const width = Math.min(docW - (docW < 600 ? 16 : 32), options.max || 1200), left = (docW - width) / 2;
    // Columns whose cells, odd rows included, lie wholly inside the margins.
    const colA = Math.ceil(left / w), columns = Math.max(6, Math.floor((left + width) / w - .5) - colA);
    const rowA = Math.ceil((oy + (options.top ?? r) - r / 2) / row);
    const narrow = columns < (options.narrow || 20), capMax = narrow ? 1 : (options.caps || 4), avail = columns - 2 - capMax;
    // Widths first, then every height in one reflow.
    const plan = blocks.map((block) => {
      const W = widthOf(block, columns, w, avail, narrow);
      block.classList.add('field-block');
      Object.assign(block.style, { position: 'absolute', width: `${W * w - w / 2}px`, minHeight: '' });
      return { block, W };
    });
    for (const item of plan) {
      const N = Math.max(3, Math.ceil((item.block.offsetHeight - r) / row) + 1);
      const e = Math.min(capMax, Math.floor((N - 1) / 2)), m = Math.max(1, N - 2 * e), M = Math.min(columns, item.W + 1 + e);
      // Caps beyond the content only round the cluster toward a regular hexagon.
      Object.assign(item, { N, e, m, M, c: Math.max(e, Math.min(capMax, Math.round(M / 4))) });
    }
    const blocked = new Set(), shapes = [];
    let core = null, bottom = oy;
    for (const item of plan) {
      const { M, m, c } = item;
      const height = (m + 2 * c) * row;
      const target = core || [narrow ? left + width / 2 : left + width * (options.coreX ?? .36), rowA * row + (narrow ? 0 : 5 * row) + height / 2];
      // A phone has no room for rings, so there the clusters flow in reading order.
      const candidates = [];
      for (let rb = rowA + c; rb < rowA + c + 400; rb++) for (let c0 = colA; c0 + M <= colA + columns; c0++) {
        const cx = (c0 + M / 2) * w + (rb & 1) * w / 4, cy = (rb + (m - 1) / 2) * row + r;
        candidates.push([narrow ? (rb - c) * 1e4 + c0 : (cx - target[0]) ** 2 + (cy - target[1]) ** 2, rb, c0]);
      }
      candidates.sort((a, b) => a[0] - b[0]);
      let rows = null;
      for (const [, rb, c0] of candidates) {
        const shape = cluster(rb, c0, item);
        let free = true;
        for (const [rr, [first, span]] of shape) { for (let cc = first; cc < first + span; cc++) if (blocked.has(key(cc, rr))) { free = false; break; } if (!free) break; }
        if (free) { rows = shape; item.rb = rb; item.c0 = c0; break; }
      }
      if (!rows) continue;
      const cells = [];
      for (const [rr, [first, span]] of rows) for (let cc = first; cc < first + span; cc++) {
        cells.push([cc, rr]); blocked.add(key(cc, rr));
        for (let i = 0; i < 6; i++) blocked.add(key(...across(cc, rr, i)));
      }
      // The content rectangle covers the band and e cap rows on each side.
      const top = item.rb - item.e, last = item.rb + m - 1 + item.e;
      let x0 = -Infinity, x1 = Infinity;
      for (let rr = top; rr <= last; rr++) { const [first, span] = rows.get(rr); const l = first * w + (rr & 1) * w / 2; x0 = Math.max(x0, l); x1 = Math.min(x1, l + span * w); }
      const y0 = top * row + r / 2, y1 = last * row + 1.5 * r, blockW = item.W * w - w / 2;
      Object.assign(item.block.style, { left: `${x0 + (x1 - x0 - blockW) / 2 - ox}px`, top: `${y0 - oy}px`, minHeight: `${y1 - y0}px` });
      const cx = (item.c0 + M / 2) * w + (item.rb & 1) * w / 4, cy = (item.rb + (m - 1) / 2) * row + r;
      item.block.classList.toggle('field-core', !core);
      if (!core) core = [cx, cy];
      bottom = Math.max(bottom, (item.rb + m - 1 + c) * row + 2 * r);
      shapes.push({ block: item.block, cells });
    }
    container.style.height = `${Math.max(0, bottom - oy + (options.bottom ?? 0))}px`;
    draw(r, w, row, shapes);
  }

  function draw(r, w, row, shapes) {
    // Measure the document without the lattice itself holding it open.
    svg.style.height = '0px';
    const docW = document.documentElement.clientWidth, docH = document.documentElement.scrollHeight;
    Object.assign(svg.style, { width: `${docW}px`, height: `${docH}px` });
    const centre = (c, rr) => [c * w + (rr & 1) * w / 2 + w / 2, rr * row + r];
    if (tileKey !== `${r}`) {
      // One tile is two rows of the lattice; the pattern repeats it from the page origin.
      tileKey = `${r}`;
      pattern.setAttribute('width', w); pattern.setAttribute('height', 2 * row);
      tile.setAttribute('d', [[0, 0], [0, 2], [0, 1], [-1, 1], [0, -1], [-1, -1]].map(([c, rr]) => ring(corners(...centre(c, rr), r))).join(''));
    }
    regions.replaceChildren(...shapes.map(({ block, cells }) => {
      const own = new Set(cells.map(([c, rr]) => key(c, rr)));
      let fill = '', edge = '';
      for (const [c, rr] of cells) {
        const points = corners(...centre(c, rr), r);
        fill += ring(corners(...centre(c, rr), r + 0.5));
        points.forEach(([ax, ay], i) => {
          if (own.has(key(...across(c, rr, i)))) return;
          const [bx, by] = points[(i + 1) % 6];
          edge += `M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}`;
        });
      }
      const group = make('g', 'field-region'), area = make('path', 'field-fill'), line = make('path', 'field-edge');
      group.classList.toggle('is-active', block.matches('.active, [aria-current="page"]'));
      group.classList.toggle('is-attn', block.matches('[data-attn]'));
      const tint = getComputedStyle(block).getPropertyValue('--region-tint').trim();
      if (tint) group.style.setProperty('--region-tint', tint);
      area.setAttribute('d', fill); line.setAttribute('d', edge);
      group.append(area, line);
      return group;
    }));
  }

  const request = () => { if (!queued) queued = requestAnimationFrame(layout); };
  const watch = new ResizeObserver(request);
  watch.observe(document.documentElement);
  new MutationObserver(() => { request(); for (const block of collect()) watch.observe(block); })
    .observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });
  for (const block of collect()) watch.observe(block);
  request();
  return { layout: request };
}

// Float: the honeycomb's cells drift like bubbles. Every visible .hex bobs on its own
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
    bubbles = Array.from({ length: Math.round(Math.min(90, W * H / 18000)) }, () => bubble(true));
  }
  const hexPath = (x, y, r, a) => { ctx.beginPath(); for (let i = 0; i < 6; i++) { const t = a + i * TAU / 6; ctx[i ? 'lineTo' : 'moveTo'](x + r * Math.cos(t), y + r * Math.sin(t)); } ctx.closePath(); };
  function drift(t) {
    const cells = [...document.querySelectorAll('.hex')], boxes = cells.map((cell) => cell.getBoundingClientRect());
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
    for (const cell of document.querySelectorAll('.hex')) cell.style.removeProperty('translate');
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

// The page is one honeycomb field: the open view's heading is the core cluster, the six
// views gather round it as small clusters, and the Catalog header and every service,
// record or endpoint of the view take the next free spots outward.
let context = null, unavailable = false, notice = '';
const viewIds = Object.keys(views);
const viewHues = { market: hexPalette.accent, consumption: hexPalette.teal, products: hexPalette.green, credits: hexPalette.slate, earnings: hexPalette.amber, resources: hexPalette.violet, api: hexPalette.rose };
const viewIcons = { market: 'store', consumption: 'receipt', products: 'package', credits: 'coins', earnings: 'coins', resources: 'server', api: 'code' };
const page = $('#field'), shown = {};
const current = () => views[location.hash.slice(1)] ? location.hash.slice(1) : 'market';
const node = (tag, className, text) => { const item = document.createElement(tag); if (className) item.className = className; if (text != null) item.textContent = text; return item; };

async function runOperation(operation) {
  if (!token()) return startLogin();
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
  render();
}

function setContextUnavailable() {
  unavailable = true;
  render();
}

const login = { title: '连接会话', body: '通过 User Hub 登录后读取当前组织的数据。', action: ['通过 User Hub 登录', () => startLogin()], attn: true, span: 'half' };

function serviceView(s) {
  return {
    name: s.name || s.serviceRef || '未命名服务', kind: s.kind || s.serviceKind || '服务', description: s.description || '暂无说明',
    meter: s.meter || s.meterCode || '—', price: s.price?.display || s.price?.currency || '', purchasable: !!s.purchasable, ref: s.serviceRef || '',
  };
}

function serviceCards(items, locked) {
  return items.map(serviceView).map((s) => ({
    kicker: s.kind, title: s.name, body: s.description, chosen: s.purchasable,
    facts: [['计量', s.meter], ['价格', s.price || (locked ? '连接会话后查看' : '尚未发布价格')], ['状态', s.purchasable ? '当前组织可下单' : '仅展示'], ...(s.ref ? [['服务编号', s.ref]] : [])],
  }));
}

function recordCards(data, title) {
  const rows = data.items || data.subscriptions || data.ratings || data.allocations || data.wallets || [];
  return rows.map((r) => ({ kicker: title, title: r.name || r.serviceRef || r.id || '记录', facts: [['状态', String(r.status || r.lifecycle || r.amount || 'active')]] }));
}

const apiCards = () => [
  { kicker: 'Catalog 数据域', title: `${DATA_RO} · ${DATA_RW}`, body: views.api[2], span: 'full' },
  ...endpoints.map((operation) => ({ method: operation.method, title: operation.path, body: operation.description, span: 'half', action: operation.method !== 'GET' ? ['图形化操作', () => runOperation(operation)] : null })),
  ...(token() ? [{ title: '清除会话', body: '退出 Catalog，不影响 User Hub。', action: ['清除会话', () => { sessionStorage.removeItem(KEY); setContext(null); loadAll(); }], span: 'half' }] : []),
];

function fill(view, cards, sub) {
  shown[view] = { cards: cards.length ? cards : [{ title: '尚无数据', body: '该组织还没有此类记录。', span: 'half' }], sub: sub ?? views[view][2] };
  if (view === current()) render();
}

function region(className, span, view) {
  const block = node('section', className);
  block.dataset.span = span;
  const tint = hexAppearance.palette === 'spectrum' && view ? viewHues[view] : '';
  if (tint) block.style.setProperty('--region-tint', tint);
  return block;
}

function card(view, c) {
  const block = region('catalog-card', c.span || 'third', view);
  if (c.attn) block.dataset.attn = '';
  if (c.chosen) block.classList.add('active');
  if (c.kicker) block.append(node('p', 'card-kicker', c.kicker));
  const title = node('h3', null, c.title);
  if (c.method) title.prepend(node('span', 'card-method', c.method));
  block.append(title);
  if (c.body) block.append(node('p', 'card-body', c.body));
  if (c.facts?.length) {
    const facts = node('dl', 'card-facts');
    for (const [label, value] of c.facts) facts.append(node('dt', null, label), node('dd', null, value));
    block.append(facts);
  }
  if (c.action) {
    const button = node('button', 'card-action', c.action[0]);
    button.type = 'button'; button.addEventListener('click', c.action[1]);
    block.append(button);
  }
  return block;
}

function render() {
  const view = current();
  const head = region('catalog-head', '12|full');
  const role = context?.memberships?.find(m => m.tenantRef === context.activeTenantRef)?.role;
  head.append(node('h1', null, 'RE8CH Catalog'), node('p', null,
    notice || (unavailable ? 'Catalog 服务暂时不可用；登录会话已保留，请稍后重试。' : context ? `${context.activeTenantRef} · 角色：${role || '成员'}` : '访客预览，登录后读取当前组织的数据。')));
  const go = node('button', 'card-action', token() ? '在 User Hub 切换组织' : '通过 User Hub 登录');
  go.type = 'button'; go.addEventListener('click', () => startLogin());
  head.append(go);
  const links = viewIds.map((id) => {
    const link = region('catalog-view', '5|pair', id);
    const anchor = node('a'); anchor.href = `#${id}`; anchor.innerHTML = icon(viewIcons[id]); anchor.append(node('span', null, views[id][0]));
    if (id === view) { link.classList.add('active'); anchor.setAttribute('aria-current', 'page'); }
    link.append(anchor);
    return link;
  });
  const heading = region('catalog-heading', '13|full', view);
  heading.append(node('h2', null, views[view][0]), node('p', null, shown[view]?.sub || views[view][2]));
  page.replaceChildren(heading, ...links, head, ...(shown[view]?.cards || []).map((c) => card(view, c)));
}

async function load(view) {
  const [title, path] = views[view];
  if (view === 'api') return fill(view, apiCards());
  if (!token()) {
    if (view === 'market' || view === 'products' || view === 'resources') return fill(view, [...serviceCards(preview, true), login], '示例服务，仅展示产品形态');
    return fill(view, [login], '登录后查看');
  }
  shown[view] = { ...shown[view], sub: '正在读取组织数据…' };
  if (view === current()) render();
  try {
    const d = await request(path);
    if (view === 'market' || view === 'products') fill(view, serviceCards(d.items || []));
    else if (view === 'resources') {
      const items = (d.items || []).map(r => ({ ...r, serviceRef: r.id || r.resourceRef, description: r.description || '由 Bifurcate 按当前 User Hub 组织隔离。', meter: r.meter || 'provider-defined' }));
      const fallback = (d.providers || []).map(p => ({ name: providers[p]?.[0] || p, kind: providers[p]?.[1] || '外援资源', description: '组织拥有的外援资源入口，凭据保留在提供方。', meter: 'provider-defined', serviceRef: p }));
      fill(view, serviceCards(items.length ? items : fallback), items.length ? '当前组织资源' : '资源提供方');
    }
    else { const cards = recordCards(d, title); fill(view, cards, cards.length ? `共 ${cards.length} 条记录` : '暂无记录'); }
  } catch (e) {
    if (sessionRejected(e)) { sessionStorage.removeItem(KEY); setContext(null); loadAll(); }
    else fill(view, [{ title: '暂时无法读取', body: e.message, attn: true, span: 'half' }], '暂时无法读取');
  }
}
const loadAll = () => Promise.all(viewIds.map(load));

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
        return fill('api', apiCards());
      }
    }
  } else setContext(null);
  await loadAll();
}

const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function startLogin() {
  if (token()) { location.href = 'https://auth.re8ch.com/#profile'; return; }
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state }));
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
  sessionStorage.setItem(KEY, session.access_token);
}
hexFloat = createFloat();
createField(page, () => [...page.children], { max: 1200, top: 18, bottom: 36 });
applyHexAppearance();
mountHexTuner(text => text);
new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
addEventListener('hashchange', render);
setContext(null);
boot().catch(e => { notice = e.message; setContext(null); });
