// Catalog service directory: the services organizations registered in Catalog, what each one
// exposes (delivery endpoint, metering interfaces and their prices), opening a service
// (catalog_reserve → catalog_confirm), the active organization's subscriptions and the
// person's orders, and the generated call reference. Data comes only from the signed-in
// session; there is no sample fallback.
// Routes owned here: #services, #services/<ref>, #subscriptions, #orders, #orders/<id>, #api.
// console.js owns #usage and #publish through window.catalogPages; books.js owns the rest.
(() => {
  if (!document.body.classList.contains('books')) return;
  const $id = (id) => document.getElementById(id);
  const screen = $id('screen'), sheet = $id('sheet'), views = $id('hero-views');
  const orgPick = $id('org-pick'), orgCurrent = $id('org-current'), search = $id('hero-search');
  const RPC = 'https://db-rw.re8ch.com/identity/rest/v1/rpc';
  const HUB = 'https://auth.re8ch.com/';
  const PAGE = 15;
  const selected=()=>window.catalogLegacy?.org;
  const directoryOwner = () => selected() === 'admin' ? 'all' : selected() || 'all';
  const browsing=()=>book&&selected()!==book.context.activeTenantRef;
  const pages = {
    overview:['经营概览','Overview'],flow:['资源分流','Resource flow'],
    services: ['服务目录', 'Services'], usage: ['用量与配额', 'Usage'], publish: ['发布管理', 'Publishing'], api: ['调用接口', 'API'],
    ledger: ['账本', 'Ledger'], bifurcate: ['Bifurcate 资源配置', 'Bifurcate'],
  };
  const kinds = { platform: '平台服务', software: '软件服务' };
  const modes = { fixed: '固定价', metered: '按量', fixed_and_metered: '固定价＋按量' };
  const lifecycles = { draft: '草稿', published: '已发布', paused: '已暂停', retired: '已下架' };
  const subStates = { active: '生效中', pending: '待生效', cancelled: '已取消', canceled: '已取消', expired: '已到期', suspended: '已暂停' };
  let services = null, book = null, failure = '', generation = 0;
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
  const tourIcon = (name) => {
    const box = node('span', { class: 'svc-icon', 'aria-hidden': 'true' });
    box.innerHTML = `<svg viewBox="0 0 24 24">${GLYPHS[name]}</svg>`;
    return box;
  };
  let subs = null, orders = null, listFailure = '';
  let filter = { owner: 'all', kind: 'all', status: 'all', query: '', page: 0, sort: 'name', desc: false };

  const route = () => {
    const h = decodeURIComponent(location.hash.slice(1));
    if(h==='overview'||h==='flow'||(!h&&token()))return {page:h||'overview'};
    if (h === 'services'||!h) return { page: 'services', section: 'directory' };
    if (h.startsWith('services/')) return { page: 'services', section: 'directory', ref: h.slice(9) };
    if (h === 'subscriptions') return { page: 'services', section: 'subscriptions' };
    if (h === 'orders') return { page: 'services', section: 'orders' };
    if (h.startsWith('orders/')) return { page: 'services', section: 'orders', order: h.slice(7) };
    const [head, ...rest] = h.split('/');
    if (head === 'usage' || head === 'publish') return { page: head, section: rest[0] || '', id: rest.slice(1).join('/') };
    if (h === 'api') return { page: 'api' };
    if (h.startsWith('bifurcate')) return { page: 'bifurcate' };
    return { page: 'ledger' }; // #ledger/... (ledger.js); #book and #statements redirect there
  };
  const mine = () => ['overview','flow','services', 'api', 'usage', 'publish'].includes(route().page);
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
  const atoms = (v, scale = 0) => {
    if (v == null || v === '') return '—';
    if (!/^-?\d+$/.test(String(v))) return String(v);
    const n = BigInt(String(v)), digits = (n < 0n ? -n : n).toString().padStart(scale + 1, '0');
    return (n < 0n ? '−' : '') + BigInt(scale ? digits.slice(0, -scale) : digits).toLocaleString('en-US') + (scale ? '.' + digits.slice(-scale) : '');
  };
  const when = (t) => t ? new Date(t).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
  const orgName = (ref) => book?.context?.memberships?.find((m) => m.tenantRef === ref)?.displayName || ref;
  const activeRole = () => { const c = book?.context; return c?.memberships?.find((m) => m.tenantRef === c.activeTenantRef && m.status === 'active')?.role || ''; };
  const serviceName = (ref) => services?.find((s) => s.service_ref === ref)?.name || ref;
  const endpointKind = (ref) => /^https:\/\//i.test(ref || '') ? 'https' : /^finops:/.test(ref || '') ? 'finops' : 'other';
  const status = (s) => s.lifecycle !== 'published' ? ['warn', lifecycles[s.lifecycle] || s.lifecycle]
    : s.provider_healthy ? ['ok', '运行正常'] : ['muted', '健康待确认'];
  // Database errors come back as English sentences; say what they mean for the person.
  const reasons = [
    [/wallet access denied|quote access denied|account access denied/, '这个钱包不属于当前组织，或你在当前组织没有使用钱包的角色（owner、admin 或 billing）。'],
    [/service unavailable/, '服务未发布，或签发组织的健康检查没有通过。'],
    [/fixed price unavailable/, '这个服务没有固定价格，不能预订开通。'],
    [/invalid quote idempotency key/, '幂等键无效。'],
    [/quote idempotency conflict|23505|unique/, '同一个幂等键已经用于另一份报价。请重新开始。'],
    [/invalid quote|invalid_parameter/, '报价参数无效：有效期必须在一小时之内。'],
    [/insufficient|balance/, 'Credits 余额不足。请先在 User Hub 充值。'],
    [/quote is not reserved/, '报价已经失效（过期或已释放）。请重新开始。'],
    [/CNY Credits rate unavailable/, '暂时没有人民币兑 Credits 的汇率，稍后再试。'],
    [/quoted dependency unavailable/, '依赖的服务暂不可用，无法报价。'],
    [/metered tariff changed/, '按量价格已更新，请重新开始。'],
    [/settle recorded measurements before closing/, '还有未结算的计量记录，结算后才能关闭配额。'],
    [/quota consumer denied|quota access denied/, '你在当前组织没有这个配额的权限。'],
    [/organization role does not permit/, '当前组织的角色不能执行这个操作（需要 admin）。'],
    [/draft changes require paused or retired/, '修改服务信息时，生命周期只能设为「已暂停」或「已下架」；重新上架请用「发布」。'],
    [/price does not match service pricing mode/, '价格与计价模式不符：固定价只填固定金额，按量只填计量项，两者都要则都填。'],
    [/price requires a fixed or metered component/, '价格至少要有固定金额或一个计量项，并填写价格来源。'],
    [/invalid interface declaration/, '接口操作格式不对：方法须为 GET/POST/PUT/PATCH/DELETE，路径以 / 开头，同一方法和路径不能重复。'],
    [/service owner access denied|service pricing access denied/, '只有签发组织的 admin 能修改这个服务。'],
  ];
  const explain = (error) => {
    const raw = [error?.detail, error?.message].filter(Boolean).join(' · ');
    if (error?.status === 401 || error?.message === 'AUTH_REQUIRED') return '登录已失效，请重新登录。';
    const hit = reasons.find(([re]) => re.test(raw));
    return hit ? hit[1] : (error?.status ? `请求未成功（${error.status}）` : '网络中断，结果未确认') + (error?.detail ? '：' + error.detail : '。');
  };

  // Services after the organization filter and search, before the kind filter.
  const visible = (owner = filter.owner) => {
    const q = filter.query.trim().toLowerCase();
    return (services || []).filter((s) => (owner === 'all' || s.owner_tenant_ref === owner)
      && (!q || [s.name, s.service_ref, s.endpoint_ref, s.description, ...(s.price?.components || []).map((c) => c.meter_code), ...(s.interfaces || []).map((o) => o.method + ' ' + o.path + ' ' + (o.summary || ''))].join(' ').toLowerCase().includes(q)));
  };

  // ---- hero (bound to the page: breadcrumb, title, context, sections) ----
  function sectionsFor(r) {
    if (r.page === 'services') return [['#services', '全部服务', services?.length], ['#subscriptions', '我的订阅', subs?.length], ['#orders', '我的订单', orders?.length]]
      .map(([href, label, n]) => ({ href, label, count: n, on: href.slice(1) === (r.section === 'directory' ? 'services' : r.section) }));
    return window.catalogPages?.[r.page]?.sections?.(r) || [];
  }
  function hero() {
    const r = route(), [zh] = pages[r.page] || pages.ledger;
    $id('crumb-page').textContent = zh;
    $id('hero-title').textContent = zh;
    document.title = zh + ' · RE8CH Catalog';
    const signedIn = !!token();
    const ctx = book?.context;
    const active = ctx ? orgName(selected()) : '';
    const lines = {
      overview:'查看组织可用额度和最近结算期间的经营结果。',
      flow:'从 admin 追踪集群资源分摊、服务依赖和 Credits 流向。',
      services: !signedIn ? '组织在 Catalog 上登记的服务、交付端点、计量接口与价格。登录后按你的组织权限显示。'
        : services ? `${services.length} 个可见服务 · 来自 ${new Set(services.map((s) => s.owner_tenant_ref)).size} 个签发组织` + (active ? ` · 查看组织 ${active}` : '')
          : failure ? '服务目录读取失败，请重试。' : '正在读取服务目录…',
      usage: '查看当前组织用了哪些服务、预留了多少 Credits，以及每笔用量如何结算。',
      publish: '先登记服务，再设置价格和接口。通过健康检查后即可上架。',
      api: '查看服务支持的操作、参数和调用方式。请使用 User Hub 登录。',
      ledger: '先选择个人或组织。点开科目查收支明细，或在报表中查看一段时间内的收入和费用。',
      bifurcate: '用当前组织的钱包配置公开模型和计量预算。',
    };
    $id('hero-sub').textContent = lines[r.page] || '';
    orgCurrent.hidden = !signedIn || !ctx;
    const listing = signedIn && r.page === 'services' && r.section === 'directory' && services?.length;
    search.hidden = !listing;
    if (search.value !== filter.query) search.value = filter.query;
    orgPick.hidden=true;
    if (r.page === 'ledger') return markNavigator(r.page);
    views.replaceChildren();
    if (signedIn) for (const s of sectionsFor(r)) {
      views.append(node('a', { href: s.href, role: 'tab', 'aria-selected': String(!!s.on), class: 'view-tab' }, s.label, s.count != null ? node('span', { text: String(s.count) }) : null));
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
    const request = ++generation;
    failure = '';
    if (!token()) { services = subs = orders = null; return render(); }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      if (!services) render();
      const d = await ledgerRpc('catalog_services', {}, controller.signal);
      if (request !== generation) return;
      if (!Array.isArray(d?.items)) throw Error('目录格式无法识别');
      services = d.items; failure = '';
    } catch (error) {
      if (request !== generation) return;
      if (controller.signal.aborted) failure = '读取超过 15 秒，请重试。';
      else if (sessionRejected(error)) { services = null; window.catalogSession?.clear(); }
      else failure = '服务目录暂时读不到（' + (error.status || error.message) + '）。登录会话已保留，可以稍后重试。';
    } finally { clearTimeout(timeout); if (request === generation) render(); }
    if (request !== generation) return;
    loadLists();
  }
  // Subscriptions belong to the active organization; orders to the person. Both are small (≤ 50).
  async function loadLists() {
    if (!token()) return;
    const current = generation;
    const [s, o] = await Promise.allSettled([ledgerRpc('catalog_subscriptions'), ledgerRpc('catalog_orders')]);
    if (current !== generation) return;
    subs = s.status === 'fulfilled' ? (Array.isArray(s.value?.items) ? s.value.items : []) : null;
    orders = o.status === 'fulfilled' ? (Array.isArray(o.value) ? o.value : Array.isArray(o.value?.items) ? o.value.items : []) : null;
    const err = [s, o].find((x) => x.status === 'rejected')?.reason;
    listFailure = err ? explain(err) : '';
    if (route().page === 'services') render(); else hero();
  }

  // ---- pages ----
  function render() {
    hero();
    const r = route();
    if (!mine()) { if (sheet.open && sheet.dataset.owner !== 'ledger') sheet.close(); return; }
    if(['overview','flow'].includes(r.page)){
      if(sheet.open)sheet.close();
      if(!token())return signedOut();
      if(!book)return put(gate('正在读取组织账本…',''));
      const panel=node('section',{id:'panel'});
      put(panel);window.catalogLegacy.workspace(panel,r.page);return;
    }
    if(browsing()&&(['usage','publish'].includes(r.page)||['subscriptions','orders'].includes(r.section))){
      if(sheet.open)sheet.close();
      return put(gate('此操作使用付款组织', '请切回 '+orgName(book.context.activeTenantRef)+' 查看或操作。'));
    }
    if (r.page === 'api') { if (sheet.open) sheet.close(); return renderApi(); }
    if (r.page === 'usage' || r.page === 'publish') {
      if (!token()) { if (sheet.open) sheet.close(); return signedOut(r.page); }
      return window.catalogPages?.[r.page]?.render(r);
    }
    if (r.section === 'subscriptions') { if (sheet.open) sheet.close(); return renderSubscriptions(); }
    if (r.section === 'orders') { renderOrders(); if (r.order) openOrder(r.order); else if (sheet.open) sheet.close(); return; }
    renderServices();
    if (r.ref && services) openDetail(r.ref); else if (sheet.open) sheet.close();
  }

  // Why the last sign-in gave no session; shown on the sign-in card until one succeeds.
  let signInError = '';
  const signInFailed = (message) => { signInError = message; if (mine() && !token()) render(); };
  const signIn = () => { signInError = ''; return startLogin().catch(() => signInFailed('无法打开 User Hub 登录，请重试。')); };
  // What each page holds, for people who have not signed in yet.
  const TOUR = [
    ['service', '服务目录', '组织登记的服务、交付端点、接口操作和价格。'],
    ['ledger', '开通与账本', '先看报价再开通；订阅、订单和扣款逐笔可查。'],
    ['compute', '用量与配额', '按当前组织查看计量记录，设置配额。'],
    ['network', '发布管理', '登记服务、定价、声明接口，然后上架。'],
  ];

  function signedOut(page = 'services') {
    const what = { services: ['登录后查看组织服务', '服务目录只显示你的组织有权看到的服务。'], usage: ['登录后查看用量与配额', '用量和配额按你在 User Hub 选择的当前组织显示。'],
      publish: ['登录后管理发布', '签发组织的 admin 和获得项目授权的成员可以登记、定价和发布服务。'] }[page];
    const problem = signInError || (window.catalogSession?.silentFailed() ? '自动登录没有成功。可能是认证服务暂时没有正常响应，请手动登录。' : '');
    put(node('div', { class: 'welcome-grid' }, node('section', { class: 'card gate' },
      node('h2', { text: what[0] }),
      problem ? node('p', { class: 'open-msg warn', role: 'alert', text: problem }) : null,
      node('p', { text: what[1] + '登录通过 User Hub 完成，Catalog 不保存你的密码。' }),
      node('div', { class: 'row' },
        node('button', { class: 'primary', type: 'button', on: { click: signIn } }, '通过 User Hub 登录 ↗'),
        node('a', { class: 'ghost', href: '#api' }, '先看调用接口')),
      node('p', { class: 'muted', text: '已在 auth.re8ch.com 登录？点右上角 User Hub 按钮，会话会自动带回这里。' }),
      node('p', { class: 'muted' }, '没有 RE8CH 账号？', node('a', { class: 'ui-link', href: 'https://bifurc.org/app/?lang=zh' }, '用自己的身份服务登录 ↗'), '，可在 bifurc.org 查看自己的应用和用量。')),
      node('section', { class: 'tour', 'aria-label': '登录后可以做什么' },
        TOUR.map(([icon, title, text]) => node('div', { class: 'tour-item' }, tourIcon(icon), node('div', {}, node('h3', { text: title }), node('p', { text })))),
        node('p', { class: 'muted' }, '给程序和 Agent：', node('a', { class: 'ui-link', href: '/openapi.json' }, 'OpenAPI'), ' · ', node('a', { class: 'ui-link', href: '/llms.txt' }, 'llms.txt')))));
  }
  const gate = (title, text, retry) => node('section', { class: 'card gate' }, node('h2', { text: title }), node('p', { text }),
    retry ? node('div', { class: 'row' }, node('button', { type: 'button', on: { click: retry } }, '重试')) : null);

  const collate = (x, y) => String(x).localeCompare(String(y), 'zh-CN', { numeric: true });
  const COLUMNS = [
    { key: 'name', label: '服务', by: (s) => s.name || s.service_ref },
    { key: 'owner', label: '签发组织', by: (s) => orgName(s.owner_tenant_ref) },
    { key: 'endpoint', label: '接口', by: (s) => endpointKind(s.endpoint_ref) + ' ' + (s.interfaces?.length || 0) },
    { key: 'pricing', label: '计价', by: (s) => modes[s.pricing_mode] || s.pricing_mode || '' },
    { key: 'status', label: '状态', by: (s) => status(s)[1] },
  ];
  // Redraw from the first page and give focus back to the control that was used.
  function apply(change) {
    const keep = document.activeElement?.dataset?.keep;
    Object.assign(filter, change, { page: 0 });
    renderServices();
    if (keep) [...document.querySelectorAll('[data-keep]')].find((e) => e.dataset.keep === keep)?.focus({ preventScroll: true });
  }

  function renderServices() {
    if (!token()) return signedOut();
    if (failure) return put(gate('暂时读不到', failure, load));
    if (!services) return put(node('div', { class: 'card empty', text: '正在读取服务目录…' }));
    const base = visible(), is = (key, value) => filter[key] === 'all' || filter[key] === value;
    const statusOf = (s) => status(s)[1];
    const rows = base.filter((s) => is('kind', s.service_kind) && is('status', statusOf(s)));
    const order = COLUMNS.find((c) => c.key === filter.sort) || COLUMNS[0], sign = filter.desc ? -1 : 1;
    rows.sort((x, y) => sign * collate(order.by(x), order.by(y)) || collate(x.service_ref, y.service_ref));
    const pagesCount = Math.max(1, Math.ceil(rows.length / PAGE));
    filter.page = Math.min(filter.page, pagesCount - 1);
    const shown = rows.slice(filter.page * PAGE, filter.page * PAGE + PAGE);
    const owned = new Set((browsing()?[]:subs || []).filter((x) => x.status === 'active').map((x) => x.serviceRef));
    const table = node('table', { class: 'directory' },
      node('thead', {}, node('tr', {}, COLUMNS.map((c) => {
        const on = c.key === order.key;
        return node('th', { scope: 'col', 'aria-sort': on ? (filter.desc ? 'descending' : 'ascending') : 'none' },
          node('button', { type: 'button', class: 'sort' + (on ? ' on' : ''), 'data-keep': 'sort-' + c.key, on: { click: () => apply({ sort: c.key, desc: on && !filter.desc }) } },
            c.label, node('span', { 'aria-hidden': 'true', text: on ? (filter.desc ? '↓' : '↑') : '↕' })));
      }))),
      node('tbody', {}, shown.map((s) => {
        const [tone, label] = status(s), comps = s.price?.components || [], kind = endpointKind(s.endpoint_ref);
        const open = () => { location.hash = 'services/' + encodeURIComponent(s.service_ref); };
        return node('tr', { tabindex: '0', on: { click: open, keydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } } },
          node('td', { 'data-label': '服务' }, node('div', { class: 'svc' }, glyph(s.service_ref), node('div', {}, node('b', { text: s.name || s.service_ref }), node('code', { text: s.service_ref })))),
          node('td', { 'data-label': '签发组织' }, orgName(s.owner_tenant_ref), node('small', { text: kinds[s.service_kind] || s.service_kind })),
          node('td', { 'data-label': '接口' }, node('span', { class: 'chip ' + kind, text: kind === 'https' ? 'HTTPS 端点' : kind === 'finops' ? '平台计量' : '端点' }),
            node('small', { text: [s.interfaces?.length ? s.interfaces.length + ' 个接口操作' : '', comps.length ? comps.length + ' 个计量接口' : '无计量接口'].filter(Boolean).join(' · ') })),
          node('td', { 'data-label': '计价' }, modes[s.pricing_mode] || s.pricing_mode, node('small', { text: s.price ? 'v' + s.price.version : '未发布价格' })),
          node('td', { 'data-label': '状态' }, node('span', { class: 'pill ' + tone, text: label }),
            owned.has(s.service_ref) ? node('small', { text: '已订阅' }) : s.can_manage ? node('small', { text: '你可管理' }) : null));
      })));
    const pager = node('div', { class: 'pager' },
      node('span', { text: rows.length ? `第 ${filter.page + 1} / ${pagesCount} 页 · 共 ${rows.length} 个` : '' }),
      node('button', { type: 'button', disabled: filter.page === 0, on: { click: () => { filter.page--; renderServices(); } } }, '上一页'),
      node('button', { type: 'button', disabled: filter.page >= pagesCount - 1, on: { click: () => { filter.page++; renderServices(); } } }, '下一页'));
    // Each group counts what choosing it would show, given the other groups.
    const group = (key, label, choices) => choices.length < 2 ? null : node('div', { class: 'facet', role: 'group', 'aria-label': label }, node('span', { text: label }),
      choices.map(([value, text, count]) => node('button', { type: 'button', 'aria-pressed': String(filter[key] === value), 'data-keep': key + '-' + value,
        on: { click: () => apply({ [key]: value }) } }, text, node('i', { text: String(count) }))));
    const counted = (key, valueOf, others, name) => {
      const pool = base.filter(others), values = [...new Set(services.map(valueOf))];
      return values.length < 2 && filter[key] === 'all' ? [] : [['all', '全部', pool.length], ...values.map((v) => [v, name(v), pool.filter((s) => valueOf(s) === v).length])];
    };
    const own = selected(), inScope = (owner) => visible(owner).filter((s) => is('kind', s.service_kind) && is('status', statusOf(s))).length;
    const facets = [
      group('owner', '范围', own ? [['all', '全部可见', inScope('all')], [own, '本组织', inScope(own)]] : []),
      group('kind', '类型', counted('kind', (s) => s.service_kind, (s) => is('status', statusOf(s)), (k) => kinds[k] || k)),
      group('status', '状态', counted('status', statusOf, (s) => is('kind', s.service_kind), (v) => v)),
    ].filter(Boolean);
    const sortPick = node('label', { class: 'org-pick sort-pick' }, node('span', { text: '排序' }),
      node('select', { 'data-keep': 'sort-pick', on: { change: (e) => apply({ sort: e.target.value, desc: false }) } },
        COLUMNS.map((c) => { const o = node('option', { value: c.key, text: c.label }); o.selected = c.key === order.key; return o; })));
    put(
      node('div', { class: 'toolbar directory-tools' }, node('div', { class: 'facets' }, facets), sortPick, node('button', { type: 'button', on: { click: load } }, '↻ 刷新')),
      rows.length ? node('div', { class: 'card table-card' }, table) : node('div', { class: 'card empty', text: services.length ? (filter.owner !== 'all' && !filter.query && filter.kind === 'all' && filter.status === 'all' ? '当前组织没有可见的自有服务。点击上方「全部可见」查看其他组织的服务。' : '没有符合条件的服务。') : '你的组织目前看不到任何已登记的服务。' }),
      rows.length > PAGE ? pager : null,
      node('p', { class: 'note', text: '服务由签发组织在 Catalog 登记；价格以人民币发布、以 Credits 结算。点一行查看端点、计量接口，并在详情里开通。' }));
  }

  function renderSubscriptions() {
    if (!token()) return signedOut();
    if (subs == null) return put(listFailure ? gate('暂时读不到订阅', listFailure, loadLists) : node('div', { class: 'card empty', text: '正在读取订阅…' }));
    const active = book?.context ? orgName(book.context.activeTenantRef) : '当前组织';
    put(
      node('div', { class: 'toolbar' }, node('span', { class: 'muted', text: `${active} 的订阅与权益。此处仅显示付款组织的订阅。` }), node('span', { class: 'grow' }), node('button', { type: 'button', on: { click: loadLists } }, '↻ 刷新')),
      subs.length ? node('div', { class: 'card table-card' }, node('table', { class: 'directory' },
        node('thead', {}, node('tr', {}, ['服务', '状态', '开始', '结束', '权益'].map((h) => node('th', { scope: 'col', text: h })))),
        node('tbody', {}, subs.map((x) => {
          const open = () => { location.hash = 'services/' + encodeURIComponent(x.serviceRef); };
          const ents = Array.isArray(x.entitlements) ? x.entitlements : [];
          return node('tr', { tabindex: '0', on: { click: open, keydown: (e) => { if (e.key === 'Enter') open(); } } },
            node('td', { 'data-label': '服务' }, node('b', { text: serviceName(x.serviceRef) }), node('code', { text: x.serviceRef })),
            node('td', { 'data-label': '状态' }, node('span', { class: 'pill ' + (x.status === 'active' ? 'ok' : 'muted'), text: subStates[x.status] || x.status })),
            node('td', { 'data-label': '开始', text: when(x.startsAt) }),
            node('td', { 'data-label': '结束', text: x.endsAt ? when(x.endsAt) : '长期' }),
            node('td', { 'data-label': '权益' }, ents.length ? ents.map((e) => node('small', { text: `${e.service_ref || x.serviceRef} · ${subStates[e.status] || e.status}` })) : node('small', { text: '—' })));
        })))) : node('div', { class: 'card empty', text: '当前组织还没有订阅。在服务目录里打开一个服务，点「开通」即可。' }),
      node('p', { class: 'note', text: '订阅由「开通」或按量服务的首次结算建立；权益决定组织能否调用服务。按量扣费明细见「用量与配额」。' }));
  }

  // Orders are the person's own, across organizations; the shape is the order service's.
  const orderId = (o) => o.id || o.order_id || o.orderId || '';
  const orderAmount = (o) => o.amount_minor ?? o.amountMinor ?? o.total_minor ?? o.totalMinor;
  const orderWhen = (o) => o.created_at || o.createdAt || o.paid_at || o.paidAt;
  function renderOrders() {
    if (!token()) return signedOut();
    if (orders == null) return put(listFailure ? gate('暂时读不到订单', listFailure, loadLists) : node('div', { class: 'card empty', text: '正在读取订单…' }));
    put(
      node('div', { class: 'toolbar' }, node('span', { class: 'muted', text: '你本人的最近 50 笔订单（充值、购买）。' }), node('span', { class: 'grow' }), node('button', { type: 'button', on: { click: loadLists } }, '↻ 刷新')),
      orders.length ? node('div', { class: 'card table-card' }, node('table', { class: 'directory' },
        node('thead', {}, node('tr', {}, ['订单', '内容', '金额', '状态', '时间'].map((h) => node('th', { scope: 'col', text: h })))),
        node('tbody', {}, orders.map((o) => {
          const id = orderId(o), open = () => { if (id) location.hash = 'orders/' + encodeURIComponent(id); };
          const amount = orderAmount(o);
          return node('tr', { tabindex: '0', on: { click: open, keydown: (e) => { if (e.key === 'Enter') open(); } } },
            node('td', { 'data-label': '订单' }, node('code', { text: id || '—' })),
            node('td', { 'data-label': '内容' }, node('b', { text: o.title || o.product_name || o.productName || o.service_ref || o.serviceRef || o.kind || '订单' })),
            node('td', { 'data-label': '金额', text: amount != null ? yuan(amount) : '—' }),
            node('td', { 'data-label': '状态' }, node('span', { class: 'pill ' + (/paid|settled|complete|succe/.test(o.status || '') ? 'ok' : 'muted'), text: o.status || '—' })),
            node('td', { 'data-label': '时间', text: when(orderWhen(o)) }));
        })))) : node('div', { class: 'card empty', text: '还没有订单。' }),
      node('div', { class: 'row links' }, node('a', { class: 'ghost', href: HUB + '#billing', target: 're8ch-user-hub', rel: 'opener' }, '在 User Hub 充值与开票 ↗')));
  }
  async function openOrder(id) {
    sheet.replaceChildren(node('header', {}, node('div', {}, node('h2', { id: 'sheet-title', text: '订单' }), node('code', { text: id })), closeButton()), node('p', { class: 'muted', text: '正在读取订单…' }));
    if (!sheet.open) sheet.showModal();
    try {
      const o = await ledgerRpc('catalog_order', { p_order_id: id });
      if (route().order !== id) return;
      if (!o) return sheet.replaceChildren(sheet.firstChild, node('p', { text: '找不到这笔订单，或它不属于你。' }));
      sheet.replaceChildren(sheet.firstChild, facts(o));
    } catch (error) { if (route().order === id) sheet.replaceChildren(sheet.firstChild, node('p', { text: explain(error) })); }
  }
  // Key/value view of a record whose fields the page does not interpret.
  const facts = (obj) => node('dl', { class: 'facts' }, Object.entries(obj).flatMap(([k, v]) => [node('dt', { text: k }),
    node('dd', {}, v && typeof v === 'object' ? node('pre', { text: JSON.stringify(v, null, 2) }) : /(_at|At)$/.test(k) && v ? when(v) : String(v ?? '—'))]));

  function openDetail(ref) {
    const s = services.find((x) => x.service_ref === ref);
    if (!s) {
      sheet.replaceChildren(node('header', {}, node('h2', { id: 'sheet-title', text: '找不到这个服务' }), closeButton()),
        node('p', { text: '服务编号 ' + ref + ' 不在你可见的目录里。它可能已下架，或你当前的组织没有权限。' }));
    } else if (sheet.dataset.ref !== ref || !sheet.open) sheet.replaceChildren(...detail(s).flat(Infinity).filter(Boolean));
    sheet.dataset.ref = ref;
    delete sheet.dataset.owner;
    if (!sheet.open) { sheet.showModal(); sheet.scrollTop = 0; }
  }
  const closeButton = () => node('button', { type: 'button', class: 'close', 'aria-label': '关闭', on: { click: () => sheet.close() } }, '✕');
  sheet.addEventListener('close', () => {
    delete sheet.dataset.ref;
    const r = route();
    if (r.ref) history.replaceState(null, '', '#services');
    else if (r.order) history.replaceState(null, '', '#orders');
    else window.catalogPages?.[r.page]?.closed?.(r);
    hero();
  });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

  function detail(s) {
    const [tone, label] = status(s), kind = endpointKind(s.endpoint_ref), comps = s.price?.components || [], ops = Array.isArray(s.interfaces) ? s.interfaces : [];
    const copy = node('button', { type: 'button', class: 'sm', on: { click: () => navigator.clipboard?.writeText(s.service_ref).then(() => { copy.textContent = '已复制'; }) } }, '复制编号');
    const info = [['签发组织', orgName(s.owner_tenant_ref)], ['类型', kinds[s.service_kind] || s.service_kind], ['计价模式', modes[s.pricing_mode] || s.pricing_mode],
      ['生命周期', lifecycles[s.lifecycle] || s.lifecycle], ['可购买', s.purchasable ? '是' : '否（需已发布且健康）']];
    const statements = (book?.services || []).filter((x) => x.ref === s.service_ref);
    return [
      node('header', {}, node('div', { class: 'svc' }, glyph(s.service_ref), node('div', {}, node('h2', { id: 'sheet-title', text: s.name || s.service_ref }), node('code', { text: s.service_ref }))), closeButton()),
      node('div', { class: 'row' }, node('span', { class: 'pill ' + tone, text: label }), s.can_manage ? node('a', { class: 'pill', href: '#publish/service/' + encodeURIComponent(s.service_ref) }, '你可管理 · 编辑') : null, copy),
      node('p', { class: s.description ? '' : 'muted', text: s.description || '签发组织尚未填写说明。' }),
      node('dl', { class: 'facts' }, info.map(([k, v]) => [node('dt', { text: k }), node('dd', { text: v })])),
      node('h3', { text: '开通' }),
      openPanel(s),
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
      node('div', { class: 'row links' },
        node('a', { class: 'ghost', href: HUB + '#billing', target: 're8ch-user-hub', rel: 'opener' }, '在 User Hub 查看余额与账单 ↗'),
        s.can_manage ? node('a', { class: 'ghost', href: '#ledger/org/reports/service' }, '查看经营报表') : null,
        node('a', { class: 'ghost', href: '#api' }, '全部调用接口')),
    ];
  }

  // ---- opening a service: catalog_reserve freezes the price and reserves Credits, catalog_confirm
  // settles and grants the organization's entitlement. The intent (wallet, idempotency key, expiry,
  // scope) is kept in this tab before the first call, so a retry after a lost reply repeats the
  // same request and the database returns the same quote instead of reserving twice.
  const intentKey = (ref) => 're8ch.catalog.open.' + encodeURIComponent(book?.context?.activeTenantRef || '') + '.' + encodeURIComponent(ref);
  const readIntent = (ref) => { try { const i = JSON.parse(sessionStorage.getItem(intentKey(ref)) || 'null'); return i && new Date(i.expires) > new Date() ? i : null; } catch { return null; } };
  const saveIntent = (ref, i) => i ? sessionStorage.setItem(intentKey(ref), JSON.stringify(i)) : sessionStorage.removeItem(intentKey(ref));
  const sha256 = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

  function openPanel(s) {
    const box = node('div', { class: 'open-panel card' });
    const draw = (message = '', tone = '') => box.replaceChildren(...openSteps(s, draw, message, tone).flat(Infinity).filter(Boolean));
    draw();
    return box;
  }
  function openSteps(s, draw, message, tone) {
    const say = message ? node('p', { class: 'open-msg ' + tone, role: 'status', text: message }) : null;
    const ctx = book?.context;
    if (!s.purchasable) return [node('p', { class: 'muted', text: '暂不可开通：服务需要已发布且签发组织的健康检查通过。' })];
    if (!ctx) return [node('p', { class: 'muted', text: '正在读取当前组织与钱包…' })];
    if(browsing())return [node('p',{text:'浏览模式 · 如需付款，请切回 '+orgName(ctx.activeTenantRef)})];
    const metered = s.price?.fixed_amount_minor == null;
    const role = activeRole();
    if (!['owner', 'admin', 'billing'].includes(role)) return [node('p', { text: `开通由组织付款，需要当前组织（${orgName(ctx.activeTenantRef)}）的 owner、admin 或 billing 角色；你的角色是 ${role || '未知'}。` }),
      node('a', { class: 'ghost', href: HUB + '#organizations', target: 're8ch-user-hub', rel: 'opener' }, '在 User Hub 切换组织 ↗')];
    const wallets = (book.wallets || []).filter((w) => w.ownerKind === 'organization' && w.ownerRef === ctx.activeTenantRef && w.unit === 'CREDITS');
    if (!wallets.length) return [node('p', { text: `${orgName(ctx.activeTenantRef)} 还没有 CREDITS 钱包。先在 User Hub 为组织充值，钱包会随之开通。` }),
      node('a', { class: 'ghost', href: HUB + '#billing', target: 're8ch-user-hub', rel: 'opener' }, '去 User Hub 充值 ↗')];
    const intent = readIntent(s.service_ref);
    const done = (subs || []).find((x) => x.serviceRef === s.service_ref && x.status === 'active');
    const wallet = wallets.find((w) => w.id === intent?.wallet) || wallets[0];
    const scale = wallet.scale ?? 0;

    if (intent?.result) {
      return [say, node('p', { class: 'open-msg ok', text: '已开通：组织权益已签发。' }),
        intent.result.id ? node('dl', { class: 'facts' }, node('dt', { text: '报价' }), node('dd', {}, node('code', { text: intent.result.id })),
          node('dt', { text: '状态' }), node('dd', { text: intent.result.status || 'settled' })) : null,
        node('div', { class: 'row' }, node('a', { class: 'ghost', href: '#subscriptions' }, '查看我的订阅'),
          node('button', { type: 'button', on: { click: () => { saveIntent(s.service_ref, null); draw(); } } }, '完成'))];
    }
    const picker = node('select', { 'aria-label': '付款钱包', disabled: intent ? true : null },
      wallets.map((w) => { const o = node('option', { value: w.id, text: `${orgName(w.ownerRef)} · 可用 ${atoms(w.atoms, w.scale ?? 0)} ${w.unit}` }); o.selected = w.id === wallet.id; return o; }));
    const price = metered ? '按量计费：开通建立订阅，之后按计量接口每小时以 Credits 结算。' : `固定价 ${yuan(s.price.fixed_amount_minor)}（价格版本 v${s.price.version}），含依赖一起冻结，按当期汇率折算 Credits。`;

    if (!intent?.quote) {
      const reserve = node('button', { type: 'button', class: 'primary', on: { click: async () => {
        reserve.disabled = true;
        let i = readIntent(s.service_ref);
        if (!i) {
          const key = 'catalog-open-' + crypto.randomUUID();
          i = { wallet: picker.value, key, expires: new Date(Date.now() + 50 * 60000).toISOString(),
            scope: await sha256(JSON.stringify({ service: s.service_ref, tenant: ctx.activeTenantRef, wallet: picker.value, key })) };
          saveIntent(s.service_ref, i);
        }
        try {
          const q = await ledgerRpc('catalog_reserve', { p_account: i.wallet, p_service_ref: s.service_ref, p_scope_hash: i.scope, p_expires: i.expires, p_idempotency_key: i.key });
          if (!q?.id) throw Object.assign(Error('报价格式无法识别'), { status: 502 });
          saveIntent(s.service_ref, { ...i, quote: q });
          draw('价格已冻结，Credits 已预留。确认后结算并开通。', 'ok');
        } catch (error) {
          const lost = !error.status || error.status >= 500;
          if (!lost) saveIntent(s.service_ref, null);
          draw(explain(error) + (lost ? ' 再点一次会用同一个幂等键，不会重复预留。' : ''), 'warn');
        }
      } } }, intent ? '重试预留' : (metered ? '开通（建立订阅）' : '预留 Credits 并冻结价格'));
      return [say, node('p', { text: price }),
        node('label', { class: 'org-pick' }, node('span', { text: '付款钱包' }), picker),
        done ? node('p', { class: 'note', text: '当前组织已订阅这个服务；再次开通会建立一份新的订阅。' }) : null,
        node('div', { class: 'row' }, reserve, intent ? node('button', { type: 'button', on: { click: () => { saveIntent(s.service_ref, null); draw(); } } }, '放弃') : null),
        node('p', { class: 'note', text: '第一步只冻结价格并把 Credits 转入预留，不扣款；报价 50 分钟内有效。' })];
    }

    const q = intent.quote;
    const confirm = node('button', { type: 'button', class: 'primary', on: { click: async () => {
      if(browsing()||book?.context.activeTenantRef!==ctx.activeTenantRef||intent.wallet!==wallet.id)return draw('付款组织或钱包已变化，请重新报价。','warn');
      confirm.disabled = true;
      try {
        const r = await ledgerRpc('catalog_confirm', { p_quote: q.id });
        saveIntent(s.service_ref, { ...intent, result: r || { id: q.id } });
        draw('', '');
        loadLists();
      } catch (error) {
        const lost = !error.status || error.status >= 500;
        draw(explain(error) + (lost ? ' 确认是幂等的：同一份报价重复确认不会重复扣款。' : ''), 'warn');
      }
    } } }, '确认由 '+orgName(ctx.activeTenantRef)+' 付款并开通');
    const items = Array.isArray(q.items) ? q.items : [];
    return [say,
      node('dl', { class: 'facts' },
        node('dt', { text: '报价' }), node('dd', {}, node('code', { text: q.id })),
        q.amount_minor != null ? [node('dt', { text: '冻结价格' }), node('dd', { text: yuan(q.amount_minor) })] : null,
        q.credits_amount != null ? [node('dt', { text: '预留 Credits' }), node('dd', { text: atoms(q.credits_amount, scale) + ' CREDITS' })] : null,
        node('dt', { text: '有效至' }), node('dd', { text: when(q.expires_at || intent.expires) }),
        node('dt', { text: '幂等键' }), node('dd', {}, node('code', { text: intent.key }))),
      items.length > 1 ? node('div', { class: 'card table-card' }, node('table', {},
        node('thead', {}, node('tr', {}, ['包含', '关系', '价格'].map((h) => node('th', { text: h })))),
        node('tbody', {}, items.map((it) => node('tr', {}, node('td', {}, node('code', { text: it.service_ref })), node('td', { text: it.relationship }), node('td', { text: yuan(it.amount_minor ?? it.fixed_amount_minor) }))))) ) : null,
      node('div', { class: 'row' }, confirm, node('button', { type: 'button', on: { click: () => { saveIntent(s.service_ref, null); draw('已放弃这份报价。预留的 Credits 在报价失效后由平台释放回钱包，可在经营报表核对。'); } } }, '放弃')),
      node('p', { class: 'note', text: '确认后从预留中扣除 Credits，签发组织获得收入，当前组织获得这个服务的权益。' })];
  }

  // ---- call reference, generated from the operation registry ----
  function renderApi() {
    const ops = window.catalogOperations || [];
    const groups = [...new Set(ops.map((o) => o.group))];
    put(
      node('section', { class: 'card' },
        node('h2', { text: '两个入口' }),
        node('pre', { text: `数据库接口  POST ${RPC}/<接口名>\n管理接口    ${DATA_RW}/<路径>（读取用 ${DATA_RO}）` }),
        node('p', { class: 'note', text: '请求体都是 JSON，Authorization 使用 User Hub 签发的 Bearer 会话。当前组织和角色在服务端核实，浏览器传来的组织头不会被采信。下表由页面使用的操作登记表生成，「页面入口」列直接打开对应操作。' })),
      groups.map((g) => [node('h3', { class: 'api-group', text: g }),
        node('div', { class: 'card table-card' }, node('table', { class: 'directory api' },
          node('thead', {}, node('tr', {}, ['接口', '说明', '参数', '权限', '影响', '页面入口'].map((h) => node('th', { scope: 'col', text: h })))),
          node('tbody', {}, ops.filter((o) => o.group === g).map((o) => node('tr', {},
            node('td', { 'data-label': '接口' }, node('span', { class: 'method ' + o.method.toLowerCase(), text: o.method }), node('code', { text: o.via === 'rpc' ? '/rpc/' + o.name : o.path })),
            node('td', { 'data-label': '说明', text: o.what }),
            node('td', { 'data-label': '参数' }, node('code', { text: o.args || '无' })),
            node('td', { 'data-label': '权限', text: o.role || '已登录' }),
            node('td', { 'data-label': '影响' }, node('span', { class: 'pill ' + (o.effect === '只读' ? 'ok' : 'warn'), text: o.effect })),
            node('td', { 'data-label': '页面入口' }, o.ui ? node('a', { href: o.ui, class: 'ui-link' }, o.uiLabel || '打开') : node('small', { text: o.note || '由服务端调用' })))))))]),
      node('div', { class: 'row links' },
        node('a', { class: 'ghost', href: 'https://bzops.net/api/', target: '_blank', rel: 'noopener' }, '完整接口参考 ↗'),
        node('a', { class: 'ghost', href: 'https://github.com/biziops/identity-gitops/blob/main/openapi/native-catalog.yaml', target: '_blank', rel: 'noopener' }, 'OpenAPI 契约 ↗')));
  }

  // Shared with console.js, which renders #usage and #publish inside the same shell.
  window.catalogKit = {
    node, put, yuan, atoms, when, orgName, explain, facts, gate, closeButton, sheet, activeRole, serviceName, status, lifecycles, modes, kinds,
    route, render, hero, glyph, services: () => services, book: () => book, reload: load,
  };

  // ---- wiring ----
  search.addEventListener('input', () => { filter.query = search.value; filter.page = 0; if (route().section === 'directory' && !route().ref) renderServices(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || search.hidden || sheet.open) return;
    const t = e.target; if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault(); search.focus(); search.select();
  });
  window.addEventListener('catalog-scope',()=>{
    filter.owner=directoryOwner();filter.query='';filter.kind='all';filter.status='all';filter.page=0;
    if(route().ref||route().order)location.hash='services';
    else render();
  });

  window.addEventListener('hashchange', render);
  // books.js re-reads the book every 30 s; redraw the list only the first time so typing is not interrupted.
  window.addEventListener('catalog-book', (e) => {
    const first = !book, org = book?.context?.activeTenantRef; book = e.detail;
    if(first||org!==book?.context?.activeTenantRef)filter.owner=directoryOwner();
    if (first || org !== book?.context?.activeTenantRef || ['overview','flow'].includes(route().page)) { if (!first && org!==book?.context?.activeTenantRef) loadLists(); render(); } else hero();
  });
  window.addEventListener('catalog-sign-in-failed', () => { if (mine() && !token()) render(); });
  window.addEventListener('catalog-session-change', () => { if (token()) signInError = ''; book = null; services = subs = orders = null; load(); });
  window.addEventListener('re8ch-theme-change', () => hero());
  // books.js finishes any OAuth return first; wait for it before the first read.
  // User Hub links here with ?signin=hub: the person is signed in there and has consented, so
  // sign in straight away instead of showing a sign-in prompt. The flag is dropped from the address first.
  const fromHub = new URLSearchParams(location.search).get('signin') === 'hub';
  if (fromHub) history.replaceState(null, '', location.pathname + location.hash);
  const start = () => (window.catalogReady || Promise.resolve())
    .then(() => (fromHub && !token() ? signIn() : load()), (error) => { signInError = error?.message || '登录没有完成，请重试。'; return load(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  hero();
})();
