// Usage and quotas (#usage) and publishing (#publish), rendered inside the Catalog shell by
// catalog.js, plus the operation registry that generates the call reference (#api).
// Only existing interfaces are used: Identity PostgREST RPCs through ledgerRpc and the Catalog BFF
// (db-ro/db-rw.re8ch.com/catalog/v1) through catalogApi. Authority is always checked server-side;
// the role checks here only decide what to offer.
(() => {
  if (!document.body.classList.contains('books')) return;
  const QUOTAS = 're8ch.catalog.quotas';

  // ---- operation registry: one row per operation the pages call, and where the page offers it ----
  const rpc = (group, name, what, args, effect, role, ui, uiLabel, note) => ({ group, via: 'rpc', method: 'POST', name, what, args, effect, role, ui, uiLabel, note });
  const bff = (group, method, path, what, args, effect, role, ui, uiLabel, note) => ({ group, via: 'bff', method, path, what, args, effect, role, ui, uiLabel, note });
  window.catalogOperations = [
    rpc('服务目录与开通', 'catalog_services', '列出你可见的服务（含价格、接口操作、可否管理）', '', '只读', '', '#services', '服务目录'),
    rpc('服务目录与开通', 'catalog_reserve', '冻结价格并预留 Credits（含依赖），幂等', 'p_account, p_service_ref, p_scope_hash, p_expires, p_idempotency_key', '预留 Credits', 'owner / admin / billing', '#services', '服务详情 › 开通'),
    rpc('服务目录与开通', 'catalog_confirm', '确认报价：结算并签发组织权益；重复确认不重复扣款', 'p_quote', '扣除 Credits', 'owner / admin / billing', '#services', '服务详情 › 开通'),
    rpc('服务目录与开通', 'catalog_subscriptions', '当前组织的订阅与权益', '', '只读', '当前组织成员', '#subscriptions', '我的订阅'),
    rpc('服务目录与开通', 'catalog_orders', '你本人的最近 50 笔订单', '', '只读', '', '#orders', '我的订单'),
    rpc('服务目录与开通', 'catalog_order', '读取一笔个人订单', 'p_order_id', '只读', '', '#orders', '我的订单 › 详情'),
    rpc('用量与配额', 'catalog_usage', '当前组织逐项用量与 Credits 扣款', '', '只读', '当前组织成员', '#usage', '用量'),
    rpc('用量与配额', 'bifurcate_resource_usage', '一段时间内已确认的资源用量', 'p_start, p_end', '只读', '', '#usage', '用量'),
    rpc('用量与配额', 'bifurcate_resource_quotas', '资源配额观测（平台采样，不扣款）', '', '只读', '', '#usage', '用量'),
    rpc('用量与配额', 'book_quotas', '列出范围内全部配额（消费方 / 提供方），可按状态筛选', 'p_scope, p_filter, p_cursor, p_limit', '只读', '', '#usage/quotas', '配额', null),
    rpc('用量与配额', 'bifurcate_quota_read', '读取一个计量配额：容量、已用、预算、托管余额', 'p_quota', '只读', '', '#usage/quotas', '配额'),
    rpc('用量与配额', 'bifurcate_quota_reconcile', '核对配额托管余额与计量记录是否一致', 'p_quota', '只读', '', '#usage/quotas', '配额 › 对账'),
    rpc('用量与配额', 'bifurcate_quota_close', '关闭配额，把未用预算释放回钱包', 'p_quota', '释放 Credits', 'owner / admin / billing', '#usage/quotas', '配额 › 关闭'),
    rpc('用量与配额', 'bifurcate_quota_create', '用组织钱包为公开计量模型建立配额和预算', 'p_model, p_wallet, p_resource_ref, p_capacity, p_starts, p_ends, p_allow_provider, p_budget_atoms, p_key', '预留 Credits', 'owner / admin / billing', '#usage/models', '计量模型 › 配置链接'),
    rpc('用量与配额', 'bifurcate_model_register', '发布公开计量模型（收款钱包、单价）', 'p_owner_account, p_name, p_revision, p_meter, p_measurement_unit, p_bundle_quantity, p_price_atoms, p_public', '写入', 'owner / admin', '#bifurcate', '发布计量模型'),
    rpc('用量与配额', 'bifurcate_model_read', '读取公开计量模型', 'p_model', '只读', '', '#usage/models', '计量模型'),
    rpc('用量与配额', 'bifurcate_measurement_record', '记录一笔计量', 'p_quota, p_event_id, p_quantity, p_start, p_end, p_evidence_sha256', '写入', '计量方', null, null, '由计量网关调用'),
    rpc('用量与配额', 'bifurcate_measurement_settle', '结算一笔计量（托管 → 提供方与平台）', 'p_measurement', '扣除 Credits', '计量方', null, null, '由计量网关调用'),
    rpc('用量与配额', 'bifurcate_measurement_refund', '提供方退款一笔已结算计量', 'p_measurement, p_amount, p_key', '退回 Credits', '模型所属组织', null, null, '待提供方页面'),
    rpc('账本', 'billing_wallets', '当前上下文、钱包余额与各组织服务结算', '', '只读', '', '#ledger/org/reports/service', '账本 · 按服务'),
    rpc('账本', 'my_journal', '个人 Credit 账户流水（可用 / 预留）', 'wallet_id, section, cursor_before', '只读', '', '#ledger/me/register', '账本 · 个人登记簿'),
    rpc('账本', 'credit_wallet_ensure', '为组织开通某币种钱包（不充值）', 'p_owner_kind, p_owner_ref, p_unit', '写入', 'owner / admin / billing', '#bifurcate', 'Bifurcate 配置'),
    rpc('发布管理', 'catalog_earnings', '当前组织作为签发方的收入、平台费与退款', '', '只读', '当前组织成员', '#publish/earnings', '收入'),
    bff('发布管理', 'GET', '/context', '当前用户、活动组织与 Catalog 角色', '', '只读', '', '#publish', '发布管理'),
    bff('发布管理', 'POST', '/services', '以当前组织登记服务（草稿）', 'serviceRef, name, description, endpointRef, pricingMode', '写入', 'admin / 获授权 operator', '#publish/new', '登记服务'),
    bff('发布管理', 'PATCH', '/services/{serviceRef}', '修改服务信息，或暂停 / 下架', 'name, description, endpointRef, pricingMode, lifecycle', '写入', 'admin', '#publish', '我的服务 › 基本信息'),
    bff('发布管理', 'POST', '/services/{serviceRef}/prices', '发布不可变价格版本（固定价和 / 或计量项）', 'fixedAmountMinor, components[], sourceRef', '写入', 'admin / 获授权 operator', '#publish', '我的服务 › 价格'),
    bff('发布管理', 'POST', '/services/{serviceRef}/dependencies', '声明依赖：requires / bundles 进入报价，recommends 不进', 'dependencyServiceRef, relationship', '写入', 'admin', '#publish', '我的服务 › 依赖'),
    bff('发布管理', 'PUT', '/services/{serviceRef}/interfaces', '整体替换服务的接口操作声明', 'interfaces[{method,path,summary}], source', '写入', 'admin / 获授权 operator', '#publish', '我的服务 › 接口操作'),
    bff('发布管理', 'POST', '/services/{serviceRef}/publish', '健康校验通过后上架', '', '写入', 'admin / 获授权 operator', '#publish', '我的服务 › 发布'),
    bff('发布管理', 'GET', '/resources', '当前组织的外援资源', '', '只读', '', '#publish/resources', '外援资源'),
    bff('发布管理', 'POST', '/resources', '登记外援资源（算力、MCP 工具、集群）', 'providerKind, spec', '写入', 'admin / operator', '#publish/resources', '外援资源'),
    bff('服务端', 'POST', '/quotes/{quoteId}/finish', '交付失败时释放报价', 'success, jobRef, resultHash', '释放 Credits', '交付服务（服务令牌）', null, null, '由交付服务调用'),
  ];

  const K = () => window.catalogKit;
  const known = () => { try { return JSON.parse(localStorage.getItem(QUOTAS) || '[]').filter((q) => /^[0-9a-f-]{36}$/i.test(q.id)); } catch { return []; } };
  const remember = (id, label = '') => {
    const list = known().filter((q) => q.id !== id);
    localStorage.setItem(QUOTAS, JSON.stringify([{ id, label: label || known().find((q) => q.id === id)?.label || '', at: new Date().toISOString() }, ...list].slice(0, 50)));
  };
  const forget = (id) => localStorage.setItem(QUOTAS, JSON.stringify(known().filter((q) => q.id !== id)));
  window.catalogRememberQuota = remember;
  const scaleOf = (unit) => (K().book()?.wallets || []).find((w) => w.unit === unit)?.scale ?? 0;
  const table = (heads, rows, cls = 'directory') => K().node('div', { class: 'card table-card' }, K().node('table', { class: cls },
    K().node('thead', {}, K().node('tr', {}, heads.map((h) => K().node('th', { scope: 'col', text: h })))), K().node('tbody', {}, rows)));
  const td = (label, ...kids) => K().node('td', { 'data-label': label }, ...kids);
  const loadingCard = (text) => K().node('div', { class: 'card empty', text });
  const states = { settled: '已结算', rated: '已计价', pending: '待计价', posted: '已入账', reversed: '已冲回', refunded: '已退款', void: '作废' };
  const stateText = (v) => states[v] || v || '—';

  // ===================== 用量与配额 =====================
  let usage = null, usageWindow = 24, resources = null, usageError = '';
  const usagePage = {
    sections: (r) => [['#usage', '用量', ''], ['#usage/quotas', '配额', 'quotas'], ['#usage/models', '计量模型', 'models']]
      .map(([href, label, sec]) => ({ href, label, on: (r.section || '') === sec, count: sec === 'quotas' ? (directory ? directory.count ?? directory.items.length : directory === false ? known().length : null) : null })),
    render(r) {
      if (r.section === 'quotas') { renderQuotas(); if (r.id) openQuota(r.id); else if (K().sheet.open) K().sheet.close(); return; }
      if (K().sheet.open) K().sheet.close();
      if (r.section === 'models') return renderModels();
      renderUsage();
    },
    closed: (r) => { if (r.section === 'quotas' && r.id) history.replaceState(null, '', '#usage/quotas'); },
  };

  let generation = 0, scopeKey = '', selectedResource = '';
  function resetUsage() {
    generation++;
    resources = usage = null;
    usageError = selectedResource = '';
  }

  function flowPanel(tenant, samples, quotas, picker) {
    const { node, orgName } = K();
    const refs = [...new Set([...samples, ...quotas].map(x => x.resource_ref).filter(Boolean))].sort();
    if (!refs.includes(selectedResource)) selectedResource = refs[0] || '';
    const selected = x => x.resource_ref === selectedResource;
    const readings = samples.filter(selected), limits = quotas.filter(selected);
    const panel = node('section', { class: 'card bif-flow', 'aria-label': 'Bifurcate 资源分流' });
    const ref = selectedResource;
    const selector = node('select', { 'aria-label': '切换资源', on: { change: e => {
      selectedResource = e.target.value;
      panel.replaceWith(flowPanel(tenant, samples, quotas, picker));
      document.querySelector('.bif-flow select[aria-label="切换资源"]')?.focus();
    } } }, refs.map(value => node('option', { value, selected: value === ref, text: value })));
    const branch = (label, value, unit, detail) => node('div', { class: 'bf-branch' },
      node('span', { text: label }), node('b', { text: String(value ?? '—') + ' ' + (unit || '') }), detail);
    panel.append(node('div', { class: 'toolbar' },
      node('strong', { text: 'Bifurcate · 资源分流' }), node('span', { class: 'grow' }), picker),
    node('p', { class: 'muted', text: '按组织查看资源流向。区间只影响用量，配额显示最近一次采样。' }),
    refs.length ? node('div', { class: 'bf-route' },
      node('div', { class: 'bf-org' }, node('small', { text: '当前组织' }), node('strong', { text: orgName(tenant) })),
      node('div', { class: 'bf-resource' }, node('label', {}, '资源 · ' + refs.length + ' 项', selector), node('code', { text: ref })),
      node('div', { class: 'bf-meters', 'aria-live': 'polite' },
        readings.map(x => branch(x.meter, x.quantity, x.measurement_unit, node('small', { text: x.purpose || '区间用量' }))),
        limits.map(x => {
          const ratio = Number(x.used) / Number(x.capacity);
          return branch(x.meter, x.used, x.measurement_unit, node('div', {},
            node('small', { text: '配额 ' + (x.capacity ?? '—') + ' · ' + K().when(x.observed_at) }),
            x.used != null && Number(x.capacity) > 0 && Number.isFinite(ratio) ?
              node('progress', { max: '1', value: String(Math.min(1, ratio)), 'aria-label': x.meter + ' 配额使用率' }) : null));
        }))) : node('p', { text: '没有可展示的资源分支。' }),
    node('div', { class: 'row' }, node('a', { class: 'ghost', href: '#usage/quotas' }, '管理配额'),
      node('a', { class: 'ghost', href: '#ledger/org/reports/service' }, 'Credits 分流与服务损益')));
    return panel;
  }

  async function loadUsage() {
    const request = ++generation;
    const end = new Date(), start = new Date(end.getTime() - usageWindow * 3600000);
    const [u, ru, rq] = await Promise.allSettled([ledgerRpc('catalog_usage'),
      ledgerRpc('bifurcate_resource_usage', { p_start: start.toISOString(), p_end: end.toISOString() }), ledgerRpc('bifurcate_resource_quotas')]);
    if (request !== generation) return;
    usage = u.status === 'fulfilled' ? (u.value?.items || []) : null;
    resources = { allocations: rq.status === 'fulfilled' ? rq.value?.allocations : null,
      usage: ru.status === 'fulfilled' ? ru.value?.items || [] : null, quotas: rq.status === 'fulfilled' ? rq.value?.items || [] : null };
    usageError = u.status === 'rejected' ? K().explain(u.reason) : '';
    if (location.hash === '#usage') renderUsage();
  }
  function renderUsage() {
    const { node, put, atoms, when, orgName, serviceName, gate, book } = K();

    const ctx = book()?.context, tenant = ctx?.activeTenantRef;
    const key = JSON.stringify([ctx?.userId, tenant]);
    if (scopeKey !== key) { resetUsage(); scopeKey = key; }
    if (!tenant) return put(loadingCard(ctx ? '请先在 User Hub 选择组织。' : '正在确认当前组织…'));
    if (usage == null && !usageError) { put(loadingCard('正在读取用量…')); return loadUsage(); }
    const scale = scaleOf('CREDITS');
    const rows = (usage || []).filter(x => (x.tenantRef ?? x.tenant_ref ?? tenant) === tenant);
    const byService = new Map();
    for (const x of rows) {
      const k = x.serviceRef + '|' + x.meterCode, t = byService.get(k) || { service: x.serviceRef, meter: x.meterCode, qty: 0, credits: 0n, n: 0 };
      t.qty += Number(x.ratedQuantity ?? x.sourceQuantity ?? 0);
      if (x.status === 'settled') {
        if (!/^\d+$/.test(String(x.creditsAmount)) || (typeof x.creditsAmount === 'number' && !Number.isSafeInteger(x.creditsAmount))) t.unknown = true;
        else t.credits += BigInt(x.creditsAmount);
      }
      t.n++; byService.set(k, t);
    }
    const scoped = (items) => (items || []).filter((x) => x.tenant_ref === tenant);
    const allocations = scoped(resources?.allocations).filter(x => x.opencost);
    const windowPick = node('select', { 'aria-label': '资源用量区间', on: { change: (e) => { usageWindow = Number(e.target.value); usageError = ''; usage = null; renderUsage(); } } },
      [[1, '最近 1 小时'], [24, '最近 24 小时'], [168, '最近 7 天']].map(([v, t]) => { const o = node('option', { value: String(v), text: t }); o.selected = v === usageWindow; return o; }));
    put(
      node('div', { class: 'toolbar' }, node('span', { class: 'muted', text: `${tenant ? orgName(tenant) : '当前组织'} · 切换组织请到 User Hub` }), node('span', { class: 'grow' }),
        node('button', { type: 'button', on: { click: () => { usageError = ''; usage = null; renderUsage(); } } }, '↻ 刷新')),
      flowPanel(tenant, scoped(resources?.usage), scoped(resources?.quotas), windowPick),
      resources?.quotas == null ? node('p', { class: 'muted', text: '暂时无法读取配额观测。' }) : null,
      node('h3', { text: '服务结算' }),
      node('p', { class: 'muted', text: '以下为账单接口返回的记录，不受上方资源区间影响。仅汇总已结算的 Credits，退款和待计价记录请查看明细。' }),
      usageError ? gate('暂时读不到用量', usageError, () => { usage = null; usageError = ''; renderUsage(); }) : null,

      byService.size ? table(['服务', '计量接口', '记录数', '计量数量', '已结算 Credits'], [...byService.values()].map((t) => node('tr', {},
        td('服务', node('b', { text: serviceName(t.service) }), node('code', { text: t.service })), td('计量接口', node('code', { text: t.meter })),
        td('记录数', String(t.n)), td('计量数量', t.qty.toLocaleString('en-US')), td('已结算 Credits', t.unknown ? '待核对' : atoms(t.credits.toString(), scale)))))
        : usageError ? null : node('div', { class: 'card empty', text: '当前组织还没有计量用量。' }),
      rows.length ? [node('h3', { text: `最近记录（${Math.min(rows.length, 50)} / ${rows.length}）` }),
        table(['时段', '服务', '计量接口', '原始数量', '计价数量', 'Credits', '状态'], rows.slice(0, 50).map((x) => node('tr', {},
          td('时段', when(x.periodStart), node('small', { text: '至 ' + when(x.periodEnd) })), td('服务', node('code', { text: x.serviceRef })), td('计量接口', node('code', { text: x.meterCode })),
          td('原始数量', String(x.sourceQuantity ?? '—')), td('计价数量', String(x.ratedQuantity ?? '—')), td('Credits', atoms(x.creditsAmount, scale)),
          td('状态', node('span', { class: 'pill ' + (x.status === 'settled' ? 'ok' : 'muted'), text: stateText(x.status) })))))] : null,
      node('h3', { text: 'OpenCost · 命名空间分摊' }),
      allocations.length ? table(['命名空间', 'CPU 核时', '内存字节时', '存储字节时', '截至'], allocations.map(({ namespace, opencost: x }) =>
        node('tr', {}, td('命名空间', namespace), td('CPU 核时', x.cpuCoreHours ?? '—'),
          td('内存字节时', x.ramByteHours ?? '—'), td('存储字节时', x.pvByteHours ?? '—'), td('截至', when(x.end)))))
        : node('p', { class: 'muted', text: '暂无匹配的分摊数据，成本未知。' }),
      node('h3', { text: '全部资源用量' }),
      resources?.usage == null ? node('p', { class: 'muted', text: '资源用量暂时读不到。' }) : scoped(resources.usage).length
        ? table(['资源', '指标', '用量', '单位'], scoped(resources.usage).map((x) => node('tr', {}, td('资源', node('code', { text: x.resource_ref })), td('指标', x.meter), td('用量', String(x.quantity)), td('单位', x.measurement_unit))))
        : node('div', { class: 'card empty', text: '此区间暂无已确认的资源用量。' }),
      resources?.quotas && scoped(resources.quotas).length ? [node('h3', { text: '资源配额观测' }),
        table(['资源', '指标', '已用', '配额', '单位', '采样时间'], scoped(resources.quotas).map((x) => node('tr', {},
          td('资源', node('code', { text: x.resource_ref })), td('指标', x.meter), td('已用', String(x.used)), td('配额', String(x.capacity)), td('单位', x.measurement_unit), td('采样时间', when(x.observed_at)))))] : null,
      node('p', { class: 'note', text: '资源观测与 OpenCost 分摊仅供核对，不直接扣款。不同单位单独列示。' }));
  }

  // Quotas: there is no "list my quotas" interface yet, so this browser remembers the quotas it
  // created or looked up, and any quota can be opened by its ID.
  const quotaCache = new Map();
  // book_quotas (identity-gitops#514) lists every quota of the active organization. Until its
  // migration is applied it answers 404, and the page falls back to the quotas this browser knows.
  let directory = undefined, directoryState = 'active', directoryOrg = '';
  async function loadDirectory() {
    directory = null; directoryOrg = K().book()?.context?.activeTenantRef || '';
    try {
      const d = await ledgerRpc('book_quotas', { p_scope: 'organization', p_filter: directoryState === 'all' ? {} : { state: directoryState }, p_cursor: null, p_limit: 200 });
      directory = Array.isArray(d?.items) ? d : false;
    } catch (error) { directory = false; }
    if (location.hash === '#usage/quotas') renderQuotas();
  }
  function renderDirectory() {
    const { node, put, atoms, when } = K();
    const sides = { consumer: '我方消费', provider: '我方提供', distributor: '平台' };
    const statePick = node('select', { 'aria-label': '配额状态', on: { change: (e) => { directoryState = e.target.value; directory = undefined; renderQuotas(); } } },
      [['active', '生效中'], ['expired', '已到期未关闭'], ['closed', '已关闭'], ['all', '全部']].map(([v, t]) => { const o = node('option', { value: v, text: t }); o.selected = v === directoryState; return o; }));
    const rows = directory.items.map((q) => {
      const open = () => { location.hash = 'usage/quotas/' + q.id; };
      return node('tr', { tabindex: '0', on: { click: open, keydown: (e) => { if (e.key === 'Enter') open(); } } },
        td('配额', node('b', { text: q.model?.name ? `${q.model.name} ${q.model.revision || ''}` : q.resourceRef }), node('code', { text: q.id })),
        td('方向', sides[q.side] || q.side),
        td('状态', node('span', { class: 'pill ' + ((q.state || q.status) === 'active' ? 'ok' : 'muted'), text: { active: '生效中', expired: '已到期', closed: '已关闭' }[q.state || q.status] || q.state || q.status })),
        td('已用 / 容量', `${q.consumed} / ${q.capacity}`, node('small', { text: q.model?.measurementUnit || '' })),
        td('预算 / 已结算', `${atoms(q.budget, q.scale ?? 0)} / ${atoms(q.settled, q.scale ?? 0)}`, node('small', { text: q.unit })),
        td('到期', when(q.endsAt)));
    });
    put(node('div', { class: 'toolbar' }, node('span', { class: 'muted', text: `当前组织可见的配额，共 ${directory.count ?? directory.items.length} 个` }), node('span', { class: 'grow' }), statePick,
        node('button', { type: 'button', on: { click: () => { directory = undefined; renderQuotas(); } } }, '↻ 刷新')),
      rows.length ? table(['配额', '方向', '状态', '已用 / 容量', '预算 / 已结算', '到期'], rows) : node('div', { class: 'card empty', text: '没有符合条件的配额。' }),
      directory.next ? node('p', { class: 'note', text: '只显示最新的 200 个。' }) : null,
      node('p', { class: 'note', text: '「我方消费」是本组织钱包出预算的配额，「我方提供」是别的组织用本组织计量模型建立的配额。点一行查看详情、对账或关闭。' }));
  }
  async function readQuota(id) { const q = await ledgerRpc('bifurcate_quota_read', { p_quota: id }); quotaCache.set(id, q); return q; }
  function renderQuotas() {
    if (directory && directoryOrg !== (K().book()?.context?.activeTenantRef || '')) directory = undefined;
    if (directory === undefined) { K().put(loadingCard('正在读取配额…')); return loadDirectory(); }
    if (directory) return renderDirectory();
    const { node, put, atoms, when } = K();
    const list = known();
    const input = node('input', { type: 'text', placeholder: '配额 ID（UUID）', 'aria-label': '配额 ID', pattern: '[0-9a-fA-F-]{36}', required: true });
    const lookup = node('form', { class: 'toolbar', on: { submit: (e) => { e.preventDefault(); const id = input.value.trim().toLowerCase(); if (/^[0-9a-f-]{36}$/.test(id)) location.hash = 'usage/quotas/' + id; } } },
      input, node('button', { type: 'submit' }, '打开配额'));
    const rows = list.map((k) => {
      const q = quotaCache.get(k.id), scale = q ? scaleOf(q.credit_unit) : 0;
      const open = () => { location.hash = 'usage/quotas/' + k.id; };
      return node('tr', { tabindex: '0', on: { click: open, keydown: (e) => { if (e.key === 'Enter') open(); } } },
        td('配额', node('b', { text: q?.resource_ref || k.label || '配额' }), node('code', { text: k.id })),
        td('状态', q ? node('span', { class: 'pill ' + (q.state === 'active' ? 'ok' : 'muted'), text: q.state === 'active' ? '生效中' : q.state === 'closed' ? '已关闭' : q.state }) : node('small', { text: '读取中…' })),
        td('已用 / 容量', q ? `${q.consumed} / ${q.capacity}` : '—'),
        td('预算', q ? `${atoms(q.budget_atoms, scale)} ${q.credit_unit}` : '—'),
        td('有效期', q ? when(q.ends_at) : '—'));
    });
    put(lookup,
      list.length ? table(['配额', '状态', '已用 / 容量', '预算', '到期'], rows) : node('div', { class: 'card empty', text: '这个浏览器还没有记住任何配额。在计量模型的配置链接建立配额后会出现在这里，也可以在上面输入配额 ID 打开。' }),
      node('p', { class: 'note', text: '配额是组织为某个公开计量模型预留的 Credits 预算与用量上限。列出全部配额的接口（book_quotas）还没上线，这里先列出本浏览器建立或打开过的配额。' }));
    for (const k of list) if (!quotaCache.has(k.id)) readQuota(k.id).then(() => { if (location.hash === '#usage/quotas') renderQuotas(); }, () => {});
  }
  async function openQuota(id) {
    const { node, sheet, closeButton, atoms, when, explain, activeRole } = K();
    const head = node('header', {}, node('div', {}, node('h2', { id: 'sheet-title', text: '计量配额' }), node('code', { text: id })), closeButton());
    const body = node('div', {}, node('p', { class: 'muted', text: '正在读取配额…' }));
    if (sheet.dataset.ref !== 'quota:' + id || !sheet.open) { sheet.replaceChildren(head, body); sheet.dataset.ref = 'quota:' + id; if (!sheet.open) sheet.showModal(); } else return;
    const draw = async (message = '', tone = '') => {
      let q;
      try { q = await readQuota(id); const fresh = !known().some((k) => k.id === id); remember(id, q.resource_ref); if (fresh) renderQuotas(); } catch (error) { body.replaceChildren(node('p', { text: explain(error) }), node('button', { type: 'button', on: { click: () => { forget(id); sheet.close(); } } }, '从列表移除')); return; }
      const scale = scaleOf(q.credit_unit), money = (v) => atoms(v, scale) + ' ' + q.credit_unit;
      const result = node('div', {});
      const reconcile = node('button', { type: 'button', on: { click: async () => {
        reconcile.disabled = true;
        try {
          const c = await ledgerRpc('bifurcate_quota_reconcile', { p_quota: id });
          result.replaceChildren(node('p', { class: 'open-msg ' + (c.balanced ? 'ok' : 'warn'), text: c.balanced ? '对账一致：托管余额与计量记录相符。' : '对账不一致，请核对下面的差额。' }),
            node('dl', { class: 'facts' }, [['托管余额（账本）', money(c.ledger_escrow_atoms)], ['应有托管余额', money(c.expected_escrow_atoms)], ['托管差额', money(c.escrow_difference)],
              ['用量差额', String(c.quantity_difference)], ['已计费差额', money(c.committed_difference)], ['已结算差额', money(c.settled_difference)]].map(([k, v]) => [node('dt', { text: k }), node('dd', { text: v })])));
        } catch (error) { result.replaceChildren(node('p', { class: 'open-msg warn', text: explain(error) })); }
        finally { reconcile.disabled = false; }
      } } }, '对账');
      const canClose = q.state === 'active' && ['owner', 'admin', 'billing'].includes(activeRole());
      const close = node('button', { type: 'button', class: 'danger', on: { click: async () => {
        if (close.dataset.armed !== '1') { close.dataset.armed = '1'; close.textContent = `确认关闭：释放 ${money(BigInt(q.budget_atoms) - BigInt(q.settled_atoms))}`; return; }
        close.disabled = true;
        try { await ledgerRpc('bifurcate_quota_close', { p_quota: id }); draw('配额已关闭，未用预算已释放回钱包。', 'ok'); }
        catch (error) { draw(explain(error), 'warn'); }
      } } }, '关闭配额');
      body.replaceChildren(...[
        message ? node('p', { class: 'open-msg ' + tone, role: 'status', text: message }) : null,
        node('div', { class: 'row' }, node('span', { class: 'pill ' + (q.state === 'active' ? 'ok' : 'muted'), text: q.state === 'active' ? '生效中' : q.state === 'closed' ? '已关闭' : q.state })),
        node('dl', { class: 'facts' }, [['资源', q.resource_ref], ['计量模型', q.model_id], ['付款钱包', q.consumer_account], ['生效', when(q.starts_at) + ' 至 ' + when(q.ends_at)],
          ['已用 / 容量', `${q.consumed} / ${q.capacity}（剩余 ${q.available_quantity}）`], ['预算', money(q.budget_atoms)], ['已计费', money(q.committed_atoms)],
          ['已结算', money(q.settled_atoms)], ['已释放', money(q.released_atoms ?? 0)], ['托管余额', money(q.escrow_balance)], ['平台费率', ((q.fee_basis_points ?? 0) / 100) + '%'],
          ['允许提供方上报', q.allow_provider ? '是' : '否']].map(([k, v]) => [node('dt', { text: k }), node('dd', { text: String(v ?? '—') })])),
        node('div', { class: 'row' }, reconcile, canClose ? close : null),
        result,
        node('p', { class: 'note', text: q.state === 'active' ? '关闭前须先结算全部计量记录；关闭后把「预算 − 已结算」释放回付款钱包，配额不能再记录用量。' : '配额已关闭。' })].filter(Boolean));
    };
    draw();
  }

  function renderModels() {
    const { node, put, orgName, book } = K();
    const b = book();
    if (!b) return put(loadingCard('正在读取账本…'));
    const models = (b.services || []).filter((s) => /^app:[0-9a-f-]{36}$/i.test(s.ref));
    put(
      node('div', { class: 'toolbar' }, node('span', { class: 'muted', text: '本组织在 Bifurcate 发布的公开计量模型。其他组织通过配置链接为它建立配额。' }), node('span', { class: 'grow' }),
        node('a', { class: 'ghost', href: '#bifurcate' }, '＋ 发布计量模型')),
      models.length ? table(['模型', '组织', '健康', '配置链接'], models.map((m) => node('tr', {},
        td('模型', node('b', { text: m.name || m.ref }), node('code', { text: m.ref })), td('组织', orgName(m.org)),
        td('健康', node('span', { class: 'pill ' + (m.healthy === false ? 'warn' : 'ok'), text: m.healthy === false ? '健康待确认' : '正常' })),
        td('配置链接', node('a', { class: 'ui-link', href: '#bifurcate/' + m.ref.slice(4) }, '建立配额 ›')))))
        : node('div', { class: 'card empty', text: '你所在的组织还没有发布计量模型。' }),
      node('p', { class: 'note', text: '计量模型把一种资源用量（如调用次数、GPU 秒）定价为 Credits；消费组织建立配额时预留预算，用量结算后按平台费率分给发布方和平台。' }));
  }

  // ===================== 发布管理 =====================
  let ctxBff = undefined, ctxLoading = false, ctxError = '', earnings = null, earnError = '', extRes = null, extError = '';
  // access follows the BFF's stage rules; grants are the person's own project permissions.
  let access = publishAccess(null, null), grantError = '';
  const isOperator = () => !!ctxBff?.memberships?.some((m) => m.tenantRef === ctxBff.activeTenantRef && ['admin', 'operator'].includes(m.role));
  async function loadContext() {
    if (ctxBff !== undefined || ctxLoading) return;
    ctxLoading = true;
    try {
      // The BFF's own context carries the Catalog role it enforces (billing_wallets' context does not).
      const d = await catalogApi('getContext');
      ctxBff = d; ctxError = grantError = '';
      let organizations = null;
      if (d.memberships?.some((m) => m.role === 'operator')) {
        try { organizations = (await ledgerRpc('identity_center')).organizations; }
        catch (error) { grantError = K().explain(error); }
      }
      access = publishAccess(d, organizations);
    }
    catch (error) { ctxBff = null; access = publishAccess(null, null); ctxError = K().explain(error); }
    ctxLoading = false;
    if (location.hash.startsWith('#publish')) K().render();
  }
  window.addEventListener('catalog-session-change', () => { ctxBff = undefined; earnings = extRes = null; earnError = extError = ''; });

  const publishPage = {
    sections: (r) => [['#publish', '我的服务', ''], ['#publish/earnings', '收入', 'earnings'], ['#publish/resources', '外援资源', 'resources']]
      .map(([href, label, sec]) => ({ href, label, on: (r.section || '') === sec || (sec === '' && ['new', 'service'].includes(r.section)) })),
    render(r) {
      if (ctxBff === undefined || ctxLoading) { K().put(loadingCard('正在核对你在当前组织的角色…')); return loadContext(); }
      if (r.section === 'earnings') { if (K().sheet.open) K().sheet.close(); return renderEarnings(); }
      if (r.section === 'resources') { if (K().sheet.open) K().sheet.close(); return renderResources(); }
      renderMine();
      if (r.section === 'new') openRegister();
      else if (r.section === 'service' && r.id && K().services()) openEditor(r.id);
      else if (K().sheet.open) K().sheet.close();
    },
    closed: (r) => { if (r.section === 'new' || r.section === 'service') history.replaceState(null, '', '#publish'); },
  };

  function roleNote() {
    const { node } = K();
    if (!ctxBff) return node('p', { class: 'open-msg warn', text: '管理接口暂时连不上（' + ctxError + '）。下面的列表来自服务目录，修改操作可能失败。' });
    return node('p', { class: 'muted', text: `当前组织 ${ownerName(access.active)} · 你的 Catalog 角色 ${access.role(access.active) || '无'}`
      + (access.role(access.active) === 'admin' ? '' : ' · 登记、定价、接口和发布需要组织的 admin，或由管理员在 User Hub 按项目授权。')
      + (grantError ? ` · 项目授权暂时读不到（${grantError}），获授权的操作可能没有显示。` : '') });
  }

  // The BFF context names every membership, also before the wallet context has loaded.
  const ownerName = (org) => ctxBff?.memberships?.find((m) => m.tenantRef === org)?.displayName || K().orgName(org);

  // can_manage marks the active organization's services; a viewer sees them without editing.
  const manageable = (s) => s.can_manage || access.any(s.owner_tenant_ref, s.service_ref);

  function renderMine() {
    const { node, put, services, status, lifecycles, modes, when } = K();
    const all = services();
    if (!all) return put(loadingCard('正在读取服务目录…'));
    const mine = all.filter(manageable);
    put(
      node('div', { class: 'toolbar' }, roleNote(), node('span', { class: 'grow' }),
        access.owners().length ? node('a', { class: 'ghost primary-ghost', href: '#publish/new' }, '＋ 登记服务') : null),
      mine.length ? table(['服务', '生命周期', '价格', '接口操作', '下一步'], mine.map((s) => {
        const [tone, label] = status(s), open = () => { location.hash = 'publish/service/' + encodeURIComponent(s.service_ref); };
        const next = !s.price ? '发布价格' : s.lifecycle !== 'published' ? '发布上架' : !s.provider_healthy ? '等待健康检查' : !(s.interfaces || []).length ? '登记接口操作' : '—';
        return node('tr', { tabindex: '0', on: { click: open, keydown: (e) => { if (e.key === 'Enter') open(); } } },
          td('服务', node('div', { class: 'svc' }, K().glyph(s.service_ref), node('div', {}, node('b', { text: s.name || s.service_ref }), node('code', { text: s.service_ref })))),
          td('生命周期', node('span', { class: 'pill ' + tone, text: label }), node('small', { text: ownerName(s.owner_tenant_ref) })),
          td('价格', s.price ? `v${s.price.version}` : '未发布', node('small', { text: modes[s.pricing_mode] || s.pricing_mode })),
          td('接口操作', String((s.interfaces || []).length)),
          td('下一步', next));
      })) : node('div', { class: 'card empty', text: '你所在的组织还没有可管理的服务。' + (access.owners().length ? '点「登记服务」开始。' : '') }),
      node('p', { class: 'note', text: '流程：登记（草稿）→ 发布价格版本 → 声明依赖和接口操作 → 健康校验通过后发布。价格版本不可修改，新版本只对之后的订单生效。' }));
  }

  // A small form helper: fields → labelled inputs, submit → handler with a status line.
  function form(fields, submitLabel, handler, extra = []) {
    const { node } = K();
    const msg = node('p', { class: 'open-msg', role: 'status', hidden: true });
    const inputs = {};
    const el = node('form', { class: 'op-form', on: { submit: async (e) => {
      e.preventDefault();
      const btn = el.querySelector('button[type=submit]'); btn.disabled = true; msg.hidden = false; msg.className = 'open-msg'; msg.textContent = '正在提交…';
      try { const text = await handler(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.type === 'checkbox' ? i.checked : i.value.trim()]))); msg.className = 'open-msg ok'; msg.textContent = text || '已保存。'; }
      catch (error) { msg.className = 'open-msg warn'; msg.textContent = error.local || K().explain(error); }
      finally { btn.disabled = false; }
    } } },
    fields.map(([name, label, opts = {}]) => {
      const input = opts.options ? node('select', { name }, opts.options.map(([v, t]) => { const o = node('option', { value: v, text: t }); o.selected = v === opts.value; return o; }))
        : opts.area ? node('textarea', { name, rows: String(opts.rows || 3), placeholder: opts.placeholder || '' }) : node('input', { name, type: opts.type || 'text', placeholder: opts.placeholder || '', required: opts.required || null, pattern: opts.pattern || null });
      if (opts.value != null && !opts.options) input.value = opts.value;
      inputs[name] = input;
      return node('label', { class: 'op-field' + (opts.wide ? ' wide' : '') }, node('span', { text: label }), input, opts.hint ? node('small', { text: opts.hint }) : null);
    }), extra, node('div', { class: 'row' }, node('button', { type: 'submit', class: 'primary' }, submitLabel)), msg);
    return el;
  }
  const local = (text) => Object.assign(Error(text), { local: text });
  const toMinor = (text) => { if (!/^\d+(\.\d{1,2})?$/.test(text)) throw local('金额请写成人民币元，最多两位小数，例如 12.50。'); const [a, b = ''] = text.split('.'); return Number(BigInt(a) * 100n + BigInt((b + '00').slice(0, 2))); };
  const mode = [['fixed', '固定价'], ['metered', '按量'], ['fixed_and_metered', '固定价＋按量']];

  function attachSignals(sheet, rows, pricing) {
    const { node } = K();
    const list = node('ul', { 'aria-live': 'polite' });
    const panel = node('section', { class: 'card wide' },
      node('h3', { text: 'Siren · 可观测性建议' }), list,
      node('p', { class: 'note', text: '以上为接入建议。指标、日志与调用链可通过 OTLP 上报，实际可用性需在当前组织核验。请勿将账号、原始路径或请求编号用作指标标签。' }));
    const endpoint = sheet.querySelector('[name=endpointRef]');
    const price = sheet.querySelector('[name=pricingMode]');
    function update() {
      const operations = rows ? [...rows.children].map(row => ({
        method: row.querySelector('select').value, path: row.querySelector('[name=path]').value.trim()
      })) : [];
      const hints = serviceSignals(endpoint?.value.trim() || '', operations, price?.value || pricing);
      list.replaceChildren(...hints.map(text => node('li', { text })));
    }
    if (rows) {
      rows.closest('form').append(panel);
      rows.addEventListener('input', update);
      rows.closest('form').addEventListener('click', () => queueMicrotask(update));
    } else {
      endpoint.closest('label').after(panel);
    }
    endpoint?.addEventListener('input', update);
    price?.addEventListener('change', update);
    update();
  }

  function openRegister() {
    const { node, sheet, closeButton, reload } = K();
    if (sheet.dataset.ref === 'register' && sheet.open) return;
    sheet.dataset.ref = 'register';
    const owners = access.owners(), first = owners[0];
    const example = (org) => { const p = access.registerProjects(org); return p.length ? `${org}/${p[0]}/my-service` : `${org}/my-service.v1`; };
    const refHint = (org) => {
      const p = access.registerProjects(org);
      return '全局唯一，登记后不能修改。' + (p.length ? `你在这个组织可登记的项目：${p.join('、')}，编号写成 ${org}/项目/服务。` : org !== access.active ? `须以 ${org}/ 开头。` : '');
    };
    sheet.replaceChildren(node('header', {}, node('div', {}, node('h2', { id: 'sheet-title', text: '登记服务' }), node('code', { text: owners.length === 1 ? '签发组织 ' + ownerName(first) : '' })), closeButton()),
      owners.length ? form([
        ...(owners.length > 1 ? [['owner', '签发组织', { options: owners.map((o) => [o, ownerName(o) + (o === access.active ? '（当前）' : '')]), value: first, wide: true, hint: '只影响这次登记，不会切换你的当前组织。' }]] : []),
        ['serviceRef', '服务编号', { required: true, placeholder: example(first), hint: refHint(first) }],
        ['name', '名称', { required: true }],
        ['description', '说明', { area: true, wide: true }],
        ['endpointRef', '交付端点', { required: true, placeholder: 'https://… 或 finops:…', wide: true }],
        ['pricingMode', '计价模式', { options: mode, value: 'fixed' }],
      ], '登记为草稿', async (v) => {
        const { owner = first, ...body } = v, ownerTenantRef = access.owner(owner);
        if (!access.can('register', owner, v.serviceRef)) throw local(`你不能在 ${ownerName(owner)} 登记 ${v.serviceRef}。${refHint(owner)}`);
        await catalogApi('registerService', { body: ownerTenantRef ? { ...body, ownerTenantRef } : body });
        await reload();
        setTimeout(() => { location.hash = 'publish/service/' + encodeURIComponent(v.serviceRef); }, 600);
        return '已登记。接下来发布价格版本。';
      }) : node('p', { text: '登记服务需要组织的 admin，或由管理员在 User Hub 授予项目的登记权限。' }));
    sheet.querySelector('[name=owner]')?.addEventListener('change', (e) => {
      const ref = sheet.querySelector('[name=serviceRef]');
      ref.placeholder = example(e.target.value); ref.closest('label').querySelector('small').textContent = refHint(e.target.value);
    });
    if (owners.length) attachSignals(sheet);
    if (!sheet.open) sheet.showModal();
  }

  function openEditor(ref) {
    const { node, sheet, closeButton, services, status, lifecycles, modes, reload, yuan, when } = K();
    if (sheet.dataset.ref === 'edit:' + ref && sheet.open) return;
    const s = services().find((x) => x.service_ref === ref);
    sheet.dataset.ref = 'edit:' + ref;
    if (!s || !manageable(s)) {
      sheet.replaceChildren(node('header', {}, node('h2', { id: 'sheet-title', text: '不能管理这个服务' }), closeButton()), node('p', { text: `${ref} 不在你可管理的服务里。` }));
      if (!sheet.open) sheet.showModal(); return;
    }
    const after = async (text) => { await reload(); delete sheet.dataset.ref; if (location.hash === '#publish/service/' + encodeURIComponent(ref)) openEditor(ref); return text; };
    const params = { serviceRef: ref }, org = s.owner_tenant_ref, query = { ownerTenantRef: access.owner(org) };
    const [tone, label] = status(s), can = (stage) => access.can(stage, org, ref);
    const deny = (stage) => node('p', { class: 'muted', text: stage === 'details'
      ? (access.role(org) === 'admin' ? `先在 User Hub 把当前组织切换到 ${ownerName(org)}，才能修改这一项。` : '只有签发组织的 admin 能修改。')
      : access.role(org) === 'operator' && ref.split('/').length === 3 ? `需要签发组织的 admin，或项目授权 catalog/${ref.split('/').slice(0, 2).join('/')}/${stage}（operator）。` : '只有签发组织的 admin 能修改。' });

    // Price: one fixed amount and/or metered rows, as the pricing mode requires.
    const compRows = node('tbody', {});
    const addComp = (c = {}) => compRows.append(node('tr', {}, ['meter_code', 'display_unit', 'bundle_quantity', 'amount'].map((k) => node('td', {},
      node('input', { name: k, 'aria-label': k, placeholder: { meter_code: 'successful_calls', display_unit: 'call', bundle_quantity: '1', amount: '0.01' }[k],
        value: k === 'amount' ? (c.amount_minor != null ? (Number(c.amount_minor) / 100).toFixed(2) : '') : c[k] ?? '' }))),
      node('td', {}, node('button', { type: 'button', 'aria-label': '删除这一行', on: { click: (e) => e.target.closest('tr').remove() } }, '✕'))));
    (s.price?.components || []).forEach(addComp);
    if (s.pricing_mode !== 'fixed' && !compRows.children.length) addComp();
    const compTable = s.pricing_mode === 'fixed' ? null : node('div', {}, node('div', { class: 'card table-card' }, node('table', { class: 'edit-table' },
      node('thead', {}, node('tr', {}, ['计量接口', '显示单位', '每包数量', '单价（元）', ''].map((h) => node('th', { text: h })))), compRows)),
      node('button', { type: 'button', class: 'sm', on: { click: () => addComp() } }, '＋ 计量项'));
    const today = new Date().toISOString().slice(0, 10);

    // Interfaces: replaced as a whole.
    const opRows = node('tbody', {});
    const addOp = (o = {}) => opRows.append(node('tr', {},
      node('td', {}, node('select', { name: 'method', 'aria-label': '方法' }, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => { const x = node('option', { value: m, text: m }); x.selected = m === (o.method || 'GET'); return x; }))),
      node('td', {}, node('input', { name: 'path', 'aria-label': '路径', placeholder: '/v1/things/{id}', value: o.path || '' })),
      node('td', {}, node('input', { name: 'summary', 'aria-label': '说明', placeholder: '一句话说明', value: o.summary || '' })),
      node('td', {}, node('button', { type: 'button', 'aria-label': '删除这一行', on: { click: (e) => e.target.closest('tr').remove() } }, '✕'))));
    (s.interfaces || []).forEach(addOp);
    if (!opRows.children.length) addOp();

    const others = services().filter((x) => x.service_ref !== ref);
    sheet.replaceChildren(
      node('header', {}, node('div', {}, node('h2', { id: 'sheet-title', text: s.name || ref }), node('code', { text: ref })), closeButton()),
      node('div', { class: 'row' }, node('span', { class: 'pill ' + (tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : 'muted'), text: label }),
        node('span', { class: 'pill muted', text: s.price ? `价格 v${s.price.version}` : '未发布价格' }), node('a', { class: 'pill muted', href: '#services/' + encodeURIComponent(ref) }, '在目录中查看')),
      desktopControls(s, access, node),
      node('nav', { class: 'edit-steps', 'aria-label': '发布步骤' }, ['基本信息', '价格', '依赖', '接口操作', '发布'].map((t, i) => node('a', { href: '#edit-' + i, on: { click: (e) => { e.preventDefault(); sheet.querySelector('#edit-' + i)?.scrollIntoView({ behavior: 'smooth' }); } } }, `${i + 1}. ${t}`))),

      node('h3', { id: 'edit-0', text: '1. 基本信息' }),
      can('details') ? form([
        ['name', '名称', { value: s.name || '' }],
        ['description', '说明', { area: true, wide: true, value: s.description || '' }],
        ['endpointRef', '交付端点', { wide: true, value: s.endpoint_ref || '' }],
        ['pricingMode', '计价模式', { options: mode, value: s.pricing_mode }],
        ['lifecycle', '保存后状态', { options: [['paused', '已暂停'], ['retired', '已下架']], value: s.lifecycle === 'retired' ? 'retired' : 'paused', hint: '修改信息会让服务先暂停（或下架）；改完后在第 5 步重新发布。' }],
      ], '保存', async (v) => { await catalogApi('updateService', { params, body: v }); return after('已保存，服务处于' + (lifecycles[v.lifecycle] || v.lifecycle) + '状态。'); }) : deny('details'),

      node('h3', { id: 'edit-1', text: '2. 价格版本' }),
      s.price ? node('p', { class: 'note', text: `当前 v${s.price.version} · ${when(s.price.effective_at)} 生效` + (s.price.fixed_amount_minor != null ? ` · 固定价 ${yuan(s.price.fixed_amount_minor)}` : '') + ((s.price.components || []).length ? ` · ${(s.price.components || []).length} 个计量项` : '') }) : '',
      can('price') ? form([
        ...(s.pricing_mode === 'metered' ? [] : [['fixed', '固定价（元）', { placeholder: s.pricing_mode === 'fixed' ? '免费软件填 0' : '例如 99.00', value: s.price?.fixed_amount_minor != null ? (Number(s.price.fixed_amount_minor) / 100).toFixed(2) : '' }]]),
        ['sourceRef', '价格来源', { value: `catalog/${ref}/${today}`, wide: true, hint: '说明这版价格的依据，例如定价文档或审批编号。' }],
      ], '发布新价格版本', async (v) => {
        const components = [...compRows.children].map((tr) => Object.fromEntries([...tr.querySelectorAll('input')].map((i) => [i.name, i.value.trim()]))).filter((c) => c.meter_code || c.amount)
          .map((c) => { if (!/^[a-z][a-z0-9_]{1,63}$/.test(c.meter_code) || !c.display_unit || !(Number(c.bundle_quantity) > 0)) throw local('每个计量项都要填计量接口（小写字母开头，只含小写字母、数字和下划线）、显示单位和正数的每包数量。'); return { meter_code: c.meter_code, display_unit: c.display_unit, bundle_quantity: Number(c.bundle_quantity), amount_minor: toMinor(c.amount) }; });
        const body = { sourceRef: v.sourceRef, components, fixedAmountMinor: v.fixed ? toMinor(v.fixed) : null };
        await catalogApi('publishServicePrice', { params, query, body });
        return after('新价格版本已发布，只对之后的订单生效。');
      }, [compTable]) : deny('price'),

      node('h3', { id: 'edit-2', text: '3. 依赖' }),
      can('details') ? form([
        ['dependencyServiceRef', '依赖的服务', { options: others.map((x) => [x.service_ref, `${x.name || x.service_ref}（${x.service_ref}）`]) }],
        ['relationship', '关系', { options: [['requires', 'requires · 必需，计入报价'], ['bundles', 'bundles · 捆绑，计入报价'], ['recommends', 'recommends · 推荐，不计入']] }],
      ], '声明依赖', async (v) => { await catalogApi('putServiceDependency', { params, body: v }); return after('依赖已声明。开通时 requires / bundles 的服务一起冻结价格。'); }) : deny('details'),

      node('h3', { id: 'edit-3', text: '4. 接口操作' }),
      can('interfaces') ? form([['source', '完整契约地址（可选）', { wide: true, placeholder: 'https://…/openapi.yaml', value: s.interface_source || '' }]], '保存接口操作', async (v) => {
        const interfaces = [...opRows.children].map((tr) => ({ method: tr.querySelector('select').value, path: tr.querySelector('[name=path]').value.trim(), summary: tr.querySelector('[name=summary]').value.trim() }))
          .filter((o) => o.path).map((o) => { if (!/^\/[A-Za-z0-9._~{}:/-]{0,255}$/.test(o.path)) throw local(`路径 ${o.path} 不合格：须以 / 开头，只含字母、数字和 . _ ~ { } : / -。`); return o.summary ? o : { method: o.method, path: o.path }; });
        if (v.source && !/^https:\/\/\S+$/.test(v.source)) throw local('契约地址须以 https:// 开头。');
        await catalogApi('setServiceInterfaces', { params, query, body: { interfaces, source: v.source } });
        return after(`已保存 ${interfaces.length} 个接口操作。`);
      }, [node('div', { class: 'card table-card' }, node('table', { class: 'edit-table' }, node('thead', {}, node('tr', {}, ['方法', '路径', '说明', ''].map((h) => node('th', { text: h })))), opRows)),
        node('button', { type: 'button', class: 'sm', on: { click: () => addOp() } }, '＋ 接口操作')]) : deny('interfaces'),

      node('h3', { id: 'edit-4', text: '5. 发布' }),
      node('p', { class: 'note', text: '发布时服务端核对价格与计价模式一致，并检查交付端点健康；通过后服务出现在其他组织的目录里，可以开通。' }),
      can('publish') ? form([['namespace', '工作负载命名空间', { hint: '原生工作负载请填写部署时的命名空间，其余服务留空。' }]], s.lifecycle === 'published' ? '重新发布' : '健康校验并发布', async (v) => { await catalogApi('publishService', { params, query, body: v.namespace ? { namespace: v.namespace } : {} }); return after('已发布。'); }) : deny('publish'));
    if (can('interfaces')) attachSignals(sheet, opRows, s.pricing_mode);
    if (!sheet.open) { sheet.showModal(); sheet.scrollTop = 0; }
  }

  async function renderEarnings() {
    const { node, put, atoms, when, gate, serviceName } = K();
    if (earnings == null && !earnError) {
      put(loadingCard('正在读取收入…'));
      try { earnings = await ledgerRpc('catalog_earnings'); earnError = ''; } catch (error) { earnError = K().explain(error); }
      if (location.hash === '#publish/earnings') renderEarnings();
      return;
    }
    if (earnError) return put(gate('暂时读不到收入', earnError, () => { earnError = ''; renderEarnings(); }));
    const scale = scaleOf('CREDITS'), items = earnings.items || [];
    const summary = Object.entries(earnings).filter(([k, v]) => k !== 'items' && (typeof v === 'number' || /^-?\d+$/.test(String(v))));
    put(
      summary.length ? node('div', { class: 'stats' }, summary.slice(0, 4).map(([k, v]) => node('div', {}, node('small', { text: k }), node('strong', { text: atoms(v, scale) })))) : null,
      node('h3', { text: '收入明细' }),
      items.length ? table(['时间', '服务', '来源', 'Credits', '状态'], items.slice(0, 100).map((x) => node('tr', {},
        td('时间', when(x.createdAt)), td('服务', node('b', { text: serviceName(x.serviceRef) }), node('code', { text: x.serviceRef || '—' })),
        td('来源', node('code', { text: x.sourceRef })), td('Credits', atoms(x.creditsAmount, scale)), td('状态', node('span', { class: 'pill ' + (x.status === 'posted' || x.status === 'settled' ? 'ok' : 'muted'), text: stateText(x.status) }))))) :
        node('div', { class: 'card empty', text: '当前组织作为签发方还没有收入。' }),
      node('p', { class: 'note', text: '收入来自开通结算和按量结算中分给签发组织的部分，已扣除平台费；退款会冲减。按期间的损益见「经营报表」。' }));
  }

  async function renderResources() {
    const { node, put, gate } = K();
    if (extRes == null && !extError) {
      put(loadingCard('正在读取外援资源…'));
      try { extRes = await catalogApi('listResources'); extError = ''; } catch (error) { extError = K().explain(error); }
      if (location.hash === '#publish/resources') renderResources();
      return;
    }
    const providers = Object.fromEntries((extRes?.providers || []).map(kind => [kind, extRes.providerNames?.[kind] || kind]));
    const items = extRes?.items || [];
    put(
      extError ? gate('暂时读不到外援资源', extError, () => { extError = ''; renderResources(); }) : null,
      items.length ? table(['资源', '类型', '状态'], items.map((x) => node('tr', {},
        td('资源', node('b', { text: x.name || x.id || x.resourceRef || '资源' }), node('code', { text: x.id || x.resourceRef || '' })),
        td('类型', x.kind || x.providerKind || '—'), td('状态', x.status || x.state || '—')))) : extError ? null : node('div', { class: 'card empty', text: '当前组织还没有登记外援资源。' }),
      node('h3', { text: '登记外援资源' }),
      !Object.keys(providers).length ? node('p', { class: 'muted', text: '读取到提供方后才能登记。' }) : isOperator() ? form([
        ['providerKind', '提供方', { options: Object.entries(providers) }],
        ['spec', '资源规格（JSON）', { area: true, wide: true, rows: 6, placeholder: '{"name":"worker","kind":"compute"}', hint: '按提供方的规格填写；凭据保留在提供方，Catalog 不保存。' }],
      ], '登记', async (v) => {
        let spec; try { spec = JSON.parse(v.spec || '{}'); } catch { throw local('资源规格不是合法 JSON。'); }
        await catalogApi('createResource', { body: { providerKind: v.providerKind, spec } });
        extRes = null; setTimeout(renderResources, 800);
        return '已登记。';
      }) : node('p', { class: 'muted', text: '需要当前组织的 admin 或 operator 角色。' }),
      node('p', { class: 'note', text: '外援资源是组织自己拥有、交给平台计量和调度的算力、MCP 工具或集群。' }));
  }

  window.catalogPages = { usage: usagePage, publish: publishPage };
  window.addEventListener('catalog-session-change', () => { resetUsage(); directory = undefined; quotaCache.clear(); });
})();
