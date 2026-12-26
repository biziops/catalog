// Catalog book area (biziops/catalog#75): account tree, register, transaction detail, period
// reports and search, laid out after GnuCash Web. Routes owned here:
//   #ledger/<scope>/accounts                 account tree for the period
//   #ledger/<scope>/register/<account id>    one account's register
//   #ledger/<scope>/reports/<kind>           income, balance, cash, trial, ledger
//   #ledger/<scope>/search                   search one account's register by text and kind
// <scope> is me (personal), org (the active organization chosen in User Hub) or ops (the
// platform book, re8ch operators only). Query keys after "?": p (period preset), from, to
// (inclusive dates, Asia/Shanghai), q, kind, pivot, tx (open transaction).
//
// Data: the book read contract, biziops/identity-gitops contracts/book-read.md (book_accounts,
// book_register, book_transaction, book_report). Reports are aggregated in the database; this
// file never sums postings. Until the contract is deployed (PostgREST answers 404) the area
// falls back to billing_wallets (balances) and my_journal (personal register), and says so.
// The old #book and #statements addresses redirect here.
(() => {
  if (!document.body.classList.contains('books')) return;
  const $id = (id) => document.getElementById(id);
  const screen = $id('screen'), sheet = $id('sheet'), views = $id('hero-views');

  // ---- legacy addresses ----
  const legacy = { '#book': '#ledger/me/register', '#statements': '#ledger/org/reports/service' };
  const redirect = () => { if (legacy[location.hash]) history.replaceState(null, '', location.pathname + location.search + legacy[location.hash]); };
  redirect();

  const SCOPES = { me: ['personal', '个人'], org: ['organization', '当前组织'], ops: ['distributor', '平台账'] };
  const VIEWS = [['accounts', '科目'], ['register', '登记簿'], ['reports', '报表'], ['search', '搜索']];
  const REPORTS = [['income', '损益表'], ['balance', '资产负债表'], ['cash', '现金流量表'], ['trial', '试算平衡表'], ['ledger', '总账'], ['service', '按服务']];
  const TYPES = { ASSET: '资产', LIABILITY: '负债', EQUITY: '权益', INCOME: '收入', EXPENSE: '费用' };
  const KINDS = { purchase: '购入', reserve: '额度预留', release: '解除预留', settle: '结算', refund: '退款', usage: '用量', adjustment: '余额调整', exchange: '兑换', posting: '记账' };
  const RECONCILE = { n: ['未核对', 'muted'], c: ['已核对', ''], y: ['已对账', 'ok'] };
  const PRESETS = [['month', '本月'], ['prev-month', '上月'], ['quarter', '本季度'], ['year', '本年'], ['today', '今天'], ['custom', '自定义']];
  const TZ = 8 * 3600e3; // Asia/Shanghai, no daylight saving

  let book = null;              // billing_wallets: context, wallets, periods, services
  const missing = new Set();    // contract RPCs PostgREST does not know yet
  const cache = new Map();      // request key -> promise (cleared on refresh and session change)
  const collapsed = new Set();  // account ids folded in the tree
  let generation = 0;

  // ---- small helpers ----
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
  const fillSheet = (...kids) => sheet.replaceChildren(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  const put = (...kids) => screen.replaceChildren(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  const atoms = (v, scale = 0) => {
    if (v == null || v === '') return '—';
    const n = BigInt(String(v)), digits = (n < 0n ? -n : n).toString().padStart(scale + 1, '0');
    return (n < 0n ? '−' : '') + BigInt(scale ? digits.slice(0, -scale) : digits).toLocaleString('en-US') + (scale ? '.' + digits.slice(-scale) : '');
  };
  const nonzero = (v) => v != null && v !== '' && BigInt(String(v)) !== 0n;
  const day = (t) => new Date(new Date(t).getTime() + TZ).toISOString().slice(0, 10);
  const stamp = (t) => new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const empty = (text) => node('div', { class: 'card empty', text });
  const note = (text) => node('p', { class: 'note', text });

  // ---- route ----
  function route() {
    const [path, qs = ''] = location.hash.slice(1).split('?');
    const parts = path.split('/').map((x) => { try { return decodeURIComponent(x); } catch { return ''; } });
    if (parts[0] !== 'ledger') return null;
    const q = new URLSearchParams(qs);
    const scope = SCOPES[parts[1]] ? parts[1] : defaultScope();
    const view = VIEWS.some(([k]) => k === parts[2]) ? parts[2] : 'accounts';
    return { scope, view, arg: parts[3] || '', q };
  }
  function href(r, changes = {}) {
    const next = { ...r, ...changes };
    const q = new URLSearchParams(changes.q || r.q);
    for (const [k, v] of Object.entries(changes.params || {})) { if (v == null || v === '') q.delete(k); else q.set(k, v); }
    const path = ['ledger', next.scope, next.view, next.arg].filter(Boolean).map((x) => encodeURIComponent(x).replace(/%3A/gi, ':')).join('/');
    const qs = q.toString();
    return '#' + path + (qs ? '?' + qs : '');
  }
  const go = (r, changes, replace) => {
    const target = href(r, changes);
    if (replace) { history.replaceState(null, '', target); render(); } else location.hash = target;
  };
  function defaultScope() {
    const ctx = book?.context;
    return ctx?.activeTenantRef && ctx.memberships?.some((m) => m.tenantRef === ctx.activeTenantRef && m.status === 'active') ? 'org' : 'me';
  }
  const operator = () => {
    const ctx = book?.context;
    return ctx?.activeTenantRef === 're8ch' && ctx.memberships?.some((m) => m.tenantRef === 're8ch' && m.status === 'active' && ['owner', 'admin'].includes(m.role));
  };
  const orgName = () => {
    const ctx = book?.context;
    return ctx?.memberships?.find((m) => m.tenantRef === ctx.activeTenantRef)?.displayName || ctx?.activeTenantRef || '';
  };

  // ---- period (presets in Asia/Shanghai, sent as explicit UTC bounds; end exclusive) ----
  function period(q) {
    const preset = PRESETS.some(([k]) => k === q.get('p')) ? q.get('p') : 'month';
    const now = new Date(Date.now() + TZ), y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate();
    const at = (yy, mm, dd = 1) => new Date(Date.UTC(yy, mm, dd) - TZ);
    let start, end;
    if (preset === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(q.get('from') || '') && /^\d{4}-\d{2}-\d{2}$/.test(q.get('to') || '')) {
      const [a, b] = [q.get('from'), q.get('to')].sort();
      start = new Date(Date.parse(a + 'T00:00:00Z') - TZ); end = new Date(Date.parse(b + 'T00:00:00Z') - TZ + 864e5);
    } else if (preset === 'today') { start = at(y, m, d); end = at(y, m, d + 1); }
    else if (preset === 'prev-month') { start = at(y, m - 1); end = at(y, m); }
    else if (preset === 'quarter') { start = at(y, m - (m % 3)); end = at(y, m - (m % 3) + 3); }
    else if (preset === 'year') { start = at(y, 0); end = at(y + 1, 0); }
    else { start = at(y, m); end = at(y, m + 1); }
    return { preset: preset === 'custom' && !q.get('from') ? 'month' : preset, start: start.toISOString(), end: end.toISOString(),
      from: day(start), to: day(end.getTime() - 1) };
  }

  // ---- data ----
  async function call(name, body) {
    if (missing.has(name)) throw Object.assign(Error('contract'), { contract: true });
    const key = name + JSON.stringify(body);
    // contract: pass-through call
    if (!cache.has(key)) cache.set(key, ledgerRpc(name, body).catch((e) => {
      cache.delete(key);
      if (e.status === 404) { missing.add(name); throw Object.assign(Error('contract'), { contract: true }); }
      throw e;
    }));
    return cache.get(key);
  }
  // Balances from billing_wallets while book_accounts is not deployed: one asset account per
  // wallet section. Ids are local ("w:<wallet>:<section>") and only used inside this file.
  function scopeWallets(scope) {
    const ctx = book.context;
    return (book.wallets || []).filter((w) => scope === 'me' ? w.ownerKind === 'personal' && w.ownerRef === ctx.userId
      : scope === 'org' ? w.ownerKind === 'organization' && w.ownerRef === ctx.activeTenantRef : false);
  }

  function creditOverview(scope) {
    const wallet = scopeWallets(scope).find(w => w.unit === 'CREDITS');
    if (!wallet) return null;
    const total = [wallet.atoms, wallet.reserved].every(x => x != null && x !== '')
      ? BigInt(wallet.atoms) + BigInt(wallet.reserved) : null;
    const item = (label, value, help) => node('div', {},
      node('dt', { text: label }), node('dd', { text: atoms(value, wallet.scale) }),
      node('small', { text: help }));
    return node('section', { class: 'card credit-overview', 'aria-label': '当前 Credits 余额' },
      node('strong', { text: (scope === 'me' ? '个人' : orgName() || '当前组织') + ' · Credits' }),
      node('dl', {},
        item('可用余额', wallet.atoms, '可用于新的订阅和配额'),
        item('已预留', wallet.reserved, '已锁定，等待结算或释放'),
        item('余额合计', total, '可用余额与预留之和')),
      note('下方科目按所选日期统计。余额调整不代表现金充值。'),
      scope === 'org' ? node('div', { class: 'row' },
        node('a', { class: 'ghost', href: '#usage' }, '核对用量与配额'),
        node('a', { class: 'ghost', href: '#ledger/org/reports/service' }, '查看各服务收支')) : null);
  }

  function walletAccounts(scope) {
    const owned = scopeWallets(scope);
    const accounts = [{ id: 'w:assets', parent: null, code: 'P1000', name: '资产', type: 'ASSET', placeholder: true, register: false }];
    for (const w of owned) {
      accounts.push({ id: `w:${w.id}:available`, wallet: w, section: 'available', parent: 'w:assets', code: 'P1110', name: `Credit 可用 · ${w.unit}`, type: 'ASSET', unit: w.unit, scale: w.scale, register: true, closing: String(w.atoms), subtotal: String(w.atoms) });
      accounts.push({ id: `w:${w.id}:reserved`, wallet: w, section: 'reserved', parent: 'w:assets', code: 'P1120', name: `配额预留 · ${w.unit}`, type: 'ASSET', unit: w.unit, scale: w.scale, register: true, closing: String(w.reserved), subtotal: String(w.reserved) });
    }
    const units = new Set(owned.map((w) => w.unit));
    if (units.size === 1) { const w = owned[0]; Object.assign(accounts[0], { unit: w.unit, scale: w.scale, subtotal: owned.reduce((s, x) => s + BigInt(x.atoms) + BigInt(x.reserved), 0n).toString() }); }
    return { fallback: true, asOf: book.asOf, accounts };
  }
  async function accounts(r, p) {
    try { return await call('book_accounts', { p_scope: SCOPES[r.scope][0], p_start: p.start, p_end: p.end }); }
    catch (e) { if (e.contract) return walletAccounts(r.scope); throw e; }
  }

  // ---- shell: hero sections, scope and period controls ----
  function sections(r) {
    views.replaceChildren(...VIEWS.map(([k, label]) => node('button', {
      type: 'button', role: 'tab', 'aria-selected': String(r.view === k),
      on: { click: () => go(r, { view: k, arg: k === 'reports' ? (r.view === 'reports' ? r.arg : 'income') : k === 'register' && r.view === 'register' ? r.arg : '', params: { tx: null } }) },
    }, label)));
    views.hidden = false;
  }
  function scopeSwitch(r) {
    const keys = ['me', 'org', ...(operator() ? ['ops'] : [])];
    return node('div', { class: 'segmented', role: 'group', 'aria-label': '账本范围' }, keys.map((k) => node('button', {
      type: 'button', 'aria-pressed': String(r.scope === k), title: k === 'org' ? '按顶部组织选择查看' : null,
      on: { click: () => go(r, { scope: k, arg: r.view === 'reports' ? r.arg : '' }) },
    }, k === 'org' ? '组织' : SCOPES[k][1])));
  }
  function periodPicker(r, p) {
    const sel = node('select', { 'aria-label': '期间（北京时间）', on: { change: () => go(r, { params: sel.value === 'custom' ? { p: 'custom', from: p.from, to: p.to } : { p: sel.value, from: null, to: null } }) } },
      PRESETS.map(([k, label]) => node('option', { value: k, selected: k === p.preset, text: label })));
    const date = (key, value) => node('input', { type: 'date', value, 'aria-label': key === 'from' ? '开始日期' : '结束日期',
      on: { change: (e) => go(r, { params: { p: 'custom', from: key === 'from' ? e.target.value : p.from, to: key === 'to' ? e.target.value : p.to } }) } });
    return node('div', { class: 'period' }, sel, date('from', p.from), node('span', { text: '至' }), date('to', p.to));
  }
  const toolbar = (r, p, ...extra) => node('div', { class: 'toolbar ledger-bar' }, scopeSwitch(r), p ? periodPicker(r, p) : null, node('span', { class: 'grow' }), ...extra,
    node('button', { type: 'button', on: { click: () => { cache.clear(); missing.clear(); render(); window.dispatchEvent(new CustomEvent('catalog-book-refresh')); } } }, '↻ 刷新'));
  const fallbackNote = (what) => node('p', { class: 'note fallback', text: `账本读接口尚未上线，${what}。上线后这里会显示完整的科目、对方科目和分录。` });

  // ---- accounts ----
  async function renderAccounts(r, version) {
    const p = period(r.q);
    put(toolbar(r, p), empty('正在读取科目…'));
    const data = await accounts(r, p);
    if (version !== generation) return;
    const list = data.accounts || [];
    const kids = new Map();
    for (const a of list) { const k = a.parent || ''; if (!kids.has(k)) kids.set(k, []); kids.get(k).push(a); }
    // Parent totals when the server leaves subtotal out: own closing plus children, only
    // while every account below uses one unit (a few dozen accounts, not postings).
    const rollup = (a) => {
      const below = (kids.get(a.id) || []).map(rollup);
      if (a.subtotal !== undefined) return a;
      const units = new Set([a.placeholder ? null : a.unit, ...below.map((b) => b.subtotal === null ? '*' : b.unit)].filter(Boolean));
      if (units.size > 1) { a.subtotal = null; return a; }
      a.unit ??= below[0]?.unit; a.scale ??= below[0]?.scale;
      a.subtotal = below.reduce((s, b) => s + BigInt(b.subtotal ?? 0), BigInt(a.closing ?? 0)).toString();
      return a;
    };
    (kids.get('') || []).forEach(rollup);
    const rows = [];
    const walk = (parent, depth) => {
      for (const a of kids.get(parent) || []) {
        const has = kids.has(a.id), open = !collapsed.has(a.id);
        const amount = (v) => node('td', { class: 'num', text: a.placeholder ? '' : atoms(v, a.scale) });
        const total = a.subtotal == null && has ? '多单位' : atoms(a.subtotal ?? a.closing, a.scale);
        const openRegister = () => { if (a.register) go(r, { view: 'register', arg: a.id }); };
        rows.push(node('tr', { class: [a.placeholder ? 'placeholder' : '', a.register ? 'link' : ''].join(' ').trim() || null, tabindex: a.register ? '0' : null,
          on: { click: openRegister, keydown: (e) => { if (e.key === 'Enter') openRegister(); } } },
          node('td', { class: 'tree', style: `--depth:${depth}` },
            has ? node('button', { type: 'button', class: 'fold', 'aria-expanded': String(open), 'aria-label': open ? '折叠' : '展开',
              on: { click: (e) => { e.stopPropagation(); open ? collapsed.add(a.id) : collapsed.delete(a.id); renderAccounts(r, generation); } } }, open ? '▾' : '▸') : node('span', { class: 'fold' }),
            node('b', { text: a.name }), a.code ? node('code', { text: a.code }) : null),
          node('td', { 'data-label': '类型', text: TYPES[a.type] || a.type || '' }),
          node('td', { 'data-label': '单位', text: a.unit || '' }),
          amount(a.opening), amount(a.debit), amount(a.credit),
          node('td', { class: 'num strong', text: total })));
        if (has && open) walk(a.id, depth + 1);
      }
    };
    walk('', 0);
    put(toolbar(r, p), creditOverview(r.scope),
      data.fallback ? fallbackNote('科目只按钱包列出余额，期初和本期借贷暂不可得') : null,
      rows.length ? node('div', { class: 'card table-card' }, node('table', { class: 'ledger accounts' },
        node('thead', {}, node('tr', {}, ['科目', '类型', '单位', '期初', '本期借方', '本期贷方', '期末（含子科目）'].map((h, i) => node('th', { class: i > 2 ? 'num' : null, text: h })))),
        node('tbody', {}, rows))) : empty(r.scope === 'me' ? '还没有个人 Credit 账户。首次开通后，科目会显示在这里。' : '这个范围还没有科目。'),
      note(`${p.from} 至 ${p.to}（北京时间）· 金额为最小单位换算后的数值，不同单位分别列示、从不相加 · ${data.asOf ? stamp(data.asOf) + ' 更新' : ''}`));
  }

  // ---- register ----
  async function renderRegister(r, version) {
    const p = period(r.q);
    put(toolbar(r, p), empty('正在读取登记簿…'));
    const tree = await accounts(r, p);
    if (version !== generation) return;
    const registers = (tree.accounts || []).filter((a) => a.register);
    const account = registers.find((a) => a.id === r.arg) || registers[0];
    if (!account) return put(toolbar(r, p), empty('这个范围还没有可以查看登记簿的科目。'));
    if (account.id !== r.arg) return go(r, { arg: account.id }, true);
    const pick = node('select', { 'aria-label': '科目', on: { change: () => go(r, { arg: pick.value, params: { cursor: null } }) } },
      registers.map((a) => node('option', { value: a.id, selected: a === account, text: [a.code, a.name].filter(Boolean).join(' ') })));
    const query = r.q.get('q') || '', kind = r.q.get('kind') || '';
    const search = node('input', { type: 'search', value: query, placeholder: '描述、编号、来源或对方科目', 'aria-label': '搜索登记簿', maxlength: '100',
      on: { change: () => go(r, { params: { q: search.value.trim(), cursor: null } }) } });
    const kinds = node('select', { 'aria-label': '业务类型', on: { change: () => go(r, { params: { kind: kinds.value, cursor: null } }) } },
      node('option', { value: '', text: '全部业务' }), Object.entries(KINDS).map(([k, label]) => node('option', { value: k, selected: k === kind, text: label })));
    const head = [toolbar(r, p), node('div', { class: 'filters' }, pick, search, kinds)];
    put(head, empty('正在读取分录…'));
    const page = await registerPage(account, r, p, query, kind);
    if (version !== generation) return;
    const rows = page.items.map((x) => {
      const [label, tone] = RECONCILE[x.reconcile] || [x.reconcile || '', 'muted'];
      const open = () => go(r, { params: { tx: x.tx } });
      return node('tr', { class: x.tx ? 'link' : null, tabindex: x.tx ? '0' : null, on: { click: open, keydown: (e) => { if (e.key === 'Enter') open(); } } },
        node('td', { text: x.posted ? stamp(x.posted) : '' }),
        node('td', {}, node('code', { text: x.num || '' })),
        node('td', { class: 'desc' }, node('span', { text: x.description || KINDS[x.kind] || x.kind || '' }), x.kind && x.description ? node('small', { text: KINDS[x.kind] || x.kind }) : null),
        node('td', {}, x.other ? node('span', { text: x.other.label || '' }) : node('span', { class: 'muted', text: '—' }), x.other?.count > 1 ? node('small', { text: `另有 ${x.other.count} 条分录` }) : null),
        node('td', { class: 'num', text: nonzero(x.debit) ? atoms(x.debit, account.scale) : '' }),
        node('td', { class: 'num', text: nonzero(x.credit) ? atoms(x.credit, account.scale) : '' }),
        node('td', { class: 'num strong', text: atoms(x.balance, account.scale) }),
        node('td', {}, node('span', { class: 'pill ' + tone, text: label })));
    });
    const cursors = (r.q.get('cursor') || '').split(',').filter(Boolean);
    const pager = node('div', { class: 'pager' },
      node('span', { text: `共 ${page.count ?? rows.length} 条 · 第 ${cursors.length + 1} 页` }),
      node('button', { type: 'button', disabled: !cursors.length, on: { click: () => go(r, { params: { cursor: cursors.slice(0, -1).join(',') || null } }) } }, '上一页'),
      node('button', { type: 'button', disabled: !page.next, on: { click: () => go(r, { params: { cursor: [...cursors, page.next].join(',') } }) } }, '下一页'));
    put(head,
      page.fallback ? fallbackNote(page.fallback) : null,
      node('div', { class: 'register-head' },
        node('div', {}, node('small', { text: [account.code, TYPES[account.type]].filter(Boolean).join(' · ') }), node('h2', { text: account.name })),
        node('dl', {}, page.opening != null ? [node('dt', { text: '期初' }), node('dd', { text: atoms(page.opening, account.scale) })] : null,
          node('dt', { text: '期末' }), node('dd', { text: atoms(page.closing ?? account.closing, account.scale) + ' ' + (account.unit || '') })),
        node('button', { type: 'button', on: { click: () => csv(`${account.code || 'register'}-${p.from}.csv`, ['日期', '编号', '描述', '业务', '对方科目', '借', '贷', '余额', '对账'],
          page.items.map((x) => [x.posted ? stamp(x.posted) : '', x.num, x.description, KINDS[x.kind] || x.kind, x.other?.label, nonzero(x.debit) ? atoms(x.debit, account.scale) : '', nonzero(x.credit) ? atoms(x.credit, account.scale) : '', atoms(x.balance, account.scale), x.reconcile])) } }, '导出本页 CSV')),
      rows.length ? node('div', { class: 'card table-card' }, node('table', { class: 'ledger register' },
        node('thead', {}, node('tr', {}, ['日期', '编号', '描述', '对方科目', '借', '贷', '余额', '对账'].map((h, i) => node('th', { class: i >= 4 && i <= 6 ? 'num' : null, text: h })))),
        node('tbody', {}, rows))) : empty(query || kind ? '没有符合条件的分录。' : '这个期间没有分录。'),
      rows.length ? pager : null,
      note('余额为整个科目的滚动余额，不随筛选变化。点一行查看全部分录、计量证据和关联交易。'));
    if (r.q.get('tx')) openTransaction(r, r.q.get('tx'), page.items.find((x) => x.tx === r.q.get('tx')), account);
  }
  async function registerPage(account, r, p, query, kind) {
    const cursor = (r.q.get('cursor') || '').split(',').filter(Boolean).pop() || null;
    if (!account.wallet) {
      return call('book_register', { p_scope: SCOPES[r.scope][0], p_account: account.id, p_start: p.start, p_end: p.end,
        p_filter: { q: query || null, kinds: kind ? [kind] : null, reconcile: null }, p_cursor: cursor, p_limit: 50 });
    }
    // Fallback: my_journal reads the caller's own wallets only, newest first, 20 per page,
    // without period or text filters.
    if (r.scope !== 'me') return { items: [], count: 0, fallback: '组织钱包的流水要等账本读接口上线才能读取' };
    const j = await call('my_journal', { wallet_id: account.wallet.id, section: account.section, cursor_before: cursor || 'start' });
    if (j.next != null && !/^[0-9a-f]{32}$/.test(j.next)) throw Error('invalid cursor');
    return { fallback: '登记簿暂时只显示个人钱包流水，不按期间、关键字筛选，也没有对方科目', count: j.count, next: j.next, closing: account.closing,
      items: j.items.map((x) => {
        const d = BigInt(x.delta);
        return { tx: x.transaction, posted: x.posted, num: '', description: '', kind: x.kind,
          debit: d > 0n ? String(d) : '0', credit: d < 0n ? String(-d) : '0', balance: x.balance, reconcile: 'n' };
      }) };
  }

  // ---- transaction detail (shares the service detail dialog) ----
  async function openTransaction(r, id, row, account) {
    const close = node('button', { type: 'button', class: 'close', 'aria-label': '关闭', on: { click: () => sheet.close() } }, '✕');
    sheet.dataset.owner = 'ledger';
    fillSheet(node('header', {}, node('div', {}, node('h2', { id: 'sheet-title', text: row?.description || '交易' }), node('code', { text: id })), close), empty('正在读取分录…'));
    if (!sheet.open) sheet.showModal();
    let t;
    try { t = await call('book_transaction', { p_scope: SCOPES[r.scope][0], p_transaction: id }); }
    catch (e) {
      if (!e.contract) { fillSheet(sheet.firstChild, empty('交易暂时读不到，请稍后重试。')); return; }
      // Fallback: what the register row already knows.
      fillSheet(sheet.firstChild, fallbackNote('这里只显示登记簿上的这一行'),
        node('dl', { class: 'facts' }, [['业务', KINDS[row?.kind] || row?.kind], ['记账时间', row?.posted && stamp(row.posted)], ['科目', account?.name],
          ['借', nonzero(row?.debit) ? atoms(row.debit, account?.scale) : '—'], ['贷', nonzero(row?.credit) ? atoms(row.credit, account?.scale) : '—']]
          .map(([k, v]) => [node('dt', { text: k }), node('dd', { text: v || '—' })])));
      return;
    }
    if (!sheet.open || sheet.dataset.owner !== 'ledger') return;
    const x = t.transaction || {}, splits = t.splits || [], ev = t.evidence, links = t.links || {};
    const byUnit = new Map();
    for (const s of splits) { const u = byUnit.get(s.unit) || { d: 0n, c: 0n, scale: s.scale }; u.d += BigInt(s.debit || 0); u.c += BigInt(s.credit || 0); byUnit.set(s.unit, u); }
    const balanced = [...byUnit.values()].every((u) => u.d === u.c);
    const link = (id2, label) => id2 ? node('a', { href: href(r, { params: { tx: id2 } }), text: label }) : null;
    fillSheet(
      node('header', {}, node('div', {}, node('h2', { id: 'sheet-title', text: x.description || KINDS[x.kind] || '交易' }), node('code', { text: x.id || id })), close),
      node('div', { class: 'row' }, node('span', { class: 'pill', text: KINDS[x.kind] || x.kind || '' }), node('span', { class: 'pill ' + (balanced ? 'ok' : 'warn'), text: balanced ? '借贷平衡' : '借贷不平，请核对' })),
      node('dl', { class: 'facts' }, [['记账时间', x.posted && stamp(x.posted)], ['录入时间', x.entered && stamp(x.entered)], ['编号', x.num], ['来源', x.sourceRef]]
        .filter(([, v]) => v).map(([k, v]) => [node('dt', { text: k }), node('dd', { text: v })])),
      node('h3', { text: `分录（${splits.length}）` }),
      node('div', { class: 'card table-card' }, node('table', { class: 'ledger splits' },
        node('thead', {}, node('tr', {}, ['科目', '备注', '借', '贷'].map((h, i) => node('th', { class: i > 1 ? 'num' : null, text: h })))),
        node('tbody', {}, splits.map((s) => node('tr', { class: s.visible === false ? 'outside' : null },
          node('td', {}, s.account?.id && s.visible !== false ? node('a', { href: href(r, { view: 'register', arg: s.account.id, params: { tx: null, cursor: null } }), text: s.account.name || s.account.label }) : node('span', { text: s.account?.label || '范围外科目' }),
            s.account?.code ? node('code', { text: s.account.code }) : null),
          node('td', { text: s.memo || '' }),
          node('td', { class: 'num', text: nonzero(s.debit) ? atoms(s.debit, s.scale) + ' ' + s.unit : '' }),
          node('td', { class: 'num', text: nonzero(s.credit) ? atoms(s.credit, s.scale) + ' ' + s.unit : '' })))),
        node('tfoot', {}, [...byUnit].map(([unit, u]) => node('tr', {}, node('td', { text: '合计 · ' + unit }), node('td'),
          node('td', { class: 'num', text: atoms(u.d.toString(), u.scale) }), node('td', { class: 'num', text: atoms(u.c.toString(), u.scale) })))))),
      note('范围外的分录只显示类别，不显示其他参与方的钱包。'),
      ev ? [node('h3', { text: '计量证据' }), node('dl', { class: 'facts' }, [['计量项', ev.meter], ['用量', ev.quantity != null ? `${ev.quantity} ${ev.measurementUnit || ''}` : null],
        ['模型版本', ev.modelRevision], ['计量窗口', ev.window ? `${stamp(ev.window.start)} – ${stamp(ev.window.end)}` : null], ['采集方', ev.producer]]
        .filter(([, v]) => v).map(([k, v]) => [node('dt', { text: k }), node('dd', { text: v })]))] : null,
      links.original || links.refunds?.length || links.service || links.quota || links.order ? [node('h3', { text: '关联' }),
        node('div', { class: 'row links' }, link(links.original, '← 原交易'), (links.refunds || []).map((id2, i) => link(id2, `退款 ${i + 1}`)),
          links.service ? node('a', { class: 'ghost', href: '#services/' + encodeURIComponent(links.service), text: '服务详情' }) : null,
          links.quota ? node('code', { text: '配额 ' + links.quota }) : null, links.order ? node('code', { text: '订单 ' + links.order }) : null)] : null);
  }
  sheet.addEventListener('close', () => {
    if (sheet.dataset.owner !== 'ledger') return;
    delete sheet.dataset.owner;
    const r = route();
    if (r?.q.get('tx')) { r.q.delete('tx'); history.replaceState(null, '', href(r)); }
  });

  // ---- reports ----
  async function renderReports(r, version) {
    const kind = REPORTS.some(([k]) => k === r.arg) ? r.arg : 'income';
    if (kind !== r.arg) return go(r, { arg: kind }, true);
    const p = period(r.q), pivot = r.q.get('pivot') === 'service' ? 'service' : 'account';
    const tabs = node('div', { class: 'tabs', role: 'tablist', 'aria-label': '报表' }, REPORTS.map(([k, label]) =>
      node('button', { type: 'button', role: 'tab', 'aria-selected': String(k === kind), on: { click: () => go(r, { arg: k, params: { cursor: null } }) } }, label)));
    const pivots = kind === 'income' ? node('select', { 'aria-label': '透视', on: { change: (e) => go(r, { params: { pivot: e.target.value === 'service' ? 'service' : null } }) } },
      node('option', { value: 'account', text: '按科目' }), node('option', { value: 'service', selected: pivot === 'service', text: '按服务' })) : null;
    const head = [toolbar(r, kind === 'service' ? null : p, pivots), tabs];
    if (kind === 'service') return legacyStatements(r, head);
    put(head, empty('正在汇总报表…'));
    let report;
    try {
      report = await call('book_report', { p_scope: SCOPES[r.scope][0], p_kind: kind, p_start: p.start, p_end: p.end, p_pivot: kind === 'income' ? pivot : null,
        ...(kind === 'ledger' ? { p_cursor: (r.q.get('cursor') || '').split(',').filter(Boolean).pop() || null } : {}) });
    } catch (e) {
      // SQLSTATE 0A000 (PostgREST 501): the report kind is not implemented yet.
      if (e.status === 501 || (!e.contract && ['cash', 'ledger'].includes(kind) && e.status === 400)) {
        if (version === generation) put(head, empty(`${REPORTS.find(([k]) => k === kind)[1]}暂未提供。`));
        return;
      }
      if (!e.contract) throw e;
      if (version !== generation) return;
      return put(head, fallbackNote('期间报表要等它上线'), r.scope === 'org'
        ? node('p', { class: 'row' }, node('a', { class: 'ghost', href: href(r, { arg: 'service' }) }, '先看按服务的经营报表（最近 31 天）'))
        : null);
    }
    if (version !== generation) return;
    put(head, reportBody(report, kind, p, r));
  }
  // One renderer for every report kind: the contract returns a generic table (columns, rows
  // with depth and role, per-unit subtotal and total rows, checks). Nothing is summed here.
  function reportBody(report, kind, p, r) {
    const cols = report.columns || [];
    const status = report.status || {};
    const flags = [status.pending ? `${status.pending} 笔待结算` : '', (status.unpriced || []).length ? '有设备缺价' : '', (status.gaps || []).length ? '成本覆盖不足' : ''].filter(Boolean);
    const rows = report.rows || [];
    const multi = new Set(rows.map((x) => x.unit).filter(Boolean)).size > 1;
    const body = rows.map((x) => {
      const id = x.role === 'account' && x.id ? x.id : null;
      const open = () => go(r, { view: 'register', arg: id, params: { cursor: null, pivot: null } });
      return node('tr', { class: [x.role, id ? 'link' : ''].filter(Boolean).join(' ') || null, tabindex: id ? '0' : null, on: id ? { click: open, keydown: (e) => { if (e.key === 'Enter') open(); } } : {} },
        node('td', { class: 'tree', style: `--depth:${x.depth || 0}` }, node('b', { text: x.name || '' }), x.code ? node('code', { text: x.code }) : null),
        multi ? node('td', { text: x.role === 'section' ? '' : x.unit || '' }) : null,
        cols.map((c) => node('td', { class: 'num', text: x.values?.[c.key] == null ? '' : atoms(x.values[c.key], x.scale) })));
    });
    const unit = !multi && rows.find((x) => x.unit);
    return [
      status.estimate || flags.length ? node('p', { class: 'note fallback', text: '暂估：' + (flags.join('、') || '部分数据未结算') }) : null,
      (report.checks || []).length ? node('div', { class: 'row checks' }, report.checks.map((c) => node('span', { class: 'pill ' + (c.ok ? 'ok' : 'warn'), text: (c.ok ? '✓ ' : '✕ ') + c.label }))) : null,
      rows.length ? node('div', { class: 'card table-card' }, node('table', { class: 'ledger report' },
        node('thead', {}, node('tr', {}, node('th', { text: kind === 'income' && report.pivot === 'service' ? '服务 / 科目' : '科目' }), multi ? node('th', { text: '单位' }) : null,
          cols.map((c) => node('th', { class: 'num', text: c.label + (unit ? ` · ${unit.unit}` : '') })))),
        node('tbody', {}, body))) : empty('这个期间没有发生额。'),
      node('div', { class: 'row' },
        report.next ? node('button', { type: 'button', on: { click: () => go(r, { params: { cursor: [...(r.q.get('cursor') || '').split(',').filter(Boolean), report.next].join(',') } }) } }, '下一页') : null,
        node('button', { type: 'button', on: { click: () => csv(`${kind}-${p.from}-${p.to}.csv`, ['科目', '代码', '单位', ...cols.map((c) => c.label)],
          rows.map((x) => [' '.repeat(2 * (x.depth || 0)) + (x.name || ''), x.code, x.unit, ...cols.map((c) => x.values?.[c.key] == null ? '' : atoms(x.values[c.key], x.scale))])) } }, '导出 CSV')),
      (report.notes || []).map(note),
      note(`${p.from} 至 ${p.to}（北京时间）· 在数据库中按分录汇总 · 不同单位分别列示、从不相加`),
    ];
  }
  // "按服务": the former #statements page (per-service settlement, cost allocation, Harbor
  // access and resource usage), rendered by books.js against the last 31 daily windows.
  function legacyStatements(r, head) {
    const panel = node('div', { id: 'panel' });
    put(head, r.scope === 'org' ? panel : empty('按服务的经营报表只对组织范围提供。'));
    if (r.scope === 'org' && window.catalogLegacy) window.catalogLegacy.statements(panel);
  }

  // ---- search: the register filter across every account in scope ----
  async function renderSearch(r, version) {
    const p = period(r.q), query = r.q.get('q') || '';
    const input = node('input', { type: 'search', value: query, placeholder: '描述、编号、来源或对方科目', 'aria-label': '搜索账本', maxlength: '100', autofocus: true });
    const form = node('form', { class: 'filters', on: { submit: (e) => { e.preventDefault(); go(r, { params: { q: input.value.trim(), cursor: null } }); } } }, input, node('button', { type: 'submit', class: 'primary' }, '搜索'));
    put(toolbar(r, p), form, query ? empty('正在搜索…') : note('在这个范围的每个科目登记簿里搜索；点结果进入该科目的登记簿并打开交易。'));
    if (!query) return;
    let page;
    try {
      page = await call('book_register', { p_scope: SCOPES[r.scope][0], p_account: null, p_start: p.start, p_end: p.end,
        p_filter: { q: query, kinds: null, reconcile: null }, p_cursor: (r.q.get('cursor') || '').split(',').filter(Boolean).pop() || null, p_limit: 50 });
    } catch (e) {
      if (!e.contract) throw e;
      if (version === generation) put(toolbar(r, p), form, fallbackNote('搜索要等它上线'));
      return;
    }
    if (version !== generation) return;
    const cursors = (r.q.get('cursor') || '').split(',').filter(Boolean);
    put(toolbar(r, p), form,
      page.items.length ? [node('div', { class: 'card table-card' }, node('table', { class: 'ledger register' },
        node('thead', {}, node('tr', {}, ['日期', '科目', '描述', '对方科目', '借', '贷'].map((h, i) => node('th', { class: i >= 4 ? 'num' : null, text: h })))),
        node('tbody', {}, page.items.map((x) => {
          const open = () => go(r, { view: 'register', arg: x.account?.id, params: { q: query, tx: x.tx, cursor: null } });
          return node('tr', { class: 'link', tabindex: '0', on: { click: open, keydown: (e) => { if (e.key === 'Enter') open(); } } },
            node('td', { text: stamp(x.posted) }), node('td', { text: x.account?.name || '' }),
            node('td', { class: 'desc' }, node('span', { text: x.description || '' }), x.kind ? node('small', { text: KINDS[x.kind] || x.kind }) : null),
            node('td', { text: x.other?.label || '' }),
            node('td', { class: 'num', text: nonzero(x.debit) ? atoms(x.debit, x.scale) + ' ' + (x.unit || '') : '' }),
            node('td', { class: 'num', text: nonzero(x.credit) ? atoms(x.credit, x.scale) + ' ' + (x.unit || '') : '' }));
        })))),
        node('div', { class: 'pager' }, node('span', { text: `共 ${page.count ?? page.items.length} 条` }),
          node('button', { type: 'button', disabled: !cursors.length, on: { click: () => go(r, { params: { cursor: cursors.slice(0, -1).join(',') || null } }) } }, '上一页'),
          node('button', { type: 'button', disabled: !page.next, on: { click: () => go(r, { params: { cursor: [...cursors, page.next].join(',') } }) } }, '下一页'),
          node('button', { type: 'button', on: { click: () => csv(`search-${p.from}-${p.to}.csv`, ['日期', '科目', '描述', '业务', '对方科目', '借', '贷', '单位'],
            page.items.map((x) => [stamp(x.posted), x.account?.name, x.description, KINDS[x.kind] || x.kind, x.other?.label, nonzero(x.debit) ? atoms(x.debit, x.scale) : '', nonzero(x.credit) ? atoms(x.credit, x.scale) : '', x.unit])) } }, '导出本页 CSV'))]
        : empty('没有找到匹配的分录。'));
  }

  // ---- export ----
  function csv(name, header, rows) {
    const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const blob = new Blob(['\ufeff' + [header, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = node('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---- page ----
  function gate() {
    put(node('section', { class: 'card gate' },
      node('h2', { text: '登录后查看账本' }),
      node('p', { text: '账本按 GnuCash 的方式列出你和当前组织的科目、登记簿和期间报表。登录通过 User Hub 完成。' }),
      node('div', { class: 'row' }, node('button', { class: 'primary', type: 'button', on: { click: () => startLogin().catch(() => {}) } }, '通过 User Hub 登录 ↗'))));
  }
  async function render() {
    redirect();
    const r = route();
    if (!r) return;
    const version = ++generation;
    sections(r);
    if (!r.q.get('tx') && sheet.open && sheet.dataset.owner === 'ledger') sheet.close();
    if (!token()) return gate();
    if (!book) return put(empty('正在读取账本…'));
    if(window.catalogLegacy?.org && window.catalogLegacy.org!==book.context.activeTenantRef && r.scope!=='me'){
      views.replaceChildren();
      const panel=node('div',{id:'panel'});
      put(scopeSwitch({...r,scope:'org'}),note('当前显示所选组织的钱包与服务报表。逐笔登记簿仅对付款组织开放。'),panel);
      window.catalogLegacy.statements(panel);
      return;
    }
    if (r.scope === 'ops' && !operator()) return go(r, { scope: defaultScope() }, true);
    try {
      await ({ accounts: renderAccounts, register: renderRegister, reports: renderReports, search: renderSearch })[r.view](r, version);
    } catch (e) {
      if (version !== generation) return;
      if (sessionRejected(e) && e.status === 401) return gate();
      put(toolbar(r, null), empty(e.status === 403 ? '没有这个范围的账本权限。组织范围取 User Hub 的当前组织。' : '账本暂时读不到，请稍后重试。'));
    }
  }

  window.addEventListener('catalog-scope',()=>{
    cache.clear();generation++;
    if(route()) {
      if(location.hash!=='#ledger/org/reports/service')location.hash='ledger/org/reports/service';
      else render();
    }
  });
  window.addEventListener('hashchange', render);
  // books.js owns the session and re-reads billing_wallets every 30 s; redraw only when the
  // context changes so a page being read is not reset.
  window.addEventListener('catalog-book', (e) => {
    const before = book?.context, after = e.detail?.context;
    const changed = !book || before?.userId !== after?.userId || before?.activeTenantRef !== after?.activeTenantRef;
    book = e.detail;
    if (changed) { cache.clear(); if (route()) render(); }
  });
  window.addEventListener('catalog-session-change', () => { book = null; cache.clear(); missing.clear(); if (route()) render(); });
  if (route()) render();
})();
