const API = 'https://api.re8ch.com/catalog/v1', AUTH = 'https://auth.re8ch.com/auth/v1';
const OAUTH_CLIENT_ID = '78b8cdcf-444a-43c1-aa22-c7947046e481';
const KEY = 're8ch.catalog.access-token', PKCE_KEY = 're8ch.catalog.pkce';
const views = {
  market: ['服务市场', '/services', '浏览组织可购买的服务，查看计量与价格。'],
  consumption: ['我的消费', '/subscriptions', '当前组织的订阅与权益。'],
  products: ['我的产品', '/services', '组织签发的商品、价格版本与发布状态。'],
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
const endpoints = [['GET', '/context', '当前用户、active organization 与成员角色'], ['GET', '/services', '市场和组织签发的商品'], ['POST', '/services', '创建组织商品'], ['PATCH', '/services/{serviceRef}', '更新商品草稿'], ['POST', '/services/{serviceRef}/prices', '发布不可变价格版本'], ['POST', '/services/{serviceRef}/dependencies', '声明 requires、bundles 或 recommends'], ['POST', '/services/{serviceRef}/publish', '健康校验后发布商品'], ['GET · POST', '/resources', '读取或登记外援资源'], ['POST', '/quotes', '冻结价格并预留 Credits'], ['POST', '/quotes/{quoteId}/confirm', '确认报价并创建 entitlement'], ['GET', '/subscriptions', '消费组织的订阅与权益'], ['GET', '/usage', '逐项用量、计价与扣款'], ['GET', '/earnings', '供应商收入、平台费与退款']];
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
const content = $('#content'), notice = $('#notice'), summary = $('#summary');
const esc = v => { const d = document.createElement('div'); d.textContent = String(v ?? ''); return d.innerHTML; };
const initials = name => { const words = String(name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/); return (words.length > 1 ? words.map(w => [...w][0]).join('') : [...words[0]].slice(0, 2).join('')).slice(0, 2).toUpperCase() || '?'; };
let current = 'market';

async function request(path) {
  if (!token()) throw Error('AUTH_REQUIRED');
  const r = await fetch(API + path, { headers: { Authorization: `Bearer ${token()}` }, cache: 'no-store' }), d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const error = Error(d.error || `Catalog API ${r.status}`);
    error.status = r.status;
    throw error;
  }
  return d;
}

const sessionRejected = error => error?.status === 401 || error?.status === 403 || error?.message === 'AUTH_REQUIRED';

function setContext(ctx) {
  const role = ctx?.memberships?.find(m => m.tenantRef === ctx.activeTenantRef)?.role;
  $('#context-state').textContent = ctx ? ctx.activeTenantRef : '访客预览';
  $('#context-state').title = ctx ? ctx.activeTenantRef : '';
  $('#context-state').classList.toggle('connected', !!ctx);
  $('#context-hint').textContent = ctx ? `角色：${role || '成员'}。在 User Hub 切换组织后重新连接。` : '连接 Identity 会话后读取所属组织的数据。';
  $('#session-button').textContent = ctx ? '切换组织' : '登录';
  $('#clear-session').hidden = !ctx;
  notice.hidden = !!ctx;
}

function setContextUnavailable() {
  $('#context-state').textContent = '会话已连接';
  $('#context-state').title = '';
  $('#context-state').classList.add('connected');
  $('#context-hint').textContent = 'Catalog 服务暂时不可用；登录会话已保留，请稍后重试。';
  $('#session-button').textContent = '账户与组织';
  $('#clear-session').hidden = false;
  notice.hidden = true;
}

function renderSummary(v = {}) {
  summary.replaceChildren(...[['已购服务', v.subscriptions ?? '—'], ['本周期用量', v.usage ?? '—'], ['已发布商品', v.products ?? '—'], ['供应商收入', v.earnings ?? '—']].map(([l, n]) => {
    const a = document.createElement('article');
    a.innerHTML = `<span>${l}</span><strong>${esc(n)}</strong>`;
    return a;
  }));
}

// Same algorithm as User Hub's layoutHoneycomb(): fill rows by container width, offset every other row.
function layoutHoneycomb(comb, force = false) {
  const items = [...comb.querySelectorAll('.hex')];
  const style = getComputedStyle(comb);
  const size = parseFloat(style.getPropertyValue('--hex-w')) || 96;
  const gap = parseFloat(style.getPropertyValue('--hex-gap')) || 8;
  const perRow = Math.max(1, Math.min(Number(comb.dataset.hexMax) || Infinity, Math.floor((comb.clientWidth + gap) / (size + gap))));
  const key = `${perRow}:${items.length}`;
  if (!force && comb.dataset.hexLayout === key) return;
  comb.dataset.hexLayout = key;
  const rows = [];
  let row = null, count = 0, capacity = perRow;
  for (const item of items) {
    if (!row || count >= capacity) {
      const shifted = perRow > 1 && rows.length % 2 === 1;
      row = document.createElement('div');
      row.className = `hex-row${shifted ? ' is-shifted' : ''}`;
      capacity = shifted ? perRow - 1 : perRow;
      rows.push(row); count = 0;
    }
    row.append(item); count += 1;
  }
  let grid = comb.querySelector(':scope > .hex-grid');
  if (!grid) { grid = document.createElement('div'); grid.className = 'hex-grid'; comb.append(grid); }
  grid.replaceChildren(...rows);
  comb.classList.toggle('is-single', perRow === 1);
}
const honeycombObserver = 'ResizeObserver' in window ? new ResizeObserver(entries => { for (const e of entries) if (e.target.isConnected) layoutHoneycomb(e.target); else honeycombObserver.unobserve(e.target); }) : null;

function serviceView(s) {
  return {
    name: s.name || s.serviceRef || '未命名服务', kind: s.kind || s.serviceKind || '服务', description: s.description || '暂无说明',
    meter: s.meter || s.meterCode || '—', price: s.price?.display || s.price?.currency || '', purchasable: !!s.purchasable, ref: s.serviceRef || '',
  };
}

function detail(s, locked) {
  const panel = document.createElement('article');
  panel.className = 'detail-panel';
  panel.innerHTML = `<div class="detail-top"><span class="detail-mark">${esc(initials(s.name))}</span><div><h3>${esc(s.name)}</h3><span class="status ${s.purchasable ? 'ok' : ''}">${s.purchasable ? '可购买' : '预览'}</span></div></div>
<p>${esc(s.description)}</p>
<dl class="facts"><dt>类型</dt><dd>${esc(s.kind)}</dd>${s.ref ? `<dt>服务编号</dt><dd><code>${esc(s.ref)}</code></dd>` : ''}<dt>计量</dt><dd><code>${esc(s.meter)}</code></dd><dt>价格</dt><dd>${esc(s.price || (locked ? '连接会话后查看' : '尚未发布价格'))}</dd></dl>
${locked ? '<div class="button-row"><button class="primary" type="button" data-connect>连接会话查看价格</button></div>' : ''}`;
  panel.querySelector('[data-connect]')?.addEventListener('click', startLogin);
  return panel;
}

// Services render as a honeycomb that selects one item, with its details beside it.
function renderServices(items, { title, hint, locked = false } = {}) {
  const list = items.map(serviceView);
  const card = document.createElement('section');
  card.className = 'glass section-card';
  card.innerHTML = `<h2>${esc(title)}</h2><p class="muted">${esc(hint)}</p>`;
  if (!list.length) { card.append($('#empty-template').content.cloneNode(true)); content.replaceChildren(card); return; }
  const layout = document.createElement('div'), comb = document.createElement('div'), slot = document.createElement('div');
  layout.className = 'service-layout'; comb.className = 'hex-comb';
  const select = i => {
    comb.querySelectorAll('.hex').forEach((h, j) => h.setAttribute('aria-pressed', String(i === j)));
    slot.replaceChildren(detail(list[i], locked));
  };
  list.forEach((s, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'hex'; b.setAttribute('aria-pressed', 'false');
    b.innerHTML = `<span class="hex-mark" aria-hidden="true">${esc(initials(s.name))}</span><span class="hex-name">${esc(s.name)}</span><span class="status ${s.purchasable ? 'ok' : ''}">${s.purchasable ? '可购买' : '预览'}</span>`;
    b.onclick = () => select(i);
    comb.append(b);
  });
  layout.append(comb, slot); card.append(layout);
  if (locked) card.insertAdjacentHTML('beforeend', '<p class="footnote">预览数据仅展示产品形态，不是真实账单记录。</p>');
  content.replaceChildren(card);
  layoutHoneycomb(comb, true); honeycombObserver?.observe(comb);
  select(0);
}

function renderPreview() {
  renderServices(preview, { title: '示例服务', hint: '点选一个服务，旁边显示计量方式与说明。', locked: true });
  renderSummary();
}

function renderApi() {
  const card = document.createElement('section');
  card.className = 'glass section-card';
  card.innerHTML = `<h2>Catalog BFF</h2><p class="muted"><code>${API}</code> · Bearer session issued by RE8CH Identity</p><div class="rows api-rows">${endpoints.map(([m, p, d]) => `<article><span class="method">${m}</span><code>${esc(p)}</code><p>${d}</p></article>`).join('')}</div>`;
  content.replaceChildren(card);
}

function renderRecords(data, title) {
  const rows = data.items || data.subscriptions || data.ratings || data.allocations || [];
  const card = document.createElement('section');
  card.className = 'glass section-card';
  card.innerHTML = `<h2>${esc(title)}</h2><p class="muted">${rows.length ? `共 ${rows.length} 条记录` : '暂无记录'}</p>`;
  if (!rows.length) { card.append($('#empty-template').content.cloneNode(true)); content.replaceChildren(card); return; }
  const list = document.createElement('div');
  list.className = 'rows';
  list.innerHTML = rows.map(r => `<article><div><span class="kind">${esc(r.serviceRef && r.name ? r.serviceRef : title)}</span><h3>${esc(r.name || r.serviceRef || r.id || '记录')}</h3></div><span class="pill">${esc(r.status || r.lifecycle || r.amount || 'active')}</span></article>`).join('');
  card.append(list);
  content.replaceChildren(card);
}

function renderError(message) {
  content.innerHTML = `<div class="empty error"><h2>暂时无法读取</h2><p>${esc(message)}</p></div>`;
}

async function load(view = current) {
  current = view;
  const [title, path, subtitle] = views[view];
  $('#view-title').textContent = title;
  $('#view-subtitle').textContent = subtitle;
  document.querySelectorAll('.nav-item').forEach(i => { const on = i.dataset.view === view; i.classList.toggle('active', on); on ? i.setAttribute('aria-current', 'page') : i.removeAttribute('aria-current'); });
  if (view === 'api') return renderApi();
  if (!token()) return renderPreview();
  content.innerHTML = '<div class="loader">正在读取组织数据…</div>';
  try {
    const d = await request(path);
    if (current !== view) return;
    if (view === 'market') renderServices(d.items || [], { title: '可购买的服务', hint: '点选一个服务，旁边显示计量方式与价格。' });
    else if (view === 'products') renderServices(d.items || [], { title: '组织商品', hint: '本组织签发的商品；价格版本发布后不可修改。' });
    else if (view === 'resources') {
      const items = (d.items || []).map(r => ({ ...r, serviceRef: r.id || r.resourceRef, description: r.description || '由 Bifurcate 按当前 User Hub 组织隔离。', meter: r.meter || 'provider-defined' }));
      const fallback = (d.providers || []).map(p => ({ name: providers[p]?.[0] || p, kind: providers[p]?.[1] || '外援资源', description: '组织拥有的外援资源入口，凭据保留在提供方。', meter: 'provider-defined', serviceRef: p }));
      renderServices(items.length ? items : fallback, { title: items.length ? '当前组织资源' : '资源提供方', hint: '组织由 User Hub 验证，资源由 Bifurcate 按租户隔离。' });
    }
    else renderRecords(d, title);
  } catch (e) {
    if (sessionRejected(e)) { sessionStorage.removeItem(KEY); setContext(null); renderPreview(); } else renderError(e.message);
  }
}

async function boot() {
  renderSummary();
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
        renderError(e.message);
        return;
      }
    }
  } else setContext(null);
  load();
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
document.querySelectorAll('[data-icon]').forEach(i => { i.outerHTML = icon(i.dataset.icon); });
document.querySelectorAll('.nav-item').forEach(b => b.onclick = () => load(b.dataset.view));
$('#session-button').onclick = startLogin;
$('#notice-connect').onclick = startLogin;
$('#clear-session').onclick = () => { sessionStorage.removeItem(KEY); setContext(null); load(); };
boot().catch(e => { setContext(null); renderError(e.message); });
