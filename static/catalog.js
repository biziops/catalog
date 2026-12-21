// Catalog service directory: the services organizations registered in Catalog, what each one
// exposes (delivery endpoint, metering interfaces and their prices), and how to call Catalog.
// Data comes only from the signed-in session (catalog_services, billing_wallets); there is no
// sample fallback. Routes owned here: #services, #services/<ref>, #api. books.js owns the rest.
(() => {
  if (!document.body.classList.contains('books')) return;
  const $id = (id) => document.getElementById(id);
  const screen = $id('screen'), sheet = $id('sheet'), views = $id('hero-views');
  const orgSelect = $id('org'), orgPick = $id('org-pick'), switchOrg = $id('switch-org'), orgCurrent = $id('org-current'), search = $id('hero-search');
  const RPC = 'https://db-rw.re8ch.com/identity/rest/v1/rpc';
  const HUB = 'https://auth.re8ch.com/';
  const PAGE = 6;
  const pages = {
    services: ['服务目录', 'Services'], api: ['调用接口', 'API'], ledger: ['账本', 'Ledger'],
    bifurcate: ['Bifurcate 资源配置', 'Bifurcate'],
  };
  const kinds = { platform: '平台服务', software: '软件服务' };
  const modes = { fixed: '固定价', metered: '按量', fixed_and_metered: '固定价＋按量' };
  const lifecycles = { published: '已发布', paused: '已暂停', retired: '已下架' };
  const operations = [
    ['catalog_services', '列出可见服务', '无', '只读'],
    ['catalog_subscriptions', '当前活动组织的订阅与权益', '无', '只读'],
    ['catalog_usage', '当前活动组织的用量', '无', '只读'],
    ['catalog_earnings', '当前活动组织的收入', '无', '只读'],
    ['catalog_orders', '最近 50 笔个人订单', '无', '只读'],
    ['catalog_order', '读取一笔个人订单', 'p_order_id (uuid)', '只读'],
    ['catalog_reserve', '冻结价格并预留 Credits', 'p_account, p_service_ref, p_scope_hash, p_expires, p_idempotency_key', '预留 Credits'],
    ['catalog_confirm', '确认报价，结算并签发组织权益', 'p_quote (uuid)', '扣除 Credits'],
  ];
  let services = null, book = null, failure = '', loading = false;
  // Service icons: a line glyph chosen by the service family in the reference
  // (platform/<family>.…). The shapes are fixed strings in this file, never from data.
  const GLYPHS = {
    ai: '<path d="M12 3l1.8 4.6L18.5 9l-4.7 1.5L12 15l-1.8-4.5L5.5 9l4.7-1.4z"/><path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
    database: '<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13"/><path d="M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
    network: '<circle cx="12" cy="5" r="2.4"/><circle cx="5" cy="19" r="2.4"/><circle cx="19" cy="19" r="2.4"/><path d="M12 7.4v4.1M12 11.5l-5.3 5.7M12 11.5l5.3 5.7"/>',
    compute: '<rect x="5.5" y="5.5" width="13" height="13" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx=".5"/><path d="M9.5 2.5v3M14.5 2.5v3M9.5 18.5v3M14.5 18.5v3M2.5 9.5h3M2.5 14.5h3M18.5 9.5h3M18.5 14.5h3"/>',
    storage: '<path d="M3.5 7.5L12 3l8.5 4.5v9L12 21l-8.5-4.5z"/><path d="M3.5 7.5L12 12l8.5-4.5M12 12v9"/>',
    ledger: '<path d="M6 3.5h10.5a2 2 0 0 1 2 2v15H7.5a2.5 2.5 0 0 1-2.5-2.5V4.5a1 1 0 0 1 1-1z"/><path d="M5 18a2.5 2.5 0 0 1 2.5-2.5h11M9 8h6M9 11.5h4"/>',
    service: '<path d="M12 2.8l7.9 4.6v9.2L12 21.2l-7.9-4.6V7.4z"/><path d="M12 8.2l3.3 1.9v3.8L12 15.8l-3.3-1.9v-3.8z"/>',
  };
  const family = (ref) => {
    const f = String(ref || '').split('/').pop().split('.')[0].toLowerCase();
    if (/^(ai|model|llm)/.test(f)) return 'ai';
    if (/^(database|db|postgres)/.test(f)) return 'database';
    if (/^(network|net|edge|dns)/.test(f)) return 'network';
    if (/^(compute|runtime|workload|gpu)/.test(f)) return 'compute';
    if (/^(storage|object|bucket|file)/.test(f)) return 'storage';
    if (/^(application|ledger|billing|book)/.test(f)) return 'ledger';
    return 'service';
  };
  const glyph = (ref) => {
    const box = node('span', { class: 'svc-icon', 'aria-hidden': 'true' });
    box.innerHTML = `<svg viewBox="0 0 24 24">${GLYPHS[family(ref)]}</svg>`;
    return box;
  };
  let filter = { owner: 'all', kind: 'all', query: '', page: 0 };

  const route = () => {
    const h = decodeURIComponent(location.hash.slice(1));
    if (!h || h === 'services') return { page: 'services' };
    if (h.startsWith('services/')) return { page: 'services', ref: h.slice(9) };
    if (h === 'api') return { page: 'api' };
    if (h.startsWith('bifurcate')) return { page: 'bifurcate' };
    return { page: 'ledger' }; // #ledger/... (ledger.js); #book and #statements redirect there
  };
  const mine = () => ['services', 'api'].includes(route().page);
  const node = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'text') el.textContent = v;
      else if (k === 'on') for (const [type, fn] of Object.entries(v)) el.addEventListener(type, fn);
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
    return el;
  };
  // replaceChildren turns null into the text "null"; drop empty slots first.
  const put = (...kids) => screen.replaceChildren(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  const yuan = (minor) => {
    if (minor == null) return null;
    const n = BigInt(String(minor)), neg = n < 0n, d = (neg ? -n : n).toString().padStart(3, '0');
    return (neg ? '−' : '') + '¥' + BigInt(d.slice(0, -2)).toLocaleString('en-US') + '.' + d.slice(-2);
  };
  const atoms = (v, scale) => {
    const n = BigInt(String(v)), digits = (n < 0n ? -n : n).toString().padStart(scale + 1, '0');
    return (n < 0n ? '−' : '') + BigInt(scale ? digits.slice(0, -scale) : digits).toLocaleString('en-US') + (scale ? '.' + digits.slice(-scale) : '');
  };
  const when = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const orgName = (ref) => book?.context?.memberships?.find((m) => m.tenantRef === ref)?.displayName || ref;
  const endpointKind = (ref) => /^https:\/\//i.test(ref || '') ? 'https' : /^finops:/.test(ref || '') ? 'finops' : 'other';
  const status = (s) => s.lifecycle !== 'published' ? ['warn', lifecycles[s.lifecycle] || s.lifecycle]
    : s.provider_healthy ? ['ok', '运行正常'] : ['muted', '健康待确认'];

  // Services after the organization filter and search, before the section (kind) filter:
  // the section tabs count these, so a tab's number is what clicking it shows.
  const visible = () => {
    const q = filter.query.trim().toLowerCase();
    return (services || []).filter((s) => (filter.owner === 'all' || s.owner_tenant_ref === filter.owner)
      && (!q || [s.name, s.service_ref, s.endpoint_ref, s.description, ...(s.price?.components || []).map((c) => c.meter_code), ...(s.interfaces || []).map((o) => o.method + ' ' + o.path + ' ' + (o.summary || ''))].join(' ').toLowerCase().includes(q)));
  };

  // ---- hero (bound to the page: breadcrumb, title, context, sections) ----
  function hero() {
    const r = route(), [zh] = pages[r.page];
    $id('crumb-page').textContent = zh;
    $id('hero-title').textContent = zh;
    document.title = zh + ' · RE8CH Catalog';
    const signedIn = !!token();
    const ctx = book?.context;
    const active = ctx ? orgName(ctx.activeTenantRef) : '';
    const subs = {
      services: !signedIn ? '组织在 Catalog 上登记的服务、交付端点、计量接口与价格。登录后按你的组织权限显示。'
        : services ? `${services.length} 个可见服务 · 来自 ${new Set(services.map((s) => s.owner_tenant_ref)).size} 个签发组织` + (active ? ` · 当前活动组织 ${active}` : '')
          : '正在读取服务目录…',
      api: 'Catalog 原生接口经 Identity PostgREST 暴露，使用 User Hub 签发的会话调用。',
      ledger: '按 GnuCash 的方式记账：科目、登记簿、交易分录和期间报表。个人与当前组织各一本，同一笔用量在消费方和提供方各按自己的视角入账。',
      bifurcate: '用当前组织的钱包配置公开模型和计量预算。',
    };
    $id('hero-sub').textContent = subs[r.page];
    orgCurrent.hidden = !signedIn;
    switchOrg.textContent = (active || '在 User Hub 选择') + ' ↗';
    search.hidden = !(signedIn && r.page === 'services' && services?.length);
    if (search.value !== filter.query) search.value = filter.query;
    orgPick.hidden = !(signedIn && r.page === 'services' && services?.length);
    if (!orgPick.hidden) {
      const owners = [...new Set(services.map((s) => s.owner_tenant_ref))];
      const want = ['all', ...owners];
      const signature = want.join('|') + (ctx ? '#' : '');
      if (orgSelect.dataset.signature !== signature) {
        orgSelect.dataset.signature = signature;
        orgSelect.replaceChildren(node('option', { value: 'all', text: '全部签发组织' }),
          ...owners.map((o) => node('option', { value: o, text: orgName(o) + (o === ctx?.activeTenantRef ? '（当前）' : '') })));
      }
      if (!want.includes(filter.owner)) filter.owner = 'all';
      orgSelect.value = filter.owner;
    }
    // Section buttons only where a page has sections; the navigator carries the page level.
    // ledger.js draws the book's own sections.
    if (r.page === 'ledger') return markNavigator(r.page);
    views.replaceChildren();
    if (r.page === 'services' && signedIn && new Set((services || []).map((s) => s.service_kind)).size > 1) {
      const seen = visible(), counts = { all: seen.length }, present = new Set(services.map((s) => s.service_kind));
      for (const s of seen) counts[s.service_kind] = (counts[s.service_kind] || 0) + 1;
      for (const [k, label] of [['all', '全部'], ...Object.entries(kinds)]) {
        if (k !== 'all' && !present.has(k)) continue;
        views.append(node('button', { type: 'button', role: 'tab', 'aria-selected': String(filter.kind === k),
          on: { click: () => { filter.kind = k; filter.page = 0; render(); } } }, label, node('span', { text: String(counts[k] || 0) })));
      }
    }
    views.hidden = !views.children.length;
    markNavigator(r.page);
  }

  function markNavigator(page) {
    const nav = document.querySelector('re8ch-navigator');
    if (!nav) return;
    try {
      const links = JSON.parse(nav.getAttribute('links')); let changed = false;
      const here = '#' + (page === 'bifurcate' ? 'ledger' : page);
      for (const link of links) { const on = link.href === here; if (Boolean(link.current) !== on) { link.current = on; changed = true; } }
      if (changed) nav.setAttribute('links', JSON.stringify(links));
    } catch { /* the navigator keeps its own links */ }
  }

  // ---- data ----
  async function load() {
    if (!token()) { services = null; failure = ''; return render(); }
    if (loading) return;
    loading = true;
    try {
      const d = await ledgerRpc('catalog_services');
      if (!Array.isArray(d?.items)) throw Error('目录格式无法识别');
      services = d.items; failure = '';
    } catch (error) {
      if (sessionRejected(error)) { services = null; window.catalogSession?.clear(); }
      else failure = '服务目录暂时读不到（' + (error.status || error.message) + '）。登录会话已保留，可以稍后重试。';
    } finally { loading = false; render(); }
  }

  // ---- pages ----
  function render() {
    hero();
    const r = route();
    if (!mine()) { if (sheet.open && sheet.dataset.owner !== 'ledger') sheet.close(); return; }
    if (r.page === 'api') { if (sheet.open) sheet.close(); return renderApi(); }
    renderServices();
    if (r.ref && services) openDetail(r.ref); else if (sheet.open) sheet.close();
  }

  function signedOut() {
    put(node('section', { class: 'card gate' },
      node('h2', { text: '登录后查看组织服务' }),
      node('p', { text: '服务目录只显示你的组织有权看到的服务。登录通过 User Hub 完成，Catalog 不保存你的密码。' }),
      node('div', { class: 'row' },
        node('button', { class: 'primary', type: 'button', on: { click: () => startLogin().catch(() => {}) } }, '通过 User Hub 登录 ↗'),
        node('a', { class: 'ghost', href: '#api' }, '先看调用接口')),
      node('p', { class: 'muted', text: '已在 auth.re8ch.com 登录？点右上角 User Hub 按钮，会话会自动带回这里。' })));
  }

  function renderServices() {
    if (!token()) return signedOut();
    if (failure) {
      return put(node('section', { class: 'card gate' }, node('h2', { text: '暂时读不到' }), node('p', { text: failure }),
        node('div', { class: 'row' }, node('button', { type: 'button', on: { click: load } }, '重试'))));
    }
    if (!services) return put(node('div', { class: 'card empty', text: '正在读取服务目录…' }));
    const rows = visible().filter((s) => filter.kind === 'all' || s.service_kind === filter.kind);
    const pagesCount = Math.max(1, Math.ceil(rows.length / PAGE));
    filter.page = Math.min(filter.page, pagesCount - 1);
    const shown = rows.slice(filter.page * PAGE, filter.page * PAGE + PAGE);
    const table = node('table', { class: 'directory' },
      node('thead', {}, node('tr', {}, ['服务', '签发组织', '接口', '计价', '状态'].map((h) => node('th', { scope: 'col', text: h })))),
      node('tbody', {}, shown.map((s) => {
        const [tone, label] = status(s), comps = s.price?.components || [], kind = endpointKind(s.endpoint_ref);
        const open = () => { location.hash = 'services/' + encodeURIComponent(s.service_ref); };
        return node('tr', { tabindex: '0', on: { click: open, keydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } } },
          node('td', { 'data-label': '服务' }, node('div', { class: 'svc' }, glyph(s.service_ref), node('div', {}, node('b', { text: s.name || s.service_ref }), node('code', { text: s.service_ref })))),
          node('td', { 'data-label': '签发组织' }, orgName(s.owner_tenant_ref), node('small', { text: kinds[s.service_kind] || s.service_kind })),
          node('td', { 'data-label': '接口' }, node('span', { class: 'chip ' + kind, text: kind === 'https' ? 'HTTPS 端点' : kind === 'finops' ? '平台计量' : '端点' }),
            node('small', { text: [s.interfaces?.length ? s.interfaces.length + ' 个接口操作' : '', comps.length ? comps.length + ' 个计量接口' : '无计量接口'].filter(Boolean).join(' · ') })),
          node('td', { 'data-label': '计价' }, modes[s.pricing_mode] || s.pricing_mode, node('small', { text: s.price ? 'v' + s.price.version : '未发布价格' })),
          node('td', { 'data-label': '状态' }, node('span', { class: 'pill ' + tone, text: label }), s.can_manage ? node('small', { text: '你可管理' }) : null));
      })));
    const pager = node('div', { class: 'pager' },
      node('span', { text: rows.length ? `第 ${filter.page + 1} / ${pagesCount} 页 · 共 ${rows.length} 个` : '' }),
      node('button', { type: 'button', disabled: filter.page === 0, on: { click: () => { filter.page--; renderServices(); } } }, '上一页'),
      node('button', { type: 'button', disabled: filter.page >= pagesCount - 1, on: { click: () => { filter.page++; renderServices(); } } }, '下一页'));
    put(
      node('div', { class: 'toolbar' }, orgPick.hidden ? null : orgPick, node('span', { class: 'grow' }), node('button', { type: 'button', on: { click: load } }, '↻ 刷新')),
      rows.length ? node('div', { class: 'card table-card' }, table) : node('div', { class: 'card empty', text: services.length ? '没有符合条件的服务。' : '你的组织目前看不到任何已登记的服务。' }),
      rows.length > PAGE ? pager : null,
      node('p', { class: 'note', text: '服务由签发组织在 Catalog 登记；价格以人民币发布、以 Credits 结算。点一行查看端点、计量接口和调用方式。' }));
  }

  function openDetail(ref) {
    const s = services.find((x) => x.service_ref === ref);
    if (!s) {
      sheet.replaceChildren(node('header', {}, node('h2', { id: 'sheet-title', text: '找不到这个服务' }), closeButton()),
        node('p', { text: '服务编号 ' + ref + ' 不在你可见的目录里。它可能已下架，或你当前的组织没有权限。' }));
    } else sheet.replaceChildren(...detail(s).flat(Infinity).filter(Boolean));
    delete sheet.dataset.owner;
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }
  const closeButton = () => node('button', { type: 'button', class: 'close', 'aria-label': '关闭', on: { click: () => sheet.close() } }, '✕');
  sheet.addEventListener('close', () => { if (route().ref) history.replaceState(null, '', '#services'); hero(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

  function detail(s) {
    const [tone, label] = status(s), kind = endpointKind(s.endpoint_ref), comps = s.price?.components || [], ops = Array.isArray(s.interfaces) ? s.interfaces : [];
    const copy = node('button', { type: 'button', class: 'sm', on: { click: () => navigator.clipboard?.writeText(s.service_ref).then(() => { copy.textContent = '已复制'; }) } }, '复制编号');
    const facts = [['签发组织', orgName(s.owner_tenant_ref)], ['类型', kinds[s.service_kind] || s.service_kind], ['计价模式', modes[s.pricing_mode] || s.pricing_mode],
      ['生命周期', lifecycles[s.lifecycle] || s.lifecycle], ['可购买', s.purchasable ? '是' : '否（需已发布且健康）']];
    const statements = (book?.services || []).filter((x) => x.ref === s.service_ref);
    const call = JSON.stringify({ p_account: '<Credit 账户 ID>', p_service_ref: s.service_ref, p_scope_hash: '<64 位十六进制>', p_expires: '<一小时内的时间>', p_idempotency_key: '<幂等键>' }, null, 2);
    return [
      node('header', {}, node('div', { class: 'svc' }, glyph(s.service_ref), node('div', {}, node('h2', { id: 'sheet-title', text: s.name || s.service_ref }), node('code', { text: s.service_ref }))), closeButton()),
      node('div', { class: 'row' }, node('span', { class: 'pill ' + tone, text: label }), s.can_manage ? node('span', { class: 'pill', text: '你可管理' }) : null, copy),
      node('p', { class: s.description ? '' : 'muted', text: s.description || '签发组织尚未填写说明。' }),
      node('dl', { class: 'facts' }, facts.map(([k, v]) => [node('dt', { text: k }), node('dd', { text: v })])),
      node('h3', { text: '交付端点' }),
      node('div', { class: 'endpoint' }, node('span', { class: 'chip ' + kind, text: kind === 'https' ? 'HTTPS' : kind === 'finops' ? '平台计量键' : '端点' }),
        kind === 'https' ? node('a', { href: s.endpoint_ref, target: '_blank', rel: 'noopener noreferrer', text: s.endpoint_ref + ' ↗' }) : node('code', { text: s.endpoint_ref })),
      node('p', { class: 'note', text: kind === 'finops' ? '由平台网关按下面的计量接口记账，不对外暴露独立 URL。' : ops.length ? '下面的接口操作相对于这个端点。' : 'Catalog 只登记一个交付端点；签发组织还没有登记具体的接口操作。' }),
      ops.length ? [node('h3', { text: `接口操作（${ops.length}）` }),
        node('div', { class: 'card table-card' }, node('table', { class: 'ops' },
          node('thead', {}, node('tr', {}, ['方法', '路径', '说明'].map((h) => node('th', { text: h })))),
          node('tbody', {}, ops.map((o) => node('tr', {}, node('td', {}, node('span', { class: 'method ' + String(o.method).toLowerCase(), text: o.method })),
            node('td', {}, node('code', { text: o.path })), node('td', { text: o.summary || '' })))))),
        s.interface_source && /^https:\/\//.test(s.interface_source) ? node('p', { class: 'note' }, '完整契约：', node('a', { href: s.interface_source, target: '_blank', rel: 'noopener noreferrer', text: s.interface_source + ' ↗' })) : null] : null,
      node('h3', { text: '计量接口与单价' }),
      comps.length || s.price?.fixed_amount_minor != null ? node('div', { class: 'card table-card' }, node('table', {},
        node('thead', {}, node('tr', {}, ['计量接口', '单价'].map((h) => node('th', { text: h })))),
        node('tbody', {},
          s.price?.fixed_amount_minor != null ? node('tr', {}, node('td', { text: '固定价' }), node('td', { text: yuan(s.price.fixed_amount_minor) + ' / 每次开通' })) : null,
          comps.map((c) => node('tr', {}, node('td', {}, node('code', { text: c.meter_code })),
            node('td', { text: yuan(c.amount_minor) + ' / ' + (c.display_unit || c.bundle_quantity + ' 单位') })))))) : node('p', { class: 'muted', text: '尚未发布价格。' }),
      s.price ? node('p', { class: 'note', text: `价格版本 v${s.price.version} · ${when(s.price.effective_at)} 生效 · ${s.price.currency} 发布，以 Credits 结算；新版本只对之后的订单生效。` }) : null,
      node('h3', { text: '结算（你可见的组织）' }),
      statements.length && statements.some((x) => x.statements?.length) ? node('div', { class: 'card table-card' }, node('table', {},
        node('thead', {}, node('tr', {}, ['组织', '单位', '收入', '退款', '平台费', '净入账'].map((h) => node('th', { text: h })))),
        node('tbody', {}, statements.flatMap((x) => (x.statements || []).map((r) => node('tr', {},
          node('td', { text: orgName(x.org) }), node('td', { text: r.unit }), ...['4110', '4910', 'fee', 'net'].map((k) => node('td', { text: atoms(r[k], r.scale) })))))))) :
        node('p', { class: 'muted', text: book ? '该服务在你的组织中还没有结算记录。' : '正在读取账本…' }),
      node('h3', { text: '调用方式' }),
      s.price?.fixed_amount_minor != null
        ? node('div', {}, node('p', { text: '先预留 Credits 冻结价格，再确认结算。两步都用你的 User Hub 会话：' }),
          node('pre', { text: `POST ${RPC}/catalog_reserve\nAuthorization: Bearer <User Hub 会话>\n\n${call}\n\nPOST ${RPC}/catalog_confirm\n{"p_quote": "<上一步返回的报价 ID>"}` }))
        : node('p', { text: '按量服务无需预订：使用时由平台按上面的计量接口记录用量，每小时以 Credits 结算，明细在 User Hub 的账单里。' }),
      node('div', { class: 'row links' },
        node('a', { class: 'ghost', href: HUB + '#billing', target: 're8ch-user-hub', rel: 'opener' }, '在 User Hub 查看余额与账单 ↗'),
        s.can_manage ? node('a', { class: 'ghost', href: '#ledger/org/reports/service' }, '查看经营报表') : null,
        node('a', { class: 'ghost', href: '#api' }, '全部调用接口')),
    ];
  }

  function renderApi() {
    put(
      node('section', { class: 'card' },
        node('h2', { text: '接口地址' }), node('pre', { text: RPC + '/<接口名>' }),
        node('p', { class: 'note', text: '全部为 POST，请求体是 JSON。Authorization 使用 User Hub 签发的 Bearer 会话；当前组织和权限在服务端核实，浏览器传来的组织头不会被采信。' })),
      node('div', { class: 'card table-card' }, node('table', { class: 'directory' },
        node('thead', {}, node('tr', {}, ['接口', '说明', '参数', '影响'].map((h) => node('th', { text: h })))),
        node('tbody', {}, operations.map(([name, what, args, effect]) => node('tr', {},
          node('td', { 'data-label': '接口' }, node('span', { class: 'chip https', text: 'POST' }), node('code', { text: '/' + name })),
          node('td', { 'data-label': '说明', text: what }), node('td', { 'data-label': '参数' }, node('code', { text: args })),
          node('td', { 'data-label': '影响' }, node('span', { class: 'pill ' + (effect === '只读' ? 'ok' : 'warn'), text: effect }))))))),
      node('div', { class: 'row links' },
        node('a', { class: 'ghost', href: 'https://bzops.net/api/', target: '_blank', rel: 'noopener' }, '完整接口参考（含请求面板）↗'),
        node('a', { class: 'ghost', href: 'https://github.com/biziops/identity-gitops/blob/main/openapi/native-catalog.yaml', target: '_blank', rel: 'noopener' }, 'OpenAPI 契约 ↗')));
  }

  // ---- wiring ----
  search.addEventListener('input', () => { filter.query = search.value; filter.page = 0; if (route().page === 'services' && !route().ref) renderServices(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || search.hidden || sheet.open) return;
    const t = e.target; if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault(); search.focus(); search.select();
  });
  orgSelect.addEventListener('change', () => { filter.owner = orgSelect.value; filter.page = 0; render(); });
  window.addEventListener('hashchange', render);
  // books.js re-reads the book every 30 s; redraw the list only the first time so typing is not interrupted.
  window.addEventListener('catalog-book', (e) => { const first = !book; book = e.detail; if (first) render(); else hero(); });
  window.addEventListener('catalog-session-change', () => { book = null; services = null; load(); });
  window.addEventListener('re8ch-theme-change', () => hero());
  // books.js finishes any OAuth return first; wait for it before the first read.
  // User Hub links here with ?signin=hub: the person is signed in there and has consented, so
  // sign in straight away instead of showing a sign-in prompt. The flag is dropped from the address first.
  const fromHub = new URLSearchParams(location.search).get('signin') === 'hub';
  if (fromHub) history.replaceState(null, '', location.pathname + location.hash);
  const start = () => (window.catalogReady || Promise.resolve())
    .then(() => (fromHub && !token() ? startLogin() : load()), load);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  hero();
})();
